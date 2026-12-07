import { useEffect, useId, useRef, useState } from "react";
import {
  Bell,
  Calendar,
  CheckSquare,
  FileText,
  Flag,
  Folder,
  Hash,
  Sparkles,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError, parseSmartInput, smartCapture } from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { Priority, SmartInputKind, SmartInputPreview } from "../../types/ipc";

export interface SmartInputModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptured?: (createdPaths: string[]) => void;
}

const PRIORITY_CYCLE: Array<Priority | null> = ["high", "medium", "low", null];
const QUICK_FOLDERS = ["Tasks", "Inbox", "Daily"] as const;

function toLocalDatetimeInputValue(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatReminderTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function SmartInputModal({
  isOpen,
  onClose,
  onCaptured,
}: SmartInputModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const parseSeqRef = useRef(0);

  const [text, setText] = useState("");
  const [preview, setPreview] = useState<SmartInputPreview | null>(null);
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

  const handleSelectKind = (nextKind: SmartInputKind) => {
    setPreview((prev) => {
      if (!prev) return prev;
      const defaultFolder = nextKind === "note" ? "Inbox" : "Tasks";
      return {
        ...prev,
        kind: nextKind,
        targetFolder: folderOverridden ? prev.targetFolder : defaultFolder,
      };
    });
  };

  const handleCyclePriority = () => {
    setPreview((prev) => {
      if (!prev) return prev;
      const currentIndex = PRIORITY_CYCLE.indexOf(prev.priority);
      const nextPriority =
        PRIORITY_CYCLE[(currentIndex + 1) % PRIORITY_CYCLE.length];
      return { ...prev, priority: nextPriority };
    });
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const trimmed = text.trim();
    if (!trimmed && !preview) return;

    setIsSubmitting(true);
    setError(null);
    try {
      const targetPreview = preview ?? (await parseSmartInput(trimmed));
      const res = await smartCapture([targetPreview]);
      await Promise.allSettled([
        useWorkspaceStore.getState().refreshTree(),
        useTaskStore.getState().loadAllTasks(),
      ]);
      onCaptured?.(res.createdPaths);
      onClose();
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

  const reminderTimeLabel = preview
    ? formatReminderTime(preview.reminderAt)
    : null;
  const dateSummary = preview?.dueDate
    ? reminderTimeLabel
      ? `${preview.dueDate} · ${reminderTimeLabel}`
      : preview.dueDate
    : reminderTimeLabel ?? copy.smartInput.noDate;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="w-full max-w-xl rounded-xl border shadow-2xl"
        style={{
          borderColor: "var(--border-strong)",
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
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => handleTextChange(e.target.value)}
            aria-label={copy.smartInput.inputLabel}
            placeholder={copy.smartInput.inputPlaceholder}
            className="w-full rounded-lg border px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          />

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

          {preview ? (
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
                {/* Kind selector chips */}
                <div
                  role="group"
                  aria-label={copy.smartInput.kindLabel}
                  className="inline-flex items-center rounded-md border p-0.5"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  {(
                    [
                      {
                        kind: "task",
                        label: copy.smartInput.kindTask,
                        Icon: CheckSquare,
                      },
                      {
                        kind: "reminder",
                        label: copy.smartInput.kindReminder,
                        Icon: Bell,
                      },
                      {
                        kind: "note",
                        label: copy.smartInput.kindNote,
                        Icon: FileText,
                      },
                    ] as const
                  ).map(({ kind, label, Icon }) => {
                    const active = preview.kind === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleSelectKind(kind)}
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

                {/* Date / Reminder chip */}
                <button
                  type="button"
                  onClick={() => setEditingDate((prev) => !prev)}
                  aria-expanded={editingDate}
                  aria-label={`${copy.smartInput.dueDateLabel}: ${dateSummary}`}
                  className="tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-strong)",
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
                  onClick={handleCyclePriority}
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
                    setFolderDraft(preview.targetFolder);
                    setEditingFolder((prev) => !prev);
                  }}
                  aria-expanded={editingFolder}
                  aria-label={`${copy.smartInput.folderLabel}: ${preview.targetFolder}`}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Folder className="h-3 w-3" aria-hidden="true" />
                  <span>@{preview.targetFolder}</span>
                </button>
              </div>

              {editingDate && (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <label className="flex items-center gap-1.5">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {copy.smartInput.dueDateLabel}
                    </span>
                    <input
                      type="date"
                      value={preview.dueDate ?? ""}
                      onChange={(e) => {
                        const val = e.target.value || null;
                        setPreview((prev) =>
                          prev ? { ...prev, dueDate: val } : prev
                        );
                      }}
                      className="rounded border px-1.5 py-0.5 text-xs"
                      style={{
                        borderColor: "var(--border-strong)",
                        backgroundColor: "var(--bg-canvas)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {copy.smartInput.reminderAtLabel}
                    </span>
                    <input
                      type="datetime-local"
                      value={toLocalDatetimeInputValue(preview.reminderAt)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const iso = raw ? new Date(raw).toISOString() : null;
                        setPreview((prev) =>
                          prev
                            ? {
                                ...prev,
                                reminderAt: iso,
                                dueDate: raw ? raw.slice(0, 10) : prev.dueDate,
                              }
                            : prev
                        );
                      }}
                      className="rounded border px-1.5 py-0.5 text-xs"
                      style={{
                        borderColor: "var(--border-strong)",
                        backgroundColor: "var(--bg-canvas)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </label>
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
                <div
                  className="flex flex-wrap items-center gap-1.5 rounded-md border p-2 text-xs"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <input
                    type="text"
                    value={folderDraft}
                    onChange={(e) => setFolderDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitFolderDraft(folderDraft);
                      }
                    }}
                    aria-label={copy.smartInput.folderLabel}
                    className="min-w-[120px] flex-1 rounded border px-2 py-0.5 text-xs"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-canvas)",
                      color: "var(--text-primary)",
                    }}
                  />
                  {QUICK_FOLDERS.map((folder) => (
                    <button
                      key={folder}
                      type="button"
                      onClick={() => commitFolderDraft(folder)}
                      className="rounded border px-2 py-0.5 text-xs hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      {folder}
                    </button>
                  ))}
                </div>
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
              disabled={isSubmitting || (!text.trim() && !preview)}
              className="rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              {isSubmitting ? copy.smartInput.submitting : copy.smartInput.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
