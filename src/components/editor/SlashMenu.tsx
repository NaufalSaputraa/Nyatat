import {
  AlertCircle,
  ArrowUpRight,
  CheckSquare,
  ChevronRightSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Sigma,
  Sparkles,
  Table2,
} from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import type { Translations } from "../../i18n/en";

export type SlashCategory = "ai" | "basic" | "lists" | "advanced";

export interface SlashCommandItem {
  id: string;
  label: string;
  description?: string;
  category?: SlashCategory;
  hint?: string;
  keywords: string[];
  icon: ReactNode;
  run: (editor: Editor, range: { from: number; to: number }) => void;
}

export function buildSlashCommands(copy: Translations): SlashCommandItem[] {
  const clearRange = (editor: Editor, range: { from: number; to: number }) =>
    editor.chain().focus().deleteRange(range);

  return [
    {
      id: "paragraph",
      label: copy.editor.blockParagraph,
      description: copy.editor.blockParagraphDesc,
      category: "basic",
      keywords: ["text", "paragraph", "p", "teks"],
      icon: <Pilcrow className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).setParagraph().run(),
    },
    {
      id: "heading1",
      label: copy.editor.blockHeading1,
      description: copy.editor.blockHeading1Desc,
      category: "basic",
      hint: "#",
      keywords: ["h1", "heading 1", "title", "judul 1"],
      icon: <Heading1 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 1 }).run(),
    },
    {
      id: "heading2",
      label: copy.editor.blockHeading2,
      description: copy.editor.blockHeading2Desc,
      category: "basic",
      hint: "##",
      keywords: ["h2", "heading 2", "subtitle", "judul 2"],
      icon: <Heading2 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 2 }).run(),
    },
    {
      id: "heading3",
      label: copy.editor.blockHeading3,
      description: copy.editor.blockHeading3Desc,
      category: "basic",
      hint: "###",
      keywords: ["h3", "heading 3", "judul 3"],
      icon: <Heading3 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 3 }).run(),
    },
    {
      id: "bulletList",
      label: copy.editor.blockBulletList,
      description: copy.editor.blockBulletListDesc,
      category: "lists",
      hint: "-",
      keywords: ["bullet", "list", "ul", "daftar"],
      icon: <List className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleBulletList().run(),
    },
    {
      id: "orderedList",
      label: copy.editor.blockOrderedList,
      description: copy.editor.blockOrderedListDesc,
      category: "lists",
      hint: "1.",
      keywords: ["ordered", "number", "ol", "nomor"],
      icon: <ListOrdered className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleOrderedList().run(),
    },
    {
      id: "taskList",
      label: copy.editor.blockTaskList,
      description: copy.editor.blockTaskListDesc,
      category: "lists",
      hint: "[]",
      keywords: ["task", "todo", "checkbox", "checklist", "tugas"],
      icon: <CheckSquare className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleTaskList().run(),
    },
    {
      id: "details",
      label: copy.editor.blockDetails,
      description: copy.editor.blockDetailsDesc,
      category: "lists",
      hint: "▶",
      keywords: ["toggle", "details", "collapse", "accordion", "detail"],
      icon: <ChevronRightSquare className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).setDetails().run(),
    },
    {
      id: "codeBlock",
      label: copy.editor.blockCodeBlock,
      description: copy.editor.blockCodeBlockDesc,
      category: "advanced",
      hint: "```",
      keywords: ["code", "fence", "snippet", "kode"],
      icon: <Code2 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleCodeBlock().run(),
    },
    {
      id: "table",
      label: copy.editor.blockTable,
      description: copy.editor.blockTableDesc,
      category: "advanced",
      hint: "| |",
      keywords: ["table", "grid", "tabel"],
      icon: <Table2 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range)
          .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
          .run(),
    },
    {
      id: "blockquote",
      label: copy.editor.blockBlockquote,
      description: copy.editor.blockBlockquoteDesc,
      category: "advanced",
      hint: ">",
      keywords: ["quote", "blockquote", "kutipan"],
      icon: <Quote className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleBlockquote().run(),
    },
    {
      id: "callout",
      label: copy.editor.blockCallout,
      description: copy.editor.blockCalloutDesc,
      category: "advanced",
      hint: "[!NOTE]",
      keywords: ["callout", "note", "warning", "tip", "admonition", "info", "peringatan"],
      icon: <AlertCircle className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setCallout({ calloutType: "NOTE" }).run(),
    },
    {
      id: "mathBlock",
      label: copy.editor.blockMath,
      description: copy.editor.blockMathDesc,
      category: "advanced",
      hint: "$$",
      keywords: ["math", "katex", "latex", "equation", "formula", "matematika", "rumus"],
      icon: <Sigma className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).insertBlockMath({ latex: "E = mc^2" }).run(),
    },
    {
      id: "divider",
      label: copy.editor.blockDivider,
      description: copy.editor.blockDividerDesc,
      category: "advanced",
      hint: "---",
      keywords: ["divider", "hr", "line", "separator", "garis"],
      icon: <Minus className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).setHorizontalRule().run(),
    },
  ];
}

