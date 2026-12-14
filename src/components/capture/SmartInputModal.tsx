import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Calendar,
  CheckSquare,
  FileText,
  Flag,
  Folder,
  Hash,
  Repeat,
  Sparkles,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  formatReminderTime,
  fromLocalDatetimeInputValue,
  toLocalDatetimeInputValue,
} from "../../lib/dateUtils";
import {
  aiParseSmartInput,
  formatAppError,
  parseSmartInput,
  smartCapture,
} from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type {
  FileTreeNode,
  Priority,
  SmartInputKind,
  SmartInputPreview,
} from "../../types/ipc";
import { DateTimePicker } from "../ui/DateTimePicker";

export interface SmartInputModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptured?: (createdPaths: string[]) => void;
  embedded?: boolean;
}

interface Tier2ItemState {
  id: number;
  checked: boolean;
  folderOverridden: boolean;
  editingFolder: boolean;
  folderDraft: string;
  preview: SmartInputPreview;
}

const PRIORITY_CYCLE: Array<Priority | null> = ["high", "medium", "low", null];
const QUICK_FOLDERS = ["Tasks", "Inbox", "Daily"] as const;

function collectWorkspaceFolders(
  nodes: FileTreeNode[],
  acc: string[] = []
): string[] {
  for (const node of nodes) {
    if (node.isDir && node.relPath) {
      acc.push(node.relPath);
      if (node.children) {
        collectWorkspaceFolders(node.children, acc);
      }
    }
  }
  return acc;
}

interface KindChipGroupProps {
  activeKind: SmartInputKind;
  onSelectKind: (kind: SmartInputKind) => void;
  labels: {
    groupLabel: string;
    task: string;
    reminder: string;
    note: string;
  };
}

function KindChipGroup({ activeKind, onSelectKind, labels }: KindChipGroupProps) {
  const options = [
    { kind: "task", label: labels.task, Icon: CheckSquare },
    { kind: "reminder", label: labels.reminder, Icon: Bell },
    { kind: "note", label: labels.note, Icon: FileText },
  ] as const;

  return (
    <div
      role="group"
      aria-label={labels.groupLabel}
      className="inline-flex items-center rounded-md border p-0.5"
      style={{
        borderColor: "var(--border-strong)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      {options.map(({ kind, label, Icon }) => {
        const active = activeKind === kind;
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectKind(kind)}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={
              active
                ? {
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }
                : {
                    color: "var(--text-secondary)",
                  }
            }
          >
            <Icon className="h-3 w-3" aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface FolderEditorProps {
  value: string;
  label: string;
  suggestions?: string[];
  className?: string;
  onChange: (next: string) => void;
  onCommit: (next: string) => void;
}

function FolderEditor({
  value,
  label,
  suggestions = [],
  className = "",
  onChange,
  onCommit,
}: FolderEditorProps) {
  const allFolders: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [...QUICK_FOLDERS, ...suggestions]) {
    const norm = candidate.trim().toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    allFolders.push(candidate);
  }
  const q = value.trim().toLowerCase();
  const isExactPreset = allFolders.some((f) => f.toLowerCase() === q);
  const matching =
    q && !isExactPreset
      ? allFolders.filter((f) => f.toLowerCase().includes(q))
      : allFolders;
  const visibleFolders = (matching.length > 0 ? matching : allFolders).slice(0, 6);

  return (
    <div
      className={`nyatat-popover-in flex flex-wrap items-center gap-1.5 rounded-md border p-2 text-xs ${className}`}
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit(value);
          }
        }}
        aria-label={label}
        className="min-w-[120px] flex-1 rounded border px-2 py-1 text-xs outline-none focus-visible:border-[var(--accent)]"
        style={{
          borderColor: "var(--border-strong)",
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-primary)",
        }}
      />
      {visibleFolders.map((folder) => {
        const isCurrent = folder.toLowerCase() === q;
        return (
          <button
            key={folder}
            type="button"
            onClick={() => onCommit(folder)}
            className="nyatat-btn rounded border px-2 py-0.5 text-xs hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: isCurrent ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: isCurrent ? "var(--accent-soft)" : "transparent",
              color: isCurrent ? "var(--accent)" : "var(--text-primary)",
            }}
          >
            {folder}
          </button>
        );
      })}
    </div>
  );
}

function applyKindChange(
  prev: SmartInputPreview,
  nextKind: SmartInputKind,
  folderOverridden: boolean
): SmartInputPreview {
  const defaultFolder = nextKind === "note" ? "Inbox" : "Tasks";
  return {
    ...prev,
    kind: nextKind,
    targetFolder: folderOverridden ? prev.targetFolder : defaultFolder,
  };
}

