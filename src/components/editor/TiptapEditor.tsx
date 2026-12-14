import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import {
  AlertCircle,
  ArrowUpRight,
  CheckSquare,
  ChevronRightSquare,
  Code2,
  Copy,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  History,
  Pilcrow,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  FIND_REPLACE_PLUGIN_KEY,
  applyUrlSmartPaste,
  countFrontmatterLines,
  createNyatatExtensions,
  findInlineTaskLineIndexInNote,
  findMatchesInDoc,
  parseMarkdownToDoc,
  sanitizeHtml,
  serializeEditorMarkdown,
} from "../../lib/markdown";
import {
  formatAppError,
  openSafeExternalUrl,
  readNote,
  resolveWikilink,
  saveAsset,
  searchNotes,
} from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { FileTreeNode } from "../../types/ipc";
import { InlineAIMenu } from "../ai/InlineAIMenu";
import { ExternalConflictBanner } from "../banners/ExternalConflictBanner";
import { Tooltip } from "../ui/Tooltip";
import { BacklinksPanel } from "./BacklinksPanel";
import { FindReplaceBar } from "./FindReplaceBar";
import { LocalGraphPanel } from "./LocalGraphPanel";
import { MiniTOC, extractHeadingsFromMarkdown, type TocHeading } from "./MiniTOC";
import { PageHeader } from "./PageHeader";
import { PropertiesPanel } from "./PropertiesPanel";
import {
  SlashMenu,
  buildAiSlashCommand,
  buildConvertToTaskSlashCommand,
  buildSlashCommands,
  filterSlashCommands,
  type SlashCommandItem,
} from "./SlashMenu";
import { SnapshotDrawer } from "./SnapshotDrawer";
import {
  WikiLinkAutocomplete,
  buildWikiLinkDisplayItems,
  type WikiLinkCandidate,
} from "./WikiLinkAutocomplete";

export type EditorMode = "doc" | "raw";

interface SlashState {
  isOpen: boolean;
  query: string;
  range: { from: number; to: number };
  position: { top: number; left: number };
  selectedIndex: number;
}

interface WikiLinkMenuState {
  isOpen: boolean;
  query: string;
  range: { from: number; to: number };
  position: { top: number; left: number };
  selectedIndex: number;
  items: WikiLinkCandidate[];
}

function flattenTreeNotes(
  nodes: FileTreeNode[],
  out: WikiLinkCandidate[] = []
): WikiLinkCandidate[] {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        flattenTreeNotes(node.children, out);
      }
    } else {
      const target = node.relPath.replace(/\.md$/i, "");
      const title = node.name.replace(/\.md$/i, "") || target;
      out.push({
        id: `tree:${node.relPath}`,
        target,
        title,
        relPath: node.relPath,
      });
    }
  }
  return out;
}

function filterTreeCandidates(
  tree: FileTreeNode[],
  query: string
): WikiLinkCandidate[] {
  const all = flattenTreeNotes(tree);
  const q = query.trim().toLowerCase();
  if (!q) {
    return all.slice(0, 12);
  }
  return all
    .filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.relPath.toLowerCase().includes(q)
    )
    .slice(0, 12);
}

export function findTaskItemInfoAtSelection(
  editorInstance: Editor,
  fallbackPos?: number
): { pos: number; ordinal: number } | null {
  const { doc, selection } = editorInstance.state;
  let targetPos: number | null = null;

  if (
    typeof fallbackPos === "number" &&
    fallbackPos >= 0 &&
    fallbackPos <= doc.content.size
  ) {
    const nodeAtPos = doc.nodeAt(fallbackPos);
    if (nodeAtPos?.type.name === "taskItem") {
      targetPos = fallbackPos;
    } else if (
      nodeAtPos?.type.name === "taskList" &&
      nodeAtPos.childCount > 0
    ) {
      targetPos = fallbackPos + 1;
    } else {
      const $pos = doc.resolve(fallbackPos);
      for (let d = $pos.depth; d >= 0; d -= 1) {
        if ($pos.node(d).type.name === "taskItem") {
          targetPos = $pos.before(d);
          break;
        }
      }
    }
  }

  if (targetPos === null && (fallbackPos === undefined || fallbackPos < 0)) {
    const { $from } = selection;
    for (let d = $from.depth; d >= 0; d -= 1) {
      if ($from.node(d).type.name === "taskItem") {
        targetPos = $from.before(d);
        break;
      }
    }
  }

  if (targetPos === null) {
    return null;
  }

  let ordinal = 0;
  let foundOrdinal: number | null = null;
  doc.descendants((node, pos) => {
    if (foundOrdinal !== null) {
      return false;
    }
    if (node.type.name === "taskItem") {
      if (pos === targetPos) {
        foundOrdinal = ordinal;
        return false;
      }
      ordinal += 1;
    }
    return true;
  });

  return foundOrdinal !== null
    ? { pos: targetPos, ordinal: foundOrdinal }
    : null;
}

interface RawMatchRange {
  from: number;
  to: number;
}

interface TiptapEditorProps {
  relPath?: string;
  compact?: boolean;
  onEditorReady?: (editor: Editor) => void;
}

function findRawMatches(
  text: string,
  query: string,
  caseSensitive: boolean
): RawMatchRange[] {
  if (!query) {
    return [];
  }
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: RawMatchRange[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx === -1) {
      break;
    }
    matches.push({ from: idx, to: idx + needle.length });
    cursor = idx + Math.max(1, needle.length);
  }
  return matches;
}

