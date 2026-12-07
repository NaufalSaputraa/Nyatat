import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import {
  AlertTriangle,
  Copy,
  GripVertical,
  Search,
  Trash2,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  FIND_REPLACE_PLUGIN_KEY,
  applyUrlSmartPaste,
  createNyatatExtensions,
  findMatchesInDoc,
  sanitizeHtml,
  serializeEditorMarkdown,
} from "../../lib/markdown";
import { openSafeExternalUrl, saveAsset } from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { FindReplaceBar } from "./FindReplaceBar";
import { PageHeader } from "./PageHeader";
import { PropertiesPanel } from "./PropertiesPanel";
import {
  SlashMenu,
  buildSlashCommands,
  filterSlashCommands,
  type SlashCommandItem,
} from "./SlashMenu";

export type EditorMode = "doc" | "raw";

interface SlashState {
  isOpen: boolean;
  query: string;
  range: { from: number; to: number };
  position: { top: number; left: number };
  selectedIndex: number;
}

interface RawMatchRange {
  from: number;
  to: number;
}

interface TiptapEditorProps {
  relPath: string;
  compact?: boolean;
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

export function TiptapEditor({ relPath, compact = false }: TiptapEditorProps) {
  const session = useEditorStore((s) => s.documentsByPath[relPath]);
  const scheduleSaveNote = useEditorStore((s) => s.scheduleSaveNote);
  const reloadNoteFromDisk = useEditorStore((s) => s.reloadNoteFromDisk);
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

  const [slashState, setSlashState] = useState<SlashState>({
    isOpen: false,
    query: "",
    range: { from: 0, to: 0 },
    position: { top: 0, left: 0 },
    selectedIndex: 0,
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
  const slashStateRef = useRef(slashState);
  slashStateRef.current = slashState;

  const allSlashCommands = useMemo(() => buildSlashCommands(copy), [copy]);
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
        handleClick: (_view, _pos, event) => {
          const target = event.target as HTMLElement | null;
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
        handleKeyDown: (_view, event) => {
          const currentSlash = slashStateRef.current;
          if (!currentSlash.isOpen) {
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
        scheduleSaveNote(relPath, { bodyMarkdown: markdown });
      },
      onSelectionUpdate: ({ editor: activeEditor }) => {
        const { selection } = activeEditor.state;
        if (!selection.empty) {
          closeSlashMenu();
          return;
        }
        const { $from } = selection;
        if ($from.parent.type.spec.code) {
          closeSlashMenu();
          return;
        }
        const textBefore = $from.parent.textBetween(
          0,
          $from.parentOffset,
          "\n",
          "\uFFFC"
        );
        const match = textBefore.match(/(?:^|\s)(\/([^\s/]*))$/);
        if (!match) {
          closeSlashMenu();
          return;
        }
        const fullSlash = match[1];
        const query = match[2] ?? "";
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
    setAssetError(null);
  }, [closeSlashMenu, relPath]);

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
    if (!editor || isDirty) {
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
        const latest = editor ? serializeEditorMarkdown(editor) : rawDraft;
        setRawDraft(latest);
        closeSlashMenu();
        return "raw";
      }
      if (editor) {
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

  // Global/in-editor keyboard shortcuts: Ctrl+F, Ctrl+H, Ctrl+E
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
      } else if (keyLower === "e") {
        event.preventDefault();
        toggleEditorMode();
      }
    };

    const el = containerRef.current;
    if (!el) {
      return undefined;
    }
    el.addEventListener("keydown", handleKeyDown);
    return () => el.removeEventListener("keydown", handleKeyDown);
  }, [toggleEditorMode]);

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
    if (!editor || hoveredBlock.pos < 0) return;
    const focusPos = Math.min(
      hoveredBlock.pos + 1,
      editor.state.doc.content.size
    );
    editor.chain().focus().setTextSelection(focusPos).run();
    action(editor);
    toggleBlockMenu(false);
  };

  const handleDuplicateBlock = () => {
    if (!editor || !hoveredBlock.node || hoveredBlock.pos < 0) return;
    const insertAt = hoveredBlock.pos + hoveredBlock.node.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(insertAt, hoveredBlock.node.toJSON())
      .run();
    toggleBlockMenu(false);
  };

  const handleDeleteBlock = () => {
    if (!editor || !hoveredBlock.node || hoveredBlock.pos < 0) return;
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
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 200));

  return (
    <div
      ref={containerRef}
      data-testid="nyatat-editor"
      className={`mx-auto flex h-full w-full flex-col ${
        compact ? "max-w-full gap-3" : "max-w-[700px] gap-4 px-6 py-6"
      }`}
    >
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => {
            setFindOpen((prev) => !prev);
            setShowReplace(false);
            setFocusTrigger((n) => n + 1);
          }}
          aria-label={copy.editor.findButton}
          title={copy.editor.findButton}
          className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs hover:bg-[var(--bg-hover)]"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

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
            className="rounded px-2 py-0.5 font-medium transition-colors"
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
            className="rounded px-2 py-0.5 font-medium transition-colors"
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
      </div>

      {session?.conflict && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: "var(--danger)",
            backgroundColor: "var(--bg-card)",
            color: "var(--danger)",
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{copy.status.conflict}</span>
          </div>
          <button
            type="button"
            onClick={() => void reloadNoteFromDisk(relPath)}
            className="rounded border px-2 py-0.5 font-semibold hover:bg-[var(--bg-hover)]"
            style={{ borderColor: "var(--danger)" }}
          >
            {copy.editor.reloadFromDisk}
          </button>
        </div>
      )}

      {assetError && (
        <p role="alert" className="text-xs" style={{ color: "var(--danger)" }}>
          {assetError}
        </p>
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

      {mode === "doc" ? (
        <div className="relative flex-1">
          {editor && (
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
                    className="absolute top-7 left-0 z-30 w-44 rounded-lg border p-1 text-xs shadow-lg"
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
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockParagraph}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 1 }).run()
                        )
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockHeading1}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 2 }).run()
                        )
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockHeading2}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().setHeading({ level: 3 }).run()
                        )
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockHeading3}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().toggleTaskList().run()
                        )
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockTaskList}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) => ed.chain().setDetails().run())
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockDetails}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        handleTurnInto((ed) =>
                          ed.chain().toggleCodeBlock().run()
                        )
                      }
                      className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      {copy.editor.blockCodeBlock}
                    </button>

                    <div
                      className="my-1 border-t"
                      style={{ borderColor: "var(--border-subtle)" }}
                    />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDuplicateBlock}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>{copy.editor.duplicateBlock}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDeleteBlock}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--danger)" }}
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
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
              onHoverIndex={(idx) =>
                setSlashState((prev) => ({ ...prev, selectedIndex: idx }))
              }
              onSelect={(item) => executeSlashCommand(editor, item)}
            />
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

      <footer
        className="tabular-nums flex items-center justify-between border-t pt-2 text-[11px]"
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