function cyclePriorityValue(current: Priority | null): Priority | null {
  const currentIndex = PRIORITY_CYCLE.indexOf(current);
  return PRIORITY_CYCLE[(currentIndex + 1) % PRIORITY_CYCLE.length];
}

export function SmartInputModal({
  isOpen,
  onClose,
  onCaptured,
  embedded = false,
}: SmartInputModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const parseSeqRef = useRef(0);
  const nextTier2IdRef = useRef(1);

  const [text, setText] = useState("");
  const [preview, setPreview] = useState<SmartInputPreview | null>(null);
  const [tier2Items, setTier2Items] = useState<Tier2ItemState[] | null>(null);
  const [isAiParsing, setIsAiParsing] = useState(false);
  const [folderOverridden, setFolderOverridden] = useState(false);
  const [editingDate, setEditingDate] = useState(false);
  const [editingFolder, setEditingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    parseSeqRef.current += 1;
    setText("");
    setPreview(null);
    setTier2Items(null);
    setIsAiParsing(false);
    setFolderOverridden(false);
    setEditingDate(false);
    setEditingFolder(false);
    setFolderDraft("");
    setTagDraft("");
    setIsSubmitting(false);
    setError(null);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleTextChange = (nextText: string) => {
    setText(nextText);
    setError(null);
    setTier2Items(null);
    setIsAiParsing(false);
    const trimmed = nextText.trim();
    const seq = ++parseSeqRef.current;

    if (!trimmed) {
      setPreview(null);
      setFolderOverridden(false);
      return;
    }

    void parseSmartInput(nextText)
      .then((parsed) => {
        if (parseSeqRef.current !== seq) return;
        setPreview(parsed);
        setFolderOverridden(false);
      })
      .catch((err) => {
        if (parseSeqRef.current !== seq) return;
        setError(formatAppError(err));
      });
  };

  const handleAiParse = async () => {
    const trimmed = text.trim();
    if (!trimmed || isAiParsing || isSubmitting) return;

    const seq = ++parseSeqRef.current;
    setIsAiParsing(true);
    setError(null);
    try {
      const items = await aiParseSmartInput(trimmed);
      if (parseSeqRef.current !== seq) return;
      if (items.length === 0) {
        setError(copy.smartInput.emptyAiResult);
        setIsAiParsing(false);
        return;
      }
      setTier2Items(
        items.map((item) => ({
          id: nextTier2IdRef.current++,
          checked: true,
          folderOverridden: false,
          editingFolder: false,
          folderDraft: item.targetFolder,
          preview: item,
        }))
      );
      setIsAiParsing(false);
    } catch (err) {
      if (parseSeqRef.current !== seq) return;
      setError(formatAppError(err));
      setIsAiParsing(false);
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setPreview((prev) =>
      prev
        ? { ...prev, tags: prev.tags.filter((t) => t !== tagToRemove) }
        : prev
    );
  };

  const handleAddTag = () => {
    const cleaned = tagDraft.trim().replace(/^#+/, "");
    if (!cleaned) return;
    setPreview((prev) => {
      if (!prev) return prev;
      if (prev.tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
        return prev;
      }
      return { ...prev, tags: [...prev.tags, cleaned] };
    });
    setTagDraft("");
  };

  const commitFolderDraft = (nextFolder: string) => {
    const cleaned = nextFolder.trim().replace(/^@+/, "");
    if (cleaned) {
      setFolderOverridden(true);
      setPreview((prev) => (prev ? { ...prev, targetFolder: cleaned } : prev));
    }
    setEditingFolder(false);
  };

  const updateTier2Item = (
    itemId: number,
    updater: (item: Tier2ItemState) => Tier2ItemState
  ) => {
    setTier2Items((prev) =>
      prev ? prev.map((item) => (item.id === itemId ? updater(item) : item)) : prev
    );
  };

  const commitTier2FolderDraft = (itemId: number, nextFolder: string) => {
    const cleaned = nextFolder.trim().replace(/^@+/, "");
    updateTier2Item(itemId, (item) => ({
      ...item,
      editingFolder: false,
      folderOverridden: cleaned ? true : item.folderOverridden,
      preview: cleaned
        ? { ...item.preview, targetFolder: cleaned }
        : item.preview,
    }));
  };

  const captureItemsAndClose = async (itemsToCapture: SmartInputPreview[]) => {
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await smartCapture(itemsToCapture);
      const refreshTasks: Promise<unknown>[] = [
        useWorkspaceStore.getState().refreshTree(),
      ];
      if (!embedded) {
        refreshTasks.push(useTaskStore.getState().loadAllTasks());
      }
      await Promise.allSettled(refreshTasks);
      onCaptured?.(res.createdPaths);
      onClose();
    } catch (err) {
      setError(formatAppError(err));
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isAiParsing) return;

    if (tier2Items) {
      const selected = tier2Items
        .filter((item) => item.checked)
        .map((item) => item.preview);
      if (selected.length === 0) return;
      await captureItemsAndClose(selected);
      return;
    }

    const trimmed = text.trim();
    if (!trimmed && !preview) return;

    try {
      const targetPreview = preview ?? (await parseSmartInput(trimmed));
      await captureItemsAndClose([targetPreview]);
    } catch (err) {
      setError(formatAppError(err));
      setIsSubmitting(false);
    }
  };

  const priorityLabel = (p: Priority | null): string => {
    if (p === "high") return copy.editor.priorityHigh;
    if (p === "medium") return copy.editor.priorityMedium;
    if (p === "low") return copy.editor.priorityLow;
    return copy.smartInput.priorityNone;
  };

  const priorityColor = (p: Priority | null): string => {
    if (p === "high") return "var(--danger)";
    if (p === "medium") return "var(--warning)";
    if (p === "low") return "var(--success)";
    return "var(--text-secondary)";
  };

  const formatItemDateSummary = (itemPreview: SmartInputPreview): string => {
    const reminderTimeLabel = formatReminderTime(itemPreview.reminderAt);
    if (itemPreview.dueDate) {
      return reminderTimeLabel
        ? `${itemPreview.dueDate} · ${reminderTimeLabel}`
        : itemPreview.dueDate;
    }
    return reminderTimeLabel ?? copy.smartInput.noDate;
  };

  const kindLabels = {
    groupLabel: copy.smartInput.kindLabel,
    task: copy.smartInput.kindTask,
    reminder: copy.smartInput.kindReminder,
    note: copy.smartInput.kindNote,
  };

  const dateSummary = preview
    ? formatItemDateSummary(preview)
    : copy.smartInput.noDate;

  const checkedTier2Count = tier2Items
    ? tier2Items.filter((item) => item.checked).length
    : 0;

  const canSubmit = tier2Items
    ? checkedTier2Count > 0 && !isSubmitting && !isAiParsing
    : Boolean(text.trim() || preview) && !isSubmitting && !isAiParsing;

  const dialogBody = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      className={
        embedded
          ? "flex min-h-screen w-full flex-col"
          : "nyatat-modal-surface w-full max-w-xl rounded-xl border shadow-2xl"
      }
      style={{
        borderColor: embedded ? undefined : "var(--border-strong)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
      }}
    >
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2">
          <Sparkles
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <div>
            <h2 id={headingId} className="text-sm font-semibold">
              {copy.smartInput.title}
            </h2>
            <p
              className="text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.smartInput.subtitle}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={copy.smartInput.cancel}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4">
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab" && !e.shiftKey && !tier2Items && text.trim()) {
                  e.preventDefault();
                  void handleAiParse();
                }
              }}
              aria-label={copy.smartInput.inputLabel}
              placeholder={copy.smartInput.inputPlaceholder}
              className="min-w-0 flex-1 rounded-lg border px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="button"
              onClick={() => void handleAiParse()}
              disabled={!text.trim() || isAiParsing || isSubmitting}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            >
              <span>
                {isAiParsing
                  ? copy.smartInput.aiParsing
                  : copy.smartInput.aiParse}
              </span>
            </button>
          </div>

          {error && (
            <p
              role="alert"
              className="mt-2 rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          {tier2Items ? (
            <div className="mt-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span
                  className="font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.smartInput.tier2Summary} ({checkedTier2Count}/
                  {tier2Items.length})
                </span>
                <button
                  type="button"
                  onClick={() => setTier2Items(null)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                  <span>{copy.smartInput.backToQuickParse}</span>
                </button>
              </div>

              <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
                {tier2Items.map((item) => {
                  const itemTags = item.preview.tags ?? [];
                  return (
                    <div
                      key={item.id}
                      className="space-y-2 rounded-lg border p-3"
                      style={{
                        borderColor: item.checked
                          ? "var(--border-strong)"
                          : "var(--border-subtle)",
                        backgroundColor: "var(--bg-sidebar)",
                        opacity: item.checked ? 1 : 0.65,
                      }}
                    >
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          onChange={(e) =>
                            updateTier2Item(item.id, (prevItem) => ({
                              ...prevItem,
                              checked: e.target.checked,
                            }))
                          }
                          aria-label={`${copy.smartInput.includeItem}: ${
                            item.preview.title || copy.editor.untitled
                          }`}
                          className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        />
                        <p className="min-w-0 flex-1 truncate text-sm font-medium">
                          {item.preview.title || copy.editor.untitled}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pl-6">
                        <KindChipGroup
                          activeKind={item.preview.kind}
                          labels={kindLabels}
                          onSelectKind={(nextKind) =>
                            updateTier2Item(item.id, (prevItem) => ({
                              ...prevItem,
                              preview: applyKindChange(
                                prevItem.preview,
                                nextKind,
                                prevItem.folderOverridden
                              ),
                            }))
                          }
                        />

                        <button
                          type="button"
                          onClick={() =>
                            updateTier2Item(item.id, (prevItem) => ({
                              ...prevItem,
                              preview: {
                                ...prevItem.preview,
                                priority: cyclePriorityValue(
                                  prevItem.preview.priority
                                ),
                              },
                            }))
                          }
                          aria-label={`${copy.smartInput.priorityLabel}: ${priorityLabel(
                            item.preview.priority
                          )}`}
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                          style={{
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-card)",
                            color: priorityColor(item.preview.priority),
                          }}
                        >
                          <Flag className="h-3 w-3" aria-hidden="true" />
                          <span>{priorityLabel(item.preview.priority)}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            updateTier2Item(item.id, (prevItem) => ({
                              ...prevItem,
                              folderDraft: prevItem.preview.targetFolder,
                              editingFolder: !prevItem.editingFolder,
                            }))
                          }
                          aria-expanded={item.editingFolder}
                          aria-label={`${copy.smartInput.folderLabel}: ${item.preview.targetFolder}`}
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                          style={{
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-card)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <Folder className="h-3 w-3" aria-hidden="true" />
                          <span>@{item.preview.targetFolder}</span>
                        </button>

                        {(item.preview.dueDate || item.preview.reminderAt) && (
                          <span
                            className="tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs"
                            style={{
                              borderColor: "var(--border-subtle)",
                              backgroundColor: "var(--bg-card)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <Calendar className="h-3 w-3" aria-hidden="true" />
                            <span>{formatItemDateSummary(item.preview)}</span>
                          </span>
                        )}
                      </div>

                      {item.editingFolder && (
                        <FolderEditor
                          className="ml-6"
                          value={item.folderDraft}
                          label={copy.smartInput.folderLabel}
                          onChange={(val) =>
                            updateTier2Item(item.id, (prevItem) => ({
                              ...prevItem,
                              folderDraft: val,
                            }))
                          }
                          onCommit={(val) => commitTier2FolderDraft(item.id, val)}
                        />
                      )}

                      {itemTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pl-6">
                          {itemTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
                              style={{
                                borderColor: "var(--border-subtle)",
                                backgroundColor: "var(--accent-soft)",
                                color: "var(--text-primary)",
                              }}
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : preview ? (
            <div
              className="mt-3 space-y-2.5 rounded-lg border p-3"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-sidebar)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-sm font-medium">
                  {preview.title || copy.editor.untitled}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <KindChipGroup
                  activeKind={preview.kind}
                  labels={kindLabels}
                  onSelectKind={(nextKind) =>
                    setPreview((prev) =>
                      prev ? applyKindChange(prev, nextKind, folderOverridden) : prev
                    )
                  }
                />

                {/* Date / Reminder chip */}
                <button
                  type="button"
                  onClick={() => {
                    setEditingFolder(false);
                    setEditingDate((prev) => !prev);
                  }}
                  aria-expanded={editingDate}
                  aria-label={`${copy.smartInput.dueDateLabel}: ${dateSummary}`}
                  className="tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: editingDate
                      ? "var(--accent)"
                      : "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                    color:
                      preview.dueDate || preview.reminderAt
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                  }}
                >
                  <Calendar className="h-3 w-3" aria-hidden="true" />
                  <span>{dateSummary}</span>
                </button>

                {/* Priority chip */}
                <button
                  type="button"
                  onClick={() =>
                    setPreview((prev) =>
                      prev
                        ? { ...prev, priority: cyclePriorityValue(prev.priority) }
                        : prev
                    )
                  }
                  aria-label={`${copy.smartInput.priorityLabel}: ${priorityLabel(preview.priority)}`}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                    color: priorityColor(preview.priority),
                  }}
                >
                  <Flag className="h-3 w-3" aria-hidden="true" />
                  <span>{priorityLabel(preview.priority)}</span>
                </button>

                {/* Target folder chip */}
                <button
                  type="button"
                  onClick={() => {
                    setEditingDate(false);
                    setFolderDraft(preview.targetFolder);
                    setEditingFolder((prev) => !prev);
                  }}
                  aria-expanded={editingFolder}
                  aria-label={`${copy.smartInput.folderLabel}: ${preview.targetFolder}`}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: editingFolder
                      ? "var(--accent)"
                      : "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Folder className="h-3 w-3" aria-hidden="true" />
                  <span>@{preview.targetFolder}</span>
                </button>

                {preview.recurrence && (
                  <button
                    type="button"
                    data-testid="smart-input-recurrence-chip"
                    onClick={() => {
                      const order = ["daily", "weekdays", "weekly", "monthly"];
                      const idx = order.indexOf(preview.recurrence ?? "");
                      const next =
                        idx >= 0 && idx < order.length - 1
                          ? order[idx + 1]
                          : null;
                      setPreview((prev) =>
                        prev ? { ...prev, recurrence: next } : prev
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      borderColor: "var(--accent)",
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <Repeat className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {preview.recurrence === "daily"
                        ? copy.editor.recurrenceDaily
                        : preview.recurrence === "weekdays"
                          ? copy.editor.recurrenceWeekdays
                          : preview.recurrence === "weekly"
                            ? copy.editor.recurrenceWeekly
                            : preview.recurrence === "monthly"
                              ? copy.editor.recurrenceMonthly
                              : preview.recurrence}
                    </span>
                  </button>
                )}
              </div>

              {editingDate && (
                <div
                  className="nyatat-popover-in flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {copy.smartInput.dueDateLabel}
                    </span>
                    <DateTimePicker
                      ariaLabel={copy.smartInput.dueDateLabel}
                      mode="date"
                      compact
                      language={language}
                      value={preview.dueDate ?? ""}
                      onChange={(val) =>
                        setPreview((prev) =>
                          prev ? { ...prev, dueDate: val || null } : prev
                        )
                      }
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {copy.smartInput.reminderAtLabel}
                    </span>
                    <DateTimePicker
                      ariaLabel={copy.smartInput.reminderAtLabel}
                      mode="datetime"
                      compact
                      language={language}
                      value={toLocalDatetimeInputValue(preview.reminderAt)}
                      onChange={(raw) => {
                        if (!raw.trim()) {
                          setPreview((prev) =>
                            prev ? { ...prev, reminderAt: null } : prev
                          );
                          return;
                        }
                        const iso = fromLocalDatetimeInputValue(raw);
                        if (!iso) {
                          return;
                        }
                        setPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                reminderAt: iso,
                                dueDate: raw.slice(0, 10),
                              }
                            : prev
                        );
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPreview((prev) =>
                        prev ? { ...prev, dueDate: null, reminderAt: null } : prev
                      );
                      setEditingDate(false);
                    }}
                    className="rounded px-2 py-0.5 text-xs hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.smartInput.clearDate}
                  </button>
                </div>
              )}

              {editingFolder && (
                <FolderEditor
                  value={folderDraft}
                  label={copy.smartInput.folderLabel}
                  suggestions={collectWorkspaceFolders(
                    useWorkspaceStore.getState().tree
                  )}
                  onChange={setFolderDraft}
                  onCommit={commitFolderDraft}
                />
              )}

              {/* Tags row */}
              <div className="flex flex-wrap items-center gap-1.5">
                {preview.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      aria-label={`Remove tag ${tag}`}
                      className="rounded-full p-0.5 hover:bg-[var(--bg-hover)]"
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
                <div className="inline-flex items-center gap-1">
                  <Hash
                    className="h-3 w-3"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    placeholder={copy.smartInput.addTagPlaceholder}
                    className="w-24 bg-transparent text-xs outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <p
              className="mt-3 text-xs leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.smartInput.emptyHint}
            </p>
          )}

          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-secondary)",
              }}
            >
              {copy.smartInput.cancel}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              {isSubmitting
                ? copy.smartInput.submitting
                : tier2Items
                  ? copy.smartInput.captureSelected
                  : copy.smartInput.submit}
            </button>
          </div>
        </form>
      </div>
  );

  if (embedded) {
    return dialogBody;
  }

  return (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {dialogBody}
    </div>
  );
}