function getFileExtension(file: File): string {
  const fromName = file.name.split(".").pop()?.trim().toLowerCase();
  if (fromName && /^[a-z0-9]{1,10}$/.test(fromName)) {
    return fromName;
  }
  const fromMime = file.type.split("/").pop()?.trim().toLowerCase();
  if (fromMime === "jpeg") return "jpg";
  if (fromMime && /^[a-z0-9]{1,10}$/.test(fromMime)) {
    return fromMime;
  }
  return "png";
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function resolveCaretCoords(editor: Editor, pos: number): { top: number; left: number } {
  try {
    const coords = editor.view.coordsAtPos(pos);
    return {
      top: Math.max(12, coords.bottom + 6),
      left: Math.max(12, coords.left),
    };
  } catch {
    return { top: 120, left: 80 };
  }
}

export function TiptapEditor({
  relPath: relPathProp,
  compact = false,
  onEditorReady,
}: TiptapEditorProps) {
  const activeRelPath = useEditorStore((s) => s.activeRelPath);
  const relPath = relPathProp ?? activeRelPath ?? "";
  const session = useEditorStore((s) => (relPath ? s.documentsByPath[relPath] : undefined));
  const scheduleSaveNote = useEditorStore((s) => s.scheduleSaveNote);
  const language = useWorkspaceStore((s) => s.language);
  const folderViews = useWorkspaceStore((s) => s.folderViews);

  const copy = language === "id" ? id : en;
  const doc = session?.document;
  const currentBody = session?.pendingBodyMarkdown ?? doc?.bodyMarkdown ?? "";

  const [mode, setMode] = useState<EditorMode>("doc");
  const [rawDraft, setRawDraft] = useState(currentBody);
  const [findOpen, setFindOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [docSearchRevision, setDocSearchRevision] = useState(0);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);

  const [slashState, setSlashState] = useState<SlashState>({
    isOpen: false,
    query: "",
    range: { from: 0, to: 0 },
    position: { top: 0, left: 0 },
    selectedIndex: 0,
  });
  const [wikiLinkState, setWikiLinkState] = useState<WikiLinkMenuState>({
    isOpen: false,
    query: "",
    range: { from: 0, to: 0 },
    position: { top: 0, left: 0 },
    selectedIndex: 0,
    items: [],
  });
  const [unresolvedWikiLink, setUnresolvedWikiLink] = useState<string | null>(
    null
  );
  const [isCursorOnTaskItem, setIsCursorOnTaskItem] = useState(false);
  const [convertingTask, setConvertingTask] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectionInfo, setSelectionInfo] = useState<{
    from: number;
    to: number;
    text: string;
  } | null>(null);
  const [inlineAiState, setInlineAiState] = useState<{
    isOpen: boolean;
    selectionText: string;
    range: { from: number; to: number };
    position: { top: number; left: number };
  }>({
    isOpen: false,
    selectionText: "",
    range: { from: 0, to: 0 },
    position: { top: 120, left: 80 },
  });
  const [mathEditor, setMathEditor] = useState<{
    isOpen: boolean;
    kind: "inlineMath" | "blockMath";
    pos: number;
    latex: string;
    position: { top: number; left: number };
  }>({
    isOpen: false,
    kind: "blockMath",
    pos: -1,
    latex: "",
    position: { top: 120, left: 80 },
  });

  const [hoveredBlock, setHoveredBlock] = useState<{
    node: ProseMirrorNode | null;
    pos: number;
  }>({ node: null, pos: -1 });
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [assetError, setAssetError] = useState<string | null>(null);

  const isApplyingExternalRef = useRef(false);
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const blockMenuWrapperRef = useRef<HTMLDivElement | null>(null);
  const wikiSearchSeqRef = useRef(0);
  const slashStateRef = useRef(slashState);
  slashStateRef.current = slashState;
  const wikiLinkStateRef = useRef(wikiLinkState);
  wikiLinkStateRef.current = wikiLinkState;

  const wikiLinkDisplayItems = useMemo(
    () => buildWikiLinkDisplayItems(wikiLinkState.items, wikiLinkState.query),
    [wikiLinkState.items, wikiLinkState.query]
  );
  const wikiLinkDisplayItemsRef = useRef(wikiLinkDisplayItems);
  wikiLinkDisplayItemsRef.current = wikiLinkDisplayItems;

  const closeWikiLinkMenu = useCallback(() => {
    wikiSearchSeqRef.current += 1;
    setWikiLinkState((prev) =>
      prev.isOpen
        ? { ...prev, isOpen: false, query: "", selectedIndex: 0, items: [] }
        : prev
    );
  }, []);

  const executeWikiLinkSelect = useCallback(
    (editorInstance: Editor, candidate: WikiLinkCandidate) => {
      const range = wikiLinkStateRef.current.range;
      closeWikiLinkMenu();
      editorInstance
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: "nyatatWikiLink",
          attrs: {
            target: candidate.target,
            heading: null,
            alias: null,
          },
        })
        .run();
    },
    [closeWikiLinkMenu]
  );

  const openOrPromptWikilink = useCallback(async (targetRaw: string) => {
    const trimmed = targetRaw.trim();
    if (!trimmed) {
      return;
    }
    setUnresolvedWikiLink(null);
    setAssetError(null);
    try {
      const resolved = await Promise.resolve(resolveWikilink(trimmed));
      if (resolved?.relPath) {
        await useWorkspaceStore.getState().openNoteTab(resolved.relPath);
        return;
      }
      setUnresolvedWikiLink(trimmed);
    } catch (err) {
      setAssetError(formatAppError(err));
    }
  }, []);

  const handleConvertInlineTask = useCallback(
    async (fallbackPos?: number) => {
      const activeEditor = editorRef.current;
      if (!activeEditor || activeEditor.isDestroyed || convertingTask) {
        return;
      }
      const taskInfo = findTaskItemInfoAtSelection(activeEditor, fallbackPos);
      if (!taskInfo) {
        return;
      }

      setConvertingTask(true);
      setAssetError(null);
      try {
        await useEditorStore.getState().flushPendingSave(relPath);
        const freshDoc = await Promise.resolve(readNote(relPath)).catch(
          () => null
        );
        const sessionDoc =
          useEditorStore.getState().documentsByPath[relPath]?.document;
        let lineIndex: number | null = null;
        let expectedHash: string | undefined;
        if (freshDoc?.rawContent) {
          useEditorStore.getState().syncExternalHash(relPath, freshDoc.contentHash);
          expectedHash = freshDoc.contentHash;
          lineIndex = findInlineTaskLineIndexInNote(
            freshDoc.rawContent,
            taskInfo.ordinal
          );
        } else {
          expectedHash =
            useEditorStore.getState().documentsByPath[relPath]?.baseHash;
          const fmLines = countFrontmatterLines(sessionDoc?.rawContent ?? "");
          const syntheticPrefix =
            fmLines >= 2
              ? `---\n${Array.from({ length: Math.max(0, fmLines - 2) }, () => "k: v").join("\n")}\n---\n`
              : "";
          const bodyMd = serializeEditorMarkdown(activeEditor);
          lineIndex = findInlineTaskLineIndexInNote(
            `${syntheticPrefix}${bodyMd}`,
            taskInfo.ordinal
          );
        }
        if (lineIndex === null) {
          return;
        }
        await useTaskStore
          .getState()
          .convertInlineTaskToPage(relPath, lineIndex, { expectedHash });
      } catch (err) {
        setAssetError(formatAppError(err));
      } finally {
        setConvertingTask(false);
      }
    },
    [convertingTask, relPath]
  );
  const handleConvertInlineTaskRef = useRef(handleConvertInlineTask);
  handleConvertInlineTaskRef.current = handleConvertInlineTask;

  const openInlineAiAt = useCallback(
    (
      activeEditor: Editor,
      range: { from: number; to: number },
      selectionText: string
    ) => {
      const position = resolveCaretCoords(activeEditor, range.to);
      setInlineAiState({
        isOpen: true,
        selectionText,
        range,
        position,
      });
    },
    []
  );
  const openInlineAiAtRef = useRef(openInlineAiAt);
  openInlineAiAtRef.current = openInlineAiAt;

  const openMathEditor = useCallback(
    (kind: "inlineMath" | "blockMath", latex: string, pos: number) => {
      const activeEditor = editorRef.current;
      const position = activeEditor
        ? resolveCaretCoords(activeEditor, pos)
        : { top: 120, left: 80 };
      setMathEditor({
        isOpen: true,
        kind,
        pos,
        latex,
        position,
      });
    },
    []
  );
  const openMathEditorRef = useRef(openMathEditor);
  openMathEditorRef.current = openMathEditor;

  const allSlashCommands = useMemo(() => {
    const base = [
      buildAiSlashCommand(copy, (cursorPos) => {
        if (editorRef.current) {
          openInlineAiAtRef.current(
            editorRef.current,
            { from: cursorPos, to: cursorPos },
            ""
          );
        }
      }),
      ...buildSlashCommands(copy),
    ];
    if (!isCursorOnTaskItem) {
      return base;
    }
    return [
      ...base,
      buildConvertToTaskSlashCommand(copy, () => {
        void handleConvertInlineTaskRef.current();
      }),
    ];
  }, [copy, isCursorOnTaskItem]);
  const filteredSlashCommands = useMemo(
    () => filterSlashCommands(allSlashCommands, slashState.query),
    [allSlashCommands, slashState.query]
  );
  const filteredSlashRef = useRef(filteredSlashCommands);
  filteredSlashRef.current = filteredSlashCommands;

  const closeSlashMenu = useCallback(() => {
    setSlashState((prev) =>
      prev.isOpen ? { ...prev, isOpen: false, query: "", selectedIndex: 0 } : prev
    );
  }, []);

  const syncCaretTriggers = useCallback(
    (activeEditor: Editor) => {
      setIsCursorOnTaskItem(activeEditor.isActive("taskItem"));
      const { selection } = activeEditor.state;
      if (!selection.empty) {
        const selected = activeEditor.state.doc.textBetween(
          selection.from,
          selection.to,
          "\n"
        );
        setSelectionInfo(
          selected.trim().length > 0
            ? { from: selection.from, to: selection.to, text: selected }
            : null
        );
        closeSlashMenu();
        closeWikiLinkMenu();
        return;
      }
      setSelectionInfo(null);
      const { $from } = selection;
      if (
        $from.parent.type.spec.code ||
        $from.marks().some((m) => m.type.spec.code)
      ) {
        closeSlashMenu();
        closeWikiLinkMenu();
        return;
      }

      const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        "\n",
        "\uFFFC"
      );

      const wikiMatch = textBefore.match(/\[\[([^[\]\n]*)$/);
      if (wikiMatch) {
        closeSlashMenu();
        const query = wikiMatch[1] ?? "";
        const range = {
          from: selection.from - wikiMatch[0].length,
          to: selection.from,
        };
        const position = resolveCaretCoords(activeEditor, selection.from);
        const treeMatches = filterTreeCandidates(
          useWorkspaceStore.getState().tree,
          query
        );
        const seq = ++wikiSearchSeqRef.current;

        setWikiLinkState((prev) => ({
          isOpen: true,
          query,
          range,
          position,
          selectedIndex: prev.query === query ? prev.selectedIndex : 0,
          items: treeMatches,
        }));

        void Promise.resolve(searchNotes(query, null, null, 12))
          .then((hits) => {
            if (wikiSearchSeqRef.current !== seq) {
              return;
            }
            const merged: WikiLinkCandidate[] = [];
            const seen = new Set<string>();
            if (Array.isArray(hits)) {
              for (const hit of hits) {
                if (seen.has(hit.relPath)) continue;
                seen.add(hit.relPath);
                merged.push({
                  id: hit.pageId,
                  target: hit.relPath.replace(/\.md$/i, ""),
                  title: hit.title,
                  relPath: hit.relPath,
                });
              }
            }
            for (const item of treeMatches) {
              if (!seen.has(item.relPath)) {
                seen.add(item.relPath);
                merged.push(item);
              }
            }
            setWikiLinkState((prev) =>
              prev.isOpen && prev.query === query
                ? { ...prev, items: merged.slice(0, 12) }
                : prev
            );
          })
          .catch(() => undefined);
        return;
      }

      closeWikiLinkMenu();

      const slashMatch = textBefore.match(/(?:^|\s)(\/([^\s/]*))$/);
      if (!slashMatch) {
        closeSlashMenu();
        return;
      }
      const fullSlash = slashMatch[1];
      const query = slashMatch[2] ?? "";
      const range = {
        from: selection.from - fullSlash.length,
        to: selection.from,
      };
      const position = resolveCaretCoords(activeEditor, selection.from);
      setSlashState((prev) => ({
        isOpen: true,
        query,
        range,
        position,
        selectedIndex: prev.query === query ? prev.selectedIndex : 0,
      }));
    },
    [closeSlashMenu, closeWikiLinkMenu]
  );
  const syncCaretTriggersRef = useRef(syncCaretTriggers);
  syncCaretTriggersRef.current = syncCaretTriggers;

  const executeSlashCommand = useCallback(
    (editorInstance: Editor, item: SlashCommandItem) => {
      const range = slashStateRef.current.range;
      closeSlashMenu();
      item.run(editorInstance, range);
    },
    [closeSlashMenu]
  );

  const uploadAndInsertImage = useCallback(
    async (editorInstance: Editor, file: File, insertPos?: number) => {
      setAssetError(null);
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const ext = getFileExtension(file);
        const saved = await saveAsset(bytes, ext, relPath);
        const chain = editorInstance.chain().focus();
        if (typeof insertPos === "number" && insertPos >= 0) {
          chain.setTextSelection(insertPos);
        }
        chain
          .setImage({
            src: saved.assetUrl,
            markdownSrc: saved.relPath,
            alt: file.name || "image",
          })
          .run();
      } catch (err) {
        setAssetError(err instanceof Error ? err.message : String(err));
      }
    },
    [relPath]
  );

  const extensions = useMemo(
    () =>
      createNyatatExtensions({
        placeholder: copy.editor.slashPlaceholder,
        onInlineMathClick: (node, pos) =>
          openMathEditorRef.current(
            "inlineMath",
            String(node.attrs?.latex ?? ""),
            pos
          ),
        onBlockMathClick: (node, pos) =>
          openMathEditorRef.current(
            "blockMath",
            String(node.attrs?.latex ?? ""),
            pos
          ),
      }),
    [copy.editor.slashPlaceholder]
  );

  const editor = useEditor(
    {
      extensions,
      content: currentBody,
      contentType: "markdown",
      editorProps: {
        attributes: {
          class: "nyatat-editor-prose min-h-[280px] focus:outline-none",
          "aria-label": doc?.title || relPath,
        },
        transformPastedHTML: (html) => sanitizeHtml(html),
        handleDOMEvents: {
          click: (_view, event) => {
            const target = event.target as HTMLElement | null;
            const wikiEl = target?.closest("[data-wikilink]") as HTMLElement | null;
            if (wikiEl) {
              const wikiTarget = wikiEl.getAttribute("data-target") ?? "";
              if (wikiTarget) {
                event.preventDefault();
                void openOrPromptWikilink(wikiTarget);
                return true;
              }
            }
            const anchor = target?.closest("a");
            if (anchor && (event.ctrlKey || event.metaKey)) {
              const href = anchor.getAttribute("href") ?? "";
              if (href) {
                event.preventDefault();
                void openSafeExternalUrl(href);
                return true;
              }
            }
            return false;
          },
        },
        handleKeyDown: (view, event) => {
          const currentWiki = wikiLinkStateRef.current;
          if (currentWiki.isOpen) {
            const items = wikiLinkDisplayItemsRef.current;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setWikiLinkState((prev) => ({
                ...prev,
                selectedIndex:
                  items.length === 0 ? 0 : (prev.selectedIndex + 1) % items.length,
              }));
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setWikiLinkState((prev) => ({
                ...prev,
                selectedIndex:
                  items.length === 0
                    ? 0
                    : (prev.selectedIndex - 1 + items.length) % items.length,
              }));
              return true;
            }
            if (event.key === "Enter") {
              const chosen = items[currentWiki.selectedIndex] ?? items[0];
              if (chosen && editorRef.current) {
                event.preventDefault();
                executeWikiLinkSelect(editorRef.current, chosen);
                return true;
              }
            }
            if (event.key === "Escape") {
              event.preventDefault();
              closeWikiLinkMenu();
              return true;
            }
            return false;
          }

          const currentSlash = slashStateRef.current;
          if (!currentSlash.isOpen) {
            if (event.key === "Enter") {
              const { selection } = view.state;
              if (
                "node" in selection &&
                (selection as { node?: { type?: { name?: string }; attrs?: { target?: unknown } } }).node?.type?.name ===
                  "nyatatWikiLink"
              ) {
                const targetStr = String(
                  (selection as { node: { attrs?: { target?: unknown } } }).node.attrs?.target ?? ""
                );
                if (targetStr) {
                  event.preventDefault();
                  void openOrPromptWikilink(targetStr);
                  return true;
                }
              }
            }
            return false;
          }
          const items = filteredSlashRef.current;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSlashState((prev) => ({
              ...prev,
              selectedIndex:
                items.length === 0 ? 0 : (prev.selectedIndex + 1) % items.length,
            }));
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSlashState((prev) => ({
              ...prev,
              selectedIndex:
                items.length === 0
                  ? 0
                  : (prev.selectedIndex - 1 + items.length) % items.length,
            }));
            return true;
          }
          if (event.key === "Enter") {
            const chosen = items[currentSlash.selectedIndex];
            if (chosen && editorRef.current) {
              event.preventDefault();
              executeSlashCommand(editorRef.current, chosen);
              return true;
            }
          }
          if (event.key === "Escape") {
            event.preventDefault();
            closeSlashMenu();
            return true;
          }
          return false;
        },
        handlePaste: (view, event) => {
          const clipboard = event.clipboardData;
          if (!clipboard) {
            return false;
          }
          const imageFile = Array.from(clipboard.files || []).find((f) =>
            f.type.startsWith("image/")
          );
          if (imageFile && editorRef.current) {
            event.preventDefault();
            void uploadAndInsertImage(editorRef.current, imageFile);
            return true;
          }

          const { selection } = view.state;
          if (!selection.empty) {
            const plainText = clipboard.getData("text/plain");
            const selectedText = view.state.doc.textBetween(
              selection.from,
              selection.to,
              "\n"
            );
            const wrapped = applyUrlSmartPaste(selectedText, plainText);
            const linkType = view.state.schema.marks.link;
            if (
              wrapped !== null &&
              linkType &&
              selection.$from.parent.type.allowsMarkType(linkType)
            ) {
              const trimmedUrl = plainText.trim();
              const tr = view.state.tr
                .addMark(
                  selection.from,
                  selection.to,
                  linkType.create({ href: trimmedUrl })
                )
                .setMeta("preventAutolink", true);
              view.dispatch(tr);
              return true;
            }
          }
          return false;
        },
        handleDrop: (view, event) => {
          const files = event.dataTransfer?.files;
          if (!files || files.length === 0) {
            return false;
          }
          const imageFiles = Array.from(files).filter((f) =>
            f.type.startsWith("image/")
          );
          if (imageFiles.length === 0 || !editorRef.current) {
            return false;
          }
          event.preventDefault();
          const dropCoords = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          });
          for (const file of imageFiles) {
            void uploadAndInsertImage(editorRef.current, file, dropCoords?.pos);
          }
          return true;
        },
      },
      onCreate: ({ editor: created }) => {
        editorRef.current = created;
        onEditorReady?.(created);
      },
      onDestroy: () => {
        editorRef.current = null;
      },
      onUpdate: ({ editor: activeEditor }) => {
        if (isApplyingExternalRef.current) {
          return;
        }
        const markdown = serializeEditorMarkdown(activeEditor);
        setRawDraft(markdown);
        setDocSearchRevision((r) => r + 1);
        const curSession = useEditorStore.getState().documentsByPath[relPath];
        if (
          curSession?.isDirty ||
          markdown !== (curSession?.document.bodyMarkdown ?? "")
        ) {
          scheduleSaveNote(relPath, { bodyMarkdown: markdown });
        }
        syncCaretTriggersRef.current(activeEditor);
      },
      onSelectionUpdate: ({ editor: activeEditor }) => {
        syncCaretTriggersRef.current(activeEditor);
      },
    },
    [relPath]
  );

  editorRef.current = editor;

  // Reset transient editor UI state when switching to a different note
  useEffect(() => {
    const sessionState = useEditorStore.getState().documentsByPath[relPath];
    const initialBody =
      sessionState?.pendingBodyMarkdown ??
      sessionState?.document.bodyMarkdown ??
      "";
    setRawDraft(initialBody);
    setBlockMenuOpen(false);
    closeSlashMenu();
    closeWikiLinkMenu();
    setUnresolvedWikiLink(null);
    setIsCursorOnTaskItem(false);
    setAssetError(null);
    setHistoryOpen(false);
    setSelectionInfo(null);
    setActiveHeadingId(null);
    setInlineAiState((prev) =>
      prev.isOpen ? { ...prev, isOpen: false } : prev
    );
    setMathEditor((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, [closeSlashMenu, closeWikiLinkMenu, relPath]);

  // Dismiss block actions menu on outside click or Escape
  useEffect(() => {
    if (!blockMenuOpen) {
      return undefined;
    }
    const handlePointerDown = (e: MouseEvent) => {
      if (
        blockMenuWrapperRef.current &&
        !blockMenuWrapperRef.current.contains(e.target as Node)
      ) {
        setBlockMenuOpen(false);
        if (editorRef.current && !editorRef.current.isDestroyed) {
          editorRef.current.view.dispatch(
            editorRef.current.state.tr.setMeta("lockDragHandle", false)
          );
        }
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBlockMenuOpen(false);
        if (editorRef.current && !editorRef.current.isDestroyed) {
          editorRef.current.view.dispatch(
            editorRef.current.state.tr.setMeta("lockDragHandle", false)
          );
        }
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [blockMenuOpen]);

  // Sync external document reloads (e.g. conflict reload or tab refresh when not dirty)
  const docHash = session?.baseHash;
  const docRevision = session?.revision ?? 0;
  const isDirty = session?.isDirty ?? false;
  useEffect(() => {
    if (!editor || editor.isDestroyed || isDirty) {
      return;
    }
    const latestMarkdown = doc?.bodyMarkdown ?? "";
    const currentEditorMarkdown = serializeEditorMarkdown(editor);
    if (currentEditorMarkdown !== latestMarkdown) {
      isApplyingExternalRef.current = true;
      editor.commands.setContent(latestMarkdown, {
        contentType: "markdown",
        emitUpdate: false,
      });
      isApplyingExternalRef.current = false;
    }
    setRawDraft((prev) => (prev === latestMarkdown ? prev : latestMarkdown));
  }, [doc?.bodyMarkdown, docHash, docRevision, editor, isDirty]);

  // Toggle between Doc and Raw mode cleanly
  const toggleEditorMode = useCallback(() => {
    setMode((prev) => {
      if (prev === "doc") {
        const latest =
          editor && !editor.isDestroyed ? serializeEditorMarkdown(editor) : rawDraft;
        setRawDraft(latest);
        closeSlashMenu();
        setSelectionInfo(null);
        setInlineAiState((s) => (s.isOpen ? { ...s, isOpen: false } : s));
        setMathEditor((s) => (s.isOpen ? { ...s, isOpen: false } : s));
        return "raw";
      }
      if (editor && !editor.isDestroyed) {
        isApplyingExternalRef.current = true;
        editor.commands.setContent(rawDraft, {
          contentType: "markdown",
          emitUpdate: false,
        });
        isApplyingExternalRef.current = false;
      }
      return "doc";
    });
  }, [closeSlashMenu, editor, rawDraft]);

  // Global/in-editor keyboard shortcuts: Ctrl+F, Ctrl+H (scoped), Ctrl+E (global when !compact)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const keyLower = event.key.toLowerCase();
      if (keyLower === "f") {
        event.preventDefault();
        setFindOpen(true);
        setShowReplace(false);
        setFocusTrigger((n) => n + 1);
      } else if (keyLower === "h") {
        event.preventDefault();
        setFindOpen(true);
        setShowReplace(true);
        setFocusTrigger((n) => n + 1);
      }
    };

    const el = containerRef.current;
    if (!el) {
      return undefined;
    }
    el.addEventListener("keydown", handleKeyDown);
    return () => el.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (compact) return undefined;
    const handleGlobalModeToggle = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== "e") {
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      event.preventDefault();
      toggleEditorMode();
    };
    window.addEventListener("keydown", handleGlobalModeToggle);
    return () => window.removeEventListener("keydown", handleGlobalModeToggle);
  }, [compact, toggleEditorMode]);

  // Compute Find & Replace matches for current mode
  const docMatches = useMemo(() => {
    if (!editor || mode !== "doc" || !findOpen || !findQuery) {
      return [];
    }
    return findMatchesInDoc(editor.state.doc, findQuery, caseSensitive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseSensitive, docSearchRevision, editor, findOpen, findQuery, mode]);

  const rawMatches = useMemo(() => {
    if (mode !== "raw" || !findOpen || !findQuery) {
      return [];
    }
    return findRawMatches(rawDraft, findQuery, caseSensitive);
  }, [caseSensitive, findOpen, findQuery, mode, rawDraft]);

  const matchCount = mode === "doc" ? docMatches.length : rawMatches.length;
  const safeActiveIndex =
    matchCount > 0 ? Math.min(activeMatchIndex, matchCount - 1) : 0;

  // Sync ProseMirror search highlight plugin decorations in Doc mode
  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const metaPayload =
      mode === "doc" && findOpen && findQuery
        ? { query: findQuery, caseSensitive, activeIndex: safeActiveIndex }
        : { query: "", caseSensitive, activeIndex: 0 };
    editor.view.dispatch(
      editor.state.tr.setMeta(FIND_REPLACE_PLUGIN_KEY, metaPayload)
    );
  }, [caseSensitive, editor, findOpen, findQuery, mode, safeActiveIndex]);

  const handleFindStep = (delta: number) => {
    if (matchCount === 0) return;
    const nextIdx = (safeActiveIndex + delta + matchCount) % matchCount;
    setActiveMatchIndex(nextIdx);
    if (mode === "raw") {
      const target = rawMatches[nextIdx];
      const textarea = rawTextareaRef.current;
      if (target && textarea) {
        textarea.focus();
        textarea.setSelectionRange(target.from, target.to);
      }
    } else if (editor) {
      const target = docMatches[nextIdx];
      if (target) {
        editor.chain().setTextSelection(target).scrollIntoView().run();
      }
    }
  };

  const handleReplaceOne = () => {
    if (matchCount === 0) return;
    if (mode === "raw") {
      const target = rawMatches[safeActiveIndex];
      if (!target) return;
      const updated =
        rawDraft.slice(0, target.from) +
        replaceText +
        rawDraft.slice(target.to);
      setRawDraft(updated);
      scheduleSaveNote(relPath, { bodyMarkdown: updated });
      return;
    }
    if (editor) {
      const target = docMatches[safeActiveIndex];
      if (!target) return;
      editor.view.dispatch(
        editor.state.tr.insertText(replaceText, target.from, target.to)
      );
      setDocSearchRevision((r) => r + 1);
    }
  };

  const handleReplaceAll = () => {
    if (matchCount === 0) return;
    if (mode === "raw") {
      let nextText = rawDraft;
      for (let i = rawMatches.length - 1; i >= 0; i -= 1) {
        const m = rawMatches[i];
        nextText = nextText.slice(0, m.from) + replaceText + nextText.slice(m.to);
      }
      setRawDraft(nextText);
      scheduleSaveNote(relPath, { bodyMarkdown: nextText });
      setActiveMatchIndex(0);
      return;
    }
    if (editor) {
      const tr = editor.state.tr;
      for (let i = docMatches.length - 1; i >= 0; i -= 1) {
        const m = docMatches[i];
        tr.insertText(replaceText, m.from, m.to);
      }
      editor.view.dispatch(tr);
      setActiveMatchIndex(0);
      setDocSearchRevision((r) => r + 1);
    }
  };

  // DragHandle Block Menu helpers
  const toggleBlockMenu = (nextOpen: boolean) => {
    setBlockMenuOpen(nextOpen);
    if (editor && !editor.isDestroyed) {
      editor.view.dispatch(
        editor.state.tr.setMeta("lockDragHandle", nextOpen)
      );
    }
  };

  const handleTurnInto = (action: (ed: Editor) => void) => {
    if (!editor || editor.isDestroyed || hoveredBlock.pos < 0) return;
    const focusPos = Math.min(
      hoveredBlock.pos + 1,
      editor.state.doc.content.size
    );
    editor.chain().focus().setTextSelection(focusPos).run();
    action(editor);
    toggleBlockMenu(false);
  };

  const handleDuplicateBlock = () => {
    if (!editor || editor.isDestroyed || !hoveredBlock.node || hoveredBlock.pos < 0) {
      return;
    }
    const insertAt = hoveredBlock.pos + hoveredBlock.node.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(insertAt, hoveredBlock.node.toJSON())
      .run();
    toggleBlockMenu(false);
  };

  const handleDeleteBlock = () => {
    if (!editor || editor.isDestroyed || !hoveredBlock.node || hoveredBlock.pos < 0) {
      return;
    }
    editor
      .chain()
      .focus()
      .deleteRange({
        from: hoveredBlock.pos,
        to: hoveredBlock.pos + hoveredBlock.node.nodeSize,
      })
      .run();
    toggleBlockMenu(false);
  };

  const handleApplyInlineAi = async (proposedText: string) => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const { range } = inlineAiState;
    const clampedFrom = Math.max(
      0,
      Math.min(range.from, editor.state.doc.content.size)
    );
    const clampedTo = Math.max(
      clampedFrom,
      Math.min(range.to, editor.state.doc.content.size)
    );

    const parsed = parseMarkdownToDoc(proposedText);
    const parsedContent = parsed.content ?? [];
    const isSingleParagraph =
      parsedContent.length === 1 && parsedContent[0]?.type === "paragraph";
    const insertPayload =
      isSingleParagraph && !proposedText.includes("\n")
        ? parsedContent[0]?.content ?? proposedText
        : parsedContent.length > 0
          ? parsedContent
          : proposedText;

    const prevDocSize = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: clampedFrom, to: clampedTo }, insertPayload)
      .run();
    const nextTo = Math.max(
      clampedFrom,
      clampedTo + (editor.state.doc.content.size - prevDocSize)
    );

    const updatedMarkdown = serializeEditorMarkdown(editor);
    setRawDraft(updatedMarkdown);
    setInlineAiState((prev) => ({
      ...prev,
      range: { from: clampedFrom, to: nextTo },
    }));

    await useEditorStore.getState().saveNowWithReason(relPath, {
      bodyMarkdown: updatedMarkdown,
      snapshotReason: "pre_ai",
    });

    setInlineAiState((prev) => ({ ...prev, isOpen: false }));
    setSelectionInfo(null);
  };

  const handleDeleteMathNode = useCallback(() => {
    if (!editor || mathEditor.pos < 0) {
      return;
    }
    if (mathEditor.kind === "inlineMath") {
      editor.chain().focus().deleteInlineMath({ pos: mathEditor.pos }).run();
    } else {
      editor.chain().focus().deleteBlockMath({ pos: mathEditor.pos }).run();
    }
    setMathEditor((prev) => ({ ...prev, isOpen: false }));
  }, [editor, mathEditor.kind, mathEditor.pos]);

  const handleApplyMathEdit = useCallback(() => {
    if (!editor || mathEditor.pos < 0) {
      return;
    }
    const trimmed = mathEditor.latex.trim();
    if (!trimmed) {
      handleDeleteMathNode();
      return;
    }
    if (mathEditor.kind === "inlineMath") {
      editor
        .chain()
        .focus()
        .updateInlineMath({ latex: trimmed, pos: mathEditor.pos })
        .run();
    } else {
      editor
        .chain()
        .focus()
        .updateBlockMath({ latex: trimmed, pos: mathEditor.pos })
        .run();
    }
    setMathEditor((prev) => ({ ...prev, isOpen: false }));
  }, [editor, handleDeleteMathNode, mathEditor.kind, mathEditor.latex, mathEditor.pos]);

  if (!doc) {
    return (
      <p className="p-6 text-sm" style={{ color: "var(--text-secondary)" }}>
        {copy.sidePeek.loading}
      </p>
    );
  }

  const slashIdx = relPath.lastIndexOf("/");
  const folderKey = slashIdx >= 0 ? relPath.slice(0, slashIdx) : "";
  const folderColumns = folderViews[folderKey]?.kanbanColumns;

  const wordCount = countWords(mode === "raw" ? rawDraft : currentBody);
  const readingMinutes = wordCount === 0 ? 0 : Math.max(1, Math.ceil(wordCount / 200));

  const tocHeadings = useMemo(
    () => extractHeadingsFromMarkdown(mode === "raw" ? rawDraft : currentBody),
    [currentBody, mode, rawDraft]
  );

  const handleJumpToHeading = useCallback(
    (heading: TocHeading) => {
      setActiveHeadingId(heading.id);

      if (mode === "raw") {
        const textarea = rawTextareaRef.current;
        if (!textarea) return;
        const lines = rawDraft.replace(/\r\n?/g, "\n").split("\n");
        let charOffset = 0;
        let seenCount = 0;
        for (const line of lines) {
          const match = line.match(/^\s{0,3}(#{1,3})\s+(.+?)\s*#*\s*$/);
          if (match && match[1].length === heading.level) {
            const plain = match[2].trim();
            if (plain === heading.text || plain.includes(heading.text)) {
              if (seenCount === heading.occurrence) {
                textarea.focus();
                textarea.setSelectionRange(charOffset, charOffset + line.length);
                return;
              }
              seenCount += 1;
            }
          }
          charOffset += line.length + 1;
        }
        return;
      }

      const proseRoot = containerRef.current?.querySelector(".ProseMirror");
      if (proseRoot) {
        const domHeadings = Array.from(
          proseRoot.querySelectorAll("h1, h2, h3")
        ) as HTMLElement[];
        let matchOccurrence = 0;
        let targetEl: HTMLElement | null = null;
        for (const el of domHeadings) {
          const elLevel = Number(el.tagName.slice(1));
          const elText = (el.textContent ?? "").trim();
          if (elLevel === heading.level && elText === heading.text) {
            if (matchOccurrence === heading.occurrence) {
              targetEl = el;
              break;
            }
            matchOccurrence += 1;
          }
        }
        if (!targetEl) {
          const fallbackIdx = tocHeadings.findIndex((h) => h.id === heading.id);
          if (fallbackIdx >= 0 && fallbackIdx < domHeadings.length) {
            targetEl = domHeadings[fallbackIdx];
          }
        }
        if (targetEl && typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }

      if (editor && !editor.isDestroyed) {
        let pmOccurrence = 0;
        let targetPos: number | null = null;
        editor.state.doc.descendants((node, pos) => {
          if (targetPos !== null) return false;
          if (
            node.type.name === "heading" &&
            Number(node.attrs?.level) === heading.level &&
            node.textContent.trim() === heading.text
          ) {
            if (pmOccurrence === heading.occurrence) {
              targetPos = pos + 1;
              return false;
            }
            pmOccurrence += 1;
          }
          return true;
        });
        if (targetPos !== null) {
          editor
            .chain()
            .setTextSelection(Math.min(targetPos, editor.state.doc.content.size))
            .run();
        }
      }
    },
    [editor, mode, rawDraft, tocHeadings]
  );

  return (
    <div
      ref={containerRef}
      data-testid="nyatat-editor"
      className={`nyatat-panel-enter mx-auto flex h-full w-full flex-col ${
        compact ? "max-w-full gap-3" : "max-w-[700px] gap-4 px-6 py-6"
      }`}
    >
      <div className="nyatat-no-print flex items-center justify-end gap-1.5">
        {mode === "doc" && selectionInfo && editor && (
          <button
            type="button"
            data-testid="inline-ai-selection-button"
            onClick={() =>
              openInlineAiAt(
                editor,
                { from: selectionInfo.from, to: selectionInfo.to },
                selectionInfo.text
              )
            }
            className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{copy.inlineAi.triggerButton}</span>
          </button>
        )}

        {mode === "doc" && isCursorOnTaskItem && (
          <button
            type="button"
            disabled={convertingTask}
            onClick={() => void handleConvertInlineTask()}
            className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-60"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {convertingTask
                ? copy.editor.convertingToTask
                : copy.editor.convertToTask}
            </span>
          </button>
        )}

        <Tooltip
          label={copy.editor.historyButton}
          description={copy.editor.historyHint}
          align="end"
        >
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            aria-label={copy.editor.historyButton}
            className="nyatat-icon-btn inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Tooltip>

        <Tooltip
          label={copy.editor.findButton}
          description={copy.editor.findHint}
          shortcut="Ctrl+F"
          align="end"
        >
          <button
            type="button"
            onClick={() => {
              setFindOpen((prev) => !prev);
              setShowReplace(false);
              setFocusTrigger((n) => n + 1);
            }}
            aria-label={copy.editor.findButton}
            className="nyatat-icon-btn inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Tooltip>

        <Tooltip
          label={copy.editor.toggleModeHint}
          description={copy.editor.modeToggleDesc}
          shortcut="Ctrl+E"
          align="end"
        >
          <div
            role="group"
            aria-label={copy.editor.toggleModeHint}
            className="inline-flex rounded-md border p-0.5 text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-sidebar)",
            }}
          >
            <button
              type="button"
              onClick={() => {
                if (mode !== "doc") toggleEditorMode();
              }}
              aria-pressed={mode === "doc"}
              className="nyatat-btn rounded px-2 py-0.5 font-medium"
              style={{
                backgroundColor:
                  mode === "doc" ? "var(--bg-canvas)" : "transparent",
                color:
                  mode === "doc"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              {copy.editor.modeDoc}
            </button>
            <button
              type="button"
              onClick={() => {
                if (mode !== "raw") toggleEditorMode();
              }}
              aria-pressed={mode === "raw"}
              className="nyatat-btn rounded px-2 py-0.5 font-medium"
              style={{
                backgroundColor:
                  mode === "raw" ? "var(--bg-canvas)" : "transparent",
                color:
                  mode === "raw"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              {copy.editor.modeRaw}
            </button>
          </div>
        </Tooltip>
      </div>

      <ExternalConflictBanner relPath={relPath} />

      {assetError && (
        <p role="alert" className="text-xs" style={{ color: "var(--danger)" }}>
          {assetError}
        </p>
      )}

      {unresolvedWikiLink && (
        <div
          role="status"
          aria-live="polite"
          data-testid="unresolved-wikilink-banner"
          className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-card)",
            color: "var(--text-primary)",
          }}
        >
          <span>
            {copy.editor.wikiLinkUnresolvedPrefix}{" "}
            <strong className="font-semibold">[[{unresolvedWikiLink}]]</strong>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const cleaned = unresolvedWikiLink.replace(/\.md$/i, "").trim();
                const lastSlash = cleaned.lastIndexOf("/");
                const folderRelPath =
                  lastSlash >= 0 ? cleaned.slice(0, lastSlash) : "";
                const title =
                  lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
                setUnresolvedWikiLink(null);
                if (title) {
                  void useWorkspaceStore
                    .getState()
                    .createAndOpenNote(folderRelPath, title)
                    .catch((err) => setAssetError(formatAppError(err)));
                }
              }}
              className="rounded px-2.5 py-1 font-medium"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              {copy.editor.wikiLinkCreateNote}
            </button>
            <button
              type="button"
              onClick={() => setUnresolvedWikiLink(null)}
              aria-label={copy.status.dismiss}
              className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <FindReplaceBar
        isOpen={findOpen}
        showReplace={showReplace}
        query={findQuery}
        replaceText={replaceText}
        caseSensitive={caseSensitive}
        matchCount={matchCount}
        activeMatchIndex={safeActiveIndex}
        copy={copy}
        focusTrigger={focusTrigger}
        onQueryChange={(val) => {
          setFindQuery(val);
          setActiveMatchIndex(0);
        }}
        onReplaceTextChange={setReplaceText}
        onToggleCaseSensitive={() => {
          setCaseSensitive((c) => !c);
          setActiveMatchIndex(0);
        }}
        onToggleReplaceRow={() => setShowReplace((r) => !r)}
        onFindPrev={() => handleFindStep(-1)}
        onFindNext={() => handleFindStep(1)}
        onReplaceOne={handleReplaceOne}
        onReplaceAll={handleReplaceAll}
        onClose={() => setFindOpen(false)}
      />

      <PageHeader relPath={relPath} title={doc.title} icon={doc.icon} />

      <PropertiesPanel
        relPath={relPath}
        frontmatter={doc.frontmatter}
        folderColumns={folderColumns}
      />

      {tocHeadings.length >= 2 && (
        <MiniTOC
          headings={tocHeadings}
          activeHeadingId={activeHeadingId ?? tocHeadings[0]?.id ?? null}
          onJumpToHeading={handleJumpToHeading}
          defaultCollapsed={compact || tocHeadings.length >= 6}
        />
      )}

      {mode === "doc" ? (
        <div className="relative flex-1">
          {editor && !editor.isDestroyed && (
            <DragHandle
              editor={editor}
              onNodeChange={({ node, pos }) => {
                setHoveredBlock({ node, pos });
              }}
            >
              <div ref={blockMenuWrapperRef} className="relative flex items-center">
                <button
                  type="button"
                  onClick={() => toggleBlockMenu(!blockMenuOpen)}
                  aria-label={copy.editor.dragHandleLabel}
                  title={copy.editor.dragHandleLabel}
                  className="inline-flex h-6 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                {blockMenuOpen && (
                  <div
                    role="menu"
                    aria-label={copy.editor.dragHandleLabel}
                    className="nyatat-popover-in absolute top-7 left-0 z-30 w-56 rounded-xl border p-1.5 text-xs shadow-xl"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <p
                      className="px-2 py-1 text-[10px] font-semibold tracking-wider uppercase"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {copy.editor.turnInto}
                    </p>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) => ed.chain().setParagraph().run())
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Pilcrow className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockParagraph}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 1 }).run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Heading1 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockHeading1}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 2 }).run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Heading2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockHeading2}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 3 }).run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Heading3 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockHeading3}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().toggleTaskList().run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <CheckSquare className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockTaskList}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) => ed.chain().setDetails().run())
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <ChevronRightSquare className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockDetails}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().toggleCallout({ calloutType: "NOTE" }).run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockCallout}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().toggleCodeBlock().run()
                        )
                      }
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Code2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-medium">{copy.editor.blockCodeBlock}</span>
                    </button>

                    <div
                      className="my-1 border-t"
                      style={{ borderColor: "var(--border-subtle)" }}
                    />

                    {(hoveredBlock.node
                      ? hoveredBlock.node.type.name === "taskItem" ||
                        hoveredBlock.node.type.name === "taskList"
                      : isCursorOnTaskItem) && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={convertingTask}
                        onClick={() => {
                          toggleBlockMenu(false);
                          void handleConvertInlineTask(hoveredBlock.pos);
                        }}
                        className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-60"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} aria-hidden="true" />
                        <span className="font-medium">{copy.editor.convertToTask}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDuplicateBlock}
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                      <span>{copy.editor.duplicateBlock}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDeleteBlock}
                      className="nyatat-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--danger)" }}
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{copy.editor.deleteBlock}</span>
                    </button>
                  </div>
                )}
              </div>
            </DragHandle>
          )}

          <EditorContent editor={editor} />

          {editor && (
            <SlashMenu
              isOpen={slashState.isOpen}
              items={filteredSlashCommands}
              selectedIndex={slashState.selectedIndex}
              position={slashState.position}
              emptyLabel={copy.editor.slashEmpty}
              categoryLabels={{
                ai: copy.editor.catAi,
                basic: copy.editor.catBasic,
                lists: copy.editor.catLists,
                advanced: copy.editor.catAdvanced,
              }}
              onHoverIndex={(idx) =>
                setSlashState((prev) => ({ ...prev, selectedIndex: idx }))
              }
              onSelect={(item) => executeSlashCommand(editor, item)}
            />
          )}

          {editor && (
            <WikiLinkAutocomplete
              isOpen={wikiLinkState.isOpen}
              query={wikiLinkState.query}
              items={wikiLinkState.items}
              selectedIndex={wikiLinkState.selectedIndex}
              position={wikiLinkState.position}
              ariaLabel={copy.editor.wikiLinkAutocompleteLabel}
              emptyLabel={copy.editor.wikiLinkEmpty}
              createLabel={copy.editor.wikiLinkCreateOption}
              onHoverIndex={(idx) =>
                setWikiLinkState((prev) => ({ ...prev, selectedIndex: idx }))
              }
              onSelect={(item) => executeWikiLinkSelect(editor, item)}
            />
          )}

          <InlineAIMenu
            isOpen={inlineAiState.isOpen}
            selectionText={inlineAiState.selectionText}
            noteRelPath={relPath}
            position={inlineAiState.position}
            onApply={handleApplyInlineAi}
            onClose={() =>
              setInlineAiState((prev) => ({ ...prev, isOpen: false }))
            }
          />

          {editor && mathEditor.isOpen && (
            <div
              role="dialog"
              aria-label={copy.editor.mathEditTitle}
              data-testid="math-editor-popover"
              className="nyatat-popover-in fixed z-30 w-80 rounded-lg border p-3 shadow-lg"
              style={{
                top: `${mathEditor.position.top}px`,
                left: `${mathEditor.position.left}px`,
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-primary)",
              }}
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold">
                  {copy.editor.mathEditTitle}
                </span>
                <button
                  type="button"
                  aria-label={copy.editor.mathCancel}
                  onClick={() =>
                    setMathEditor((prev) => ({ ...prev, isOpen: false }))
                  }
                  className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <textarea
                aria-label={copy.editor.mathEditTitle}
                placeholder={copy.editor.mathPlaceholder}
                rows={mathEditor.kind === "blockMath" ? 3 : 2}
                value={mathEditor.latex}
                autoFocus
                onChange={(e) =>
                  setMathEditor((prev) => ({ ...prev, latex: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setMathEditor((prev) => ({ ...prev, isOpen: false }));
                  } else if (
                    e.key === "Enter" &&
                    (mathEditor.kind === "inlineMath" || e.ctrlKey || e.metaKey)
                  ) {
                    e.preventDefault();
                    handleApplyMathEdit();
                  }
                }}
                className="w-full rounded-md border px-2 py-1.5 font-mono text-xs focus:outline-none"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              />
              <div className="mt-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={handleDeleteMathNode}
                  className="rounded px-2 py-1 text-xs hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--danger)" }}
                >
                  {copy.editor.mathDelete}
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setMathEditor((prev) => ({ ...prev, isOpen: false }))
                    }
                    className="rounded border px-2.5 py-1 text-xs hover:bg-[var(--bg-hover)]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {copy.editor.mathCancel}
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyMathEdit}
                    className="rounded px-2.5 py-1 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--accent)",
                      color: "var(--accent-fg)",
                    }}
                  >
                    {copy.editor.mathApply}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <textarea
          ref={rawTextareaRef}
          aria-label={copy.editor.rawTextareaLabel}
          value={rawDraft}
          onChange={(e) => {
            const next = e.target.value;
            setRawDraft(next);
            scheduleSaveNote(relPath, { bodyMarkdown: next });
          }}
          onPaste={(e) => {
            const textarea = rawTextareaRef.current;
            if (!textarea) return;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            if (start === end) return;
            const pasted = e.clipboardData.getData("text/plain");
            const currentVal = textarea.value;
            const selected = currentVal.slice(start, end);
            const wrapped = applyUrlSmartPaste(selected, pasted);
            if (wrapped !== null) {
              e.preventDefault();
              const next =
                currentVal.slice(0, start) + wrapped + currentVal.slice(end);
              setRawDraft(next);
              scheduleSaveNote(relPath, { bodyMarkdown: next });
            }
          }}
          className="nyatat-scroll min-h-[360px] flex-1 resize-none rounded-lg border p-4 font-mono text-[13px] leading-relaxed"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />
      )}

      <div className="nyatat-no-print flex flex-col gap-2">
        <BacklinksPanel
          pageId={doc.id}
          relPath={doc.relPath}
          refreshToken={doc.contentHash}
        />
        <LocalGraphPanel
          relPath={doc.relPath}
          refreshToken={doc.contentHash}
        />
      </div>

      <SnapshotDrawer
        isOpen={historyOpen}
        relPath={relPath}
        onClose={() => setHistoryOpen(false)}
      />

      <footer
        className="nyatat-no-print tabular-nums flex items-center justify-between border-t pt-2 text-[11px]"
        style={{
          borderColor: "var(--border-subtle)",
          color: "var(--text-secondary)",
        }}
      >
        <span>
          {session?.isSaving
            ? copy.status.saving
            : session?.isDirty
              ? copy.status.dirty
              : copy.status.saved}
        </span>
        <span>
          {wordCount} {copy.editor.wordsLabel} · {readingMinutes}{" "}
          {copy.editor.minReadLabel}
        </span>
      </footer>
    </div>
  );
}
