import { useEffect, useRef, useState } from "react";
import {
  observeElementRect,
  type Rect,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { FilePlus2, FileText, Search, X } from "lucide-react";
import { SelectPopover } from "../ui/SelectPopover";
import type { Translations } from "../../i18n/en";
import { computeNextOccurrenceDate, shiftReminderIso } from "../../lib/dateUtils";
import { isTaskStatusDone } from "../../lib/taskUtils";
import {
  listTemplates,
  toggleInlineTask as ipcToggleInlineTask,
  updateNoteProperties as ipcUpdateNoteProperties,
} from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { Priority, TaskItem, TemplateInfo } from "../../types/ipc";

export const DEFAULT_KANBAN_COLUMNS = ["To Do", "In Progress", "Done"];

export function normalizeStatusKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export function formatStatusLabel(
  raw: string,
  columns: string[] = DEFAULT_KANBAN_COLUMNS
): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const norm = normalizeStatusKey(trimmed);
  const matchedCol = columns.find((col) => normalizeStatusKey(col) === norm);
  if (matchedCol) return matchedCol;
  if (norm === "todo") return "To Do";
  if (norm === "inprogress") return "In Progress";
  if (norm === "done") return "Done";
  return trimmed
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatLocalizedStatus(
  raw: string,
  copy: Translations,
  columns: string[] = DEFAULT_KANBAN_COLUMNS
): string {
  const trimmed = raw.trim();
  if (!trimmed) return copy.views.noStatus;
  const norm = normalizeStatusKey(trimmed);
  if (norm === "todo") return copy.views.statusTodo;
  if (norm === "inprogress") return copy.views.statusInProgress;
  if (norm === "done") return copy.views.statusDone;
  return formatStatusLabel(trimmed, columns);
}

export function formatLocalizedPriority(
  priority: Priority | null | undefined,
  copy: Translations
): string {
  if (priority === "high") return copy.editor.priorityHigh;
  if (priority === "medium") return copy.editor.priorityMedium;
  if (priority === "low") return copy.editor.priorityLow;
  return copy.editor.priorityNone;
}

export function observeScrollRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb({ width: 800, height: 600 });
    } else {
      cb(rect);
    }
  });
}

export function getTaskItemKey(item: TaskItem): string {
  return item.kind === "inline" && item.lineIndex !== undefined
    ? `${item.relPath}#L${item.lineIndex}`
    : item.relPath;
}

export function getLocalIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getPreviousIsoDate(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    return getLocalIsoDate(yesterday);
  }
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  dt.setDate(dt.getDate() - 1);
  return getLocalIsoDate(dt);
}

export function normalizeDateKey(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : "";
}

export function isEditingTextElement(target: EventTarget | null): boolean {
  const isTextNode = (node: unknown): boolean => {
    if (!node || typeof node !== "object" || !("tagName" in node)) {
      return false;
    }
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") {
      return true;
    }
    if (el.isContentEditable) {
      return true;
    }
    if (
      typeof el.closest === "function" &&
      el.closest('[contenteditable="true"], [contenteditable=""]')
    ) {
      return true;
    }
    return false;
  };

  return (
    isTextNode(typeof document !== "undefined" ? document.activeElement : null) ||
    isTextNode(target)
  );
}

export function getNextStatus(
  currentStatus: string,
  columns: string[] = DEFAULT_KANBAN_COLUMNS
): string {
  const list = columns.length > 0 ? columns : DEFAULT_KANBAN_COLUMNS;
  const normCurrent = normalizeStatusKey(currentStatus);
  const idx = list.findIndex((c) => normalizeStatusKey(c) === normCurrent);
  if (idx < 0) {
    return list[0];
  }
  return list[(idx + 1) % list.length];
}

