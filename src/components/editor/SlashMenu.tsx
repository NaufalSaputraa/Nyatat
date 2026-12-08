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
import type { ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import type { Translations } from "../../i18n/en";

export interface SlashCommandItem {
  id: string;
  label: string;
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
      keywords: ["text", "paragraph", "p", "teks"],
      icon: <Pilcrow className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).setParagraph().run(),
    },
    {
      id: "heading1",
      label: copy.editor.blockHeading1,
      keywords: ["h1", "heading 1", "title", "judul 1"],
      icon: <Heading1 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 1 }).run(),
    },
    {
      id: "heading2",
      label: copy.editor.blockHeading2,
      keywords: ["h2", "heading 2", "subtitle", "judul 2"],
      icon: <Heading2 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 2 }).run(),
    },
    {
      id: "heading3",
      label: copy.editor.blockHeading3,
      keywords: ["h3", "heading 3", "judul 3"],
      icon: <Heading3 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setHeading({ level: 3 }).run(),
    },
    {
      id: "bulletList",
      label: copy.editor.blockBulletList,
      keywords: ["bullet", "list", "ul", "daftar"],
      icon: <List className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleBulletList().run(),
    },
    {
      id: "orderedList",
      label: copy.editor.blockOrderedList,
      keywords: ["ordered", "number", "ol", "nomor"],
      icon: <ListOrdered className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleOrderedList().run(),
    },
    {
      id: "taskList",
      label: copy.editor.blockTaskList,
      keywords: ["task", "todo", "checkbox", "checklist", "tugas"],
      icon: <CheckSquare className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleTaskList().run(),
    },
    {
      id: "details",
      label: copy.editor.blockDetails,
      keywords: ["toggle", "details", "collapse", "accordion", "detail"],
      icon: <ChevronRightSquare className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).setDetails().run(),
    },
    {
      id: "codeBlock",
      label: copy.editor.blockCodeBlock,
      keywords: ["code", "fence", "snippet", "kode"],
      icon: <Code2 className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleCodeBlock().run(),
    },
    {
      id: "table",
      label: copy.editor.blockTable,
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
      keywords: ["quote", "blockquote", "kutipan"],
      icon: <Quote className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) => clearRange(editor, range).toggleBlockquote().run(),
    },
    {
      id: "callout",
      label: copy.editor.blockCallout,
      keywords: ["callout", "note", "warning", "tip", "admonition", "info", "peringatan"],
      icon: <AlertCircle className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).setCallout({ calloutType: "NOTE" }).run(),
    },
    {
      id: "mathBlock",
      label: copy.editor.blockMath,
      keywords: ["math", "katex", "latex", "equation", "formula", "matematika", "rumus"],
      icon: <Sigma className="h-4 w-4" aria-hidden="true" />,
      run: (editor, range) =>
        clearRange(editor, range).insertBlockMath({ latex: "E = mc^2" }).run(),
    },
    {
      id: "divider",
      label: copy.editor.blockDivider,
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
      item.keywords.some((kw) => kw.toLowerCase().includes(q))
  );
}

interface SlashMenuProps {
  isOpen: boolean;
  items: SlashCommandItem[];
  selectedIndex: number;
  position: { top: number; left: number };
  emptyLabel: string;
  onHoverIndex: (index: number) => void;
  onSelect: (item: SlashCommandItem) => void;
}

export function SlashMenu({
  isOpen,
  items,
  selectedIndex,
  position,
  emptyLabel,
  onHoverIndex,
  onSelect,
}: SlashMenuProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="listbox"
      aria-label="Block commands"
      data-testid="slash-menu"
      className="nyatat-scroll fixed z-30 max-h-72 w-60 overflow-y-auto rounded-lg border p-1 shadow-lg"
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
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => onHoverIndex(idx)}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
              style={{
                backgroundColor: isSelected ? "var(--bg-active)" : "transparent",
                color: "var(--text-primary)",
              }}
            >
              <span style={{ color: "var(--text-secondary)" }}>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          );
        })
      )}
    </div>
  );
}