export function buildConvertToTaskSlashCommand(
  copy: Translations,
  onConvert: () => void
): SlashCommandItem {
  return {
    id: "convertToTask",
    label: copy.editor.convertToTask,
    description: copy.editor.convertToTaskDesc,
    category: "ai",
    keywords: ["convert", "task", "page", "ubah", "tugas"],
    icon: <ArrowUpRight className="h-4 w-4" aria-hidden="true" />,
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      onConvert();
    },
  };
}

export function buildAiSlashCommand(
  copy: Translations,
  onOpenAi: (cursorPos: number) => void
): SlashCommandItem {
  return {
    id: "ai",
    label: copy.editor.blockAi,
    description: copy.editor.blockAiDesc,
    category: "ai",
    hint: "/ai",
    keywords: ["ai", "ask", "assistant", "generate", "tanya", "bantu"],
    icon: <Sparkles className="h-4 w-4" aria-hidden="true" />,
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      onOpenAi(editor.state.selection.from);
    },
  };
}

export function filterSlashCommands(
  items: SlashCommandItem[],
  query: string
): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items;
  }
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      (item.description && item.description.toLowerCase().includes(q)) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(q))
  );
}

interface SlashMenuProps {
  isOpen: boolean;
  items: SlashCommandItem[];
  selectedIndex: number;
  position: { top: number; left: number };
  emptyLabel: string;
  categoryLabels?: Record<SlashCategory, string>;
  onHoverIndex: (index: number) => void;
  onSelect: (item: SlashCommandItem) => void;
}

const DEFAULT_CATEGORY_LABELS: Record<SlashCategory, string> = {
  ai: "AI & Workflow",
  basic: "Basic Blocks",
  lists: "Lists & Tasks",
  advanced: "Structured & Math",
};

export function SlashMenu({
  isOpen,
  items,
  selectedIndex,
  position,
  emptyLabel,
  categoryLabels = DEFAULT_CATEGORY_LABELS,
  onHoverIndex,
  onSelect,
}: SlashMenuProps) {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!isOpen) return;
    const activeEl = optionRefs.current[selectedIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [isOpen, selectedIndex]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="listbox"
      aria-label="Block commands"
      data-testid="slash-menu"
      className="nyatat-popover-in nyatat-scroll fixed z-30 max-h-80 w-80 overflow-y-auto rounded-xl border p-1.5 shadow-xl"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        borderColor: "var(--border-strong)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
      }}
    >
      {items.length === 0 ? (
        <div
          className="px-2.5 py-2 text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          {emptyLabel}
        </div>
      ) : (
        items.map((item, idx) => {
          const isSelected = idx === selectedIndex;
          const prevCategory = idx > 0 ? items[idx - 1]?.category : undefined;
          const showCategoryHeader =
            item.category && item.category !== prevCategory;
          const isAiItem = item.id === "ai";

          return (
            <div key={item.id}>
              {showCategoryHeader && item.category && (
                <p
                  className="px-2 pt-1.5 pb-1 text-[10px] font-semibold tracking-wider uppercase"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {categoryLabels[item.category]}
                </p>
              )}
              <button
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(item);
                }}
                onMouseEnter={() => onHoverIndex(idx)}
                className="nyatat-btn flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left"
                style={{
                  backgroundColor: isSelected ? "var(--bg-active)" : "transparent",
                  color: "var(--text-primary)",
                }}
              >
                <span
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border"
                  style={{
                    borderColor: isSelected
                      ? "var(--border-strong)"
                      : "var(--border-subtle)",
                    backgroundColor: isAiItem
                      ? "var(--accent-soft)"
                      : "var(--bg-sidebar)",
                    color: isAiItem
                      ? "var(--accent)"
                      : isSelected
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                  }}
                >
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">
                    {item.label}
                  </span>
                  {item.description && (
                    <span
                      className="block truncate text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {item.description}
                    </span>
                  )}
                </span>
                {item.hint && (
                  <kbd
                    className="tabular-nums shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--bg-sidebar)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {item.hint}
                  </kbd>
                )}
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}