export function getNextPriority(current: Priority | null): Priority | null {
  const order: Array<Priority | null> = [null, "low", "medium", "high"];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

export async function toggleOrCycleTaskStatus(
  item: TaskItem,
  columns: string[] = DEFAULT_KANBAN_COLUMNS
): Promise<void> {
  const store = useTaskStore.getState();
  if (item.kind === "inline" && item.lineIndex !== undefined) {
    const res = await store.toggleInlineTask(item.relPath, item.lineIndex);
    if (res === null) {
      await ipcToggleInlineTask(item.relPath, item.lineIndex, item.contentHash);
    }
    return;
  }

  const nextStatus = getNextStatus(item.status, columns);
  const recurrence = item.recurrence?.trim();
  if (!item.isDone && isTaskStatusDone(nextStatus) && recurrence) {
    const nextDue = computeNextOccurrenceDate(
      item.dueDate,
      recurrence,
      getLocalIsoDate()
    );
    const nextReminder = shiftReminderIso(item.reminderAt, nextDue);
    const patch: Record<string, unknown> = {
      status: "To Do",
      due_date: nextDue,
      ...(nextReminder ? { reminder_at: nextReminder } : {}),
    };
    const res = await store.updateTaskProperties(item.relPath, patch, {
      label: `↻ ${item.title} → ${nextDue}`,
    });
    if (res === null) {
      await ipcUpdateNoteProperties(item.relPath, patch, item.contentHash);
    }
    return;
  }

  const res = await store.updateTaskProperties(item.relPath, {
    status: nextStatus,
  });
  if (res === null) {
    await ipcUpdateNoteProperties(
      item.relPath,
      { status: nextStatus },
      item.contentHash
    );
  }
}

export async function cycleTaskPriority(item: TaskItem): Promise<void> {
  if (item.kind !== "page") return;
  const nextPriority = getNextPriority(item.priority);
  const store = useTaskStore.getState();
  const res = await store.updateTaskProperties(item.relPath, {
    priority: nextPriority,
  });
  if (res === null) {
    await ipcUpdateNoteProperties(
      item.relPath,
      { priority: nextPriority },
      item.contentHash
    );
  }
}

export function StatusRingIcon({
  status,
  isDone,
  size = 15,
}: {
  status: string;
  isDone: boolean;
  size?: number;
}) {
  const normalized = status.trim().toLowerCase();
  const done = isDone || isTaskStatusDone(status);
  const inProgress =
    !done && (normalized === "in progress" || normalized === "in_progress");

  if (done) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="nyatat-check-pop shrink-0"
      >
        <circle cx="8" cy="8" r="6.5" fill="var(--success)" />
        <path
          d="M5 8.2L7 10.2L11 6"
          stroke="var(--accent-fg)"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (inProgress) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="nyatat-check-pop shrink-0"
      >
        <circle
          cx="8"
          cy="8"
          r="6"
          stroke="var(--warning)"
          strokeWidth="1.6"
        />
        <path d="M8 3.5A4.5 4.5 0 0 1 8 12.5V3.5Z" fill="var(--warning)" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="var(--text-secondary)"
        strokeWidth="1.5"
        strokeDasharray={normalized ? undefined : "2.5 2"}
      />
    </svg>
  );
}

export function PrioritySignalIcon({
  priority,
  size = 14,
}: {
  priority: Priority | null;
  size?: number;
}) {
  const activeBars =
    priority === "high" ? 3 : priority === "medium" ? 2 : priority === "low" ? 1 : 0;
  const activeColor =
    priority === "high"
      ? "var(--danger)"
      : priority === "medium"
        ? "var(--warning)"
        : "var(--text-secondary)";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1.5"
        y="8"
        width="2.5"
        height="4.5"
        rx="0.75"
        fill={activeBars >= 1 ? activeColor : "var(--text-secondary)"}
        opacity={activeBars >= 1 ? 1 : 0.24}
      />
      <rect
        x="5.75"
        y="5"
        width="2.5"
        height="7.5"
        rx="0.75"
        fill={activeBars >= 2 ? activeColor : "var(--text-secondary)"}
        opacity={activeBars >= 2 ? 1 : 0.24}
      />
      <rect
        x="10"
        y="2"
        width="2.5"
        height="10.5"
        rx="0.75"
        fill={activeBars >= 3 ? activeColor : "var(--text-secondary)"}
        opacity={activeBars >= 3 ? 1 : 0.24}
      />
    </svg>
  );
}

interface NewNoteTemplatePickerProps {
  folderRelPath: string;
  copy: Translations;
  onCreated?: () => void;
}

export function NewNoteTemplatePicker({
  folderRelPath,
  copy,
  onCreated,
}: NewNoteTemplatePickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const createAndOpenNote = useWorkspaceStore((s) => s.createAndOpenNote);
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    void listTemplates()
      .then((items) => {
        if (!cancelled) {
          setTemplates(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTemplates([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleCreate = async (templateRelPath?: string) => {
    if (creating) return;
    setCreating(true);
    try {
      const resolvedTitle = title.trim() || copy.sidebar.newNotePlaceholder;
      await createAndOpenNote(
        folderRelPath,
        resolvedTitle,
        templateRelPath ?? null
      );
      setTitle("");
      setOpen(false);
      onCreated?.();
    } finally {
      setCreating(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="nyatat-btn inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
        style={{
          backgroundColor: "var(--accent)",
          color: "var(--accent-fg)",
        }}
      >
        <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{copy.views.newButton}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={copy.views.templatesLabel}
          className="nyatat-popover-in absolute top-10 right-0 z-30 w-72 rounded-xl border p-3 shadow-xl"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
          }}
        >
          <p
            className="mb-2 text-[11px] leading-snug"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.views.templatesHint}
          </p>
          <input
            ref={titleInputRef}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreate();
              }
            }}
            placeholder={copy.views.newNoteTitlePlaceholder}
            aria-label={copy.views.newNoteTitlePlaceholder}
            className="mb-2.5 w-full rounded-lg border px-2.5 py-1.5 text-xs"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          />

          <p
            className="mb-1.5 text-[10px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.views.templatesLabel}
          </p>

          <div className="flex flex-col gap-1">
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleCreate()}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-[var(--bg-hover)]"
            >
              <FileText
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: "var(--text-secondary)" }}
                aria-hidden="true"
              />
              <span>{copy.views.blankNote}</span>
            </button>

            {loading ? (
              <p
                className="px-2 py-1 text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                ...
              </p>
            ) : templates.length === 0 ? (
              <p
                className="px-2 py-1 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.views.noTemplates}
              </p>
            ) : (
              templates.map((tpl) => (
                <button
                  key={tpl.relPath}
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreate(tpl.relPath)}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                >
                  <FileText
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{tpl.name}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export interface TaskFilterState {
  query: string;
  priority: Priority | "all";
  tag: string | null;
}

export const EMPTY_TASK_FILTER: TaskFilterState = {
  query: "",
  priority: "all",
  tag: null,
};

export function hasActiveTaskFilter(filter: TaskFilterState): boolean {
  return Boolean(
    filter.query.trim() || filter.priority !== "all" || filter.tag
  );
}

export function extractAvailableTags(items: TaskItem[]): string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const rawTag of item.tags) {
      const tag = rawTag.trim();
      if (!tag) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([tag]) => tag);
}

export function filterTaskItems(
  items: TaskItem[],
  filter: TaskFilterState
): TaskItem[] {
  const query = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.priority !== "all" && item.priority !== filter.priority) {
      return false;
    }
    if (filter.tag && !item.tags.includes(filter.tag)) {
      return false;
    }
    if (query) {
      const inTitle = item.title.toLowerCase().includes(query);
      const inPath = item.relPath.toLowerCase().includes(query);
      const inTags = item.tags.some((t) => t.toLowerCase().includes(query));
      if (!inTitle && !inPath && !inTags) {
        return false;
      }
    }
    return true;
  });
}

interface TaskFilterBarProps {
  filter: TaskFilterState;
  availableTags: string[];
  copy: Translations;
  onChange: (next: TaskFilterState) => void;
}

export function TaskFilterBar({
  filter,
  availableTags,
  copy,
  onChange,
}: TaskFilterBarProps) {
  const active = hasActiveTaskFilter(filter);
  const priorityOptions: Array<{ value: Priority | "all"; label: string }> = [
    { value: "all", label: copy.views.filterAllPriorities },
    { value: "high", label: copy.editor.priorityHigh },
    { value: "medium", label: copy.editor.priorityMedium },
    { value: "low", label: copy.editor.priorityLow },
  ];

  return (
    <div
      data-testid="task-filter-bar"
      className="flex flex-wrap items-center gap-2"
    >
      <div className="relative min-w-[180px] flex-1 sm:max-w-[260px]">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
          style={{ color: "var(--text-secondary)" }}
          aria-hidden="true"
        />
        <input
          type="search"
          value={filter.query}
          onChange={(e) => onChange({ ...filter, query: e.target.value })}
          placeholder={copy.views.filterPlaceholder}
          aria-label={copy.views.filterPlaceholder}
          className="h-7 w-full rounded-lg border pr-2.5 pl-8 text-xs outline-none transition-colors focus:border-[var(--accent)]"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-card)",
            color: "var(--text-primary)",
          }}
        />
      </div>

      <SelectPopover
        ariaLabel={copy.views.colPriority}
        value={filter.priority}
        options={priorityOptions}
        compact
        minWidth={136}
        onChange={(nextPriority) =>
          onChange({ ...filter, priority: nextPriority as Priority | "all" })
        }
      />

      {availableTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {availableTags.map((tag) => {
            const selected = filter.tag === tag;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={selected}
                onClick={() =>
                  onChange({ ...filter, tag: selected ? null : tag })
                }
                className="inline-flex h-6 items-center rounded-md border px-2 text-[11px] font-medium transition-colors"
                style={{
                  borderColor: selected
                    ? "var(--accent)"
                    : "var(--border-subtle)",
                  backgroundColor: selected
                    ? "var(--accent-soft)"
                    : "var(--bg-card)",
                  color: selected ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      )}

      {active && (
        <button
          type="button"
          onClick={() => onChange(EMPTY_TASK_FILTER)}
          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="h-3 w-3" aria-hidden="true" />
          <span>{copy.views.clearFilters}</span>
        </button>
      )}
    </div>
  );
}
