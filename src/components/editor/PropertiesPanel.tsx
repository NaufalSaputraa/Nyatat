import { useState } from "react";
import { ChevronRight, Plus, Tag, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  fromLocalDatetimeInputValue,
  toLocalDatetimeInputValue,
} from "../../lib/dateUtils";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { Priority } from "../../types/ipc";
import { Collapse } from "../ui/Collapse";
import { DateTimePicker } from "../ui/DateTimePicker";
import { SelectPopover } from "../ui/SelectPopover";
import {
  PrioritySignalIcon,
  StatusRingIcon,
  formatLocalizedPriority,
  formatLocalizedStatus,
  normalizeStatusKey,
} from "../views/taskViewUtils";

const RESERVED_FRONTMATTER_KEYS = new Set([
  "id",
  "title",
  "icon",
  "status",
  "priority",
  "due_date",
  "dueDate",
  "due",
  "reminder_at",
  "recurrence",
  "tags",
]);

interface PropertiesPanelProps {
  relPath: string;
  frontmatter: Record<string, unknown>;
  folderColumns?: string[];
}

function asString(val: unknown): string {
  return typeof val === "string" ? val : val == null ? "" : String(val);
}

function asTags(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof val === "string" && val.trim()) {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function PropertiesPanel({
  relPath,
  frontmatter,
  folderColumns = ["To Do", "In Progress", "Done"],
}: PropertiesPanelProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;

  const [expanded, setExpanded] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});

  const status = asString(frontmatter.status);
  const priority = asString(frontmatter.priority);
  const dueDate = asString(
    frontmatter.due_date ?? frontmatter.dueDate ?? frontmatter.due
  );
  const reminderAt = asString(frontmatter.reminder_at);
  const recurrence = asString(frontmatter.recurrence);
  const tags = asTags(frontmatter.tags);

  const customEntries = Object.entries(frontmatter).filter(
    ([key]) => !RESERVED_FRONTMATTER_KEYS.has(key)
  );

  const matchedFolderStatus = folderColumns.find(
    (col) => normalizeStatusKey(col) === normalizeStatusKey(status)
  );
  const selectStatusValue = matchedFolderStatus ?? status;

  const statusOptions = Array.from(
    new Set(
      selectStatusValue && !folderColumns.includes(selectStatusValue)
        ? [...folderColumns, selectStatusValue]
        : folderColumns
    )
  );

  const patchProps = (patch: Record<string, unknown>) => {
    void useEditorStore.getState().updateProperties(relPath, patch).catch(() => undefined);
  };

  const handleAddTag = () => {
    const clean = newTag.trim().replace(/^#/, "");
    if (!clean) return;
    if (!tags.includes(clean)) {
      patchProps({ tags: [...tags, clean] });
    }
    setNewTag("");
  };

  const handleRemoveTag = (target: string) => {
    const next = tags.filter((t) => t !== target);
    patchProps({ tags: next.length > 0 ? next : null });
  };

  const handleAddCustomProperty = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = newKey.trim();
    if (!cleanKey || RESERVED_FRONTMATTER_KEYS.has(cleanKey)) {
      return;
    }
    patchProps({ [cleanKey]: newVal.trim() });
    setNewKey("");
    setNewVal("");
  };

  const hasAnyVisibleProperty =
    Boolean(
      status ||
        priority ||
        dueDate ||
        reminderAt ||
        recurrence ||
        tags.length > 0
    ) || customEntries.length > 0;

  return (
    <section
      aria-label={copy.editor.properties}
      data-testid="properties-panel"
      className="rounded-lg border text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-sidebar)",
      }}
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 px-2.5 py-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-label={
              expanded
                ? copy.editor.collapseProperties
                : copy.editor.expandProperties
            }
            className="nyatat-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <ChevronRight
              className={`nyatat-chevron h-3.5 w-3.5 ${expanded ? "rotate-90" : ""}`}
              aria-hidden="true"
            />
            <span>{copy.editor.properties}</span>
          </button>

          {!hasAnyVisibleProperty && !expanded && (
            <span style={{ color: "var(--text-secondary)" }}>
              · {copy.editor.noProperties}
            </span>
          )}

          {status && (
            <span
              className="rounded px-1.5 py-0.5 font-medium"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            >
              {formatLocalizedStatus(status, copy, folderColumns)}
            </span>
          )}

          {priority && (
            <span
              className="rounded px-1.5 py-0.5 font-medium uppercase"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {formatLocalizedPriority(priority as Priority, copy)}
            </span>
          )}

          {dueDate && (
            <span
              className="tabular-nums rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-secondary)",
              }}
            >
              {dueDate}
            </span>
          )}

          {reminderAt && (
            <span
              className="tabular-nums rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-secondary)",
              }}
            >
              🔔 {toLocalDatetimeInputValue(reminderAt) || reminderAt}
            </span>
          )}

          {recurrence && (
            <span
              className="rounded px-1.5 py-0.5 font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              ↻{" "}
              {recurrence === "daily"
                ? copy.editor.recurrenceDaily
                : recurrence === "weekdays"
                  ? copy.editor.recurrenceWeekdays
                  : recurrence === "weekly"
                    ? copy.editor.recurrenceWeekly
                    : recurrence === "monthly"
                      ? copy.editor.recurrenceMonthly
                      : recurrence}
            </span>
          )}

          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-secondary)",
              }}
            >
              #{tag}
            </span>
          ))}

          {customEntries.length > 0 && !expanded && (
            <span
              className="tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              +{customEntries.length}
            </span>
          )}
        </div>
      </div>

      <Collapse open={expanded}>
        <div
          className="grid grid-cols-1 gap-2 border-t px-3 py-2.5 sm:grid-cols-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propStatus}
            </span>
            <SelectPopover
              ariaLabel={copy.editor.propStatus}
              value={selectStatusValue}
              compact
              minWidth={168}
              className="min-w-[148px]"
              options={[
                {
                  value: "",
                  label: copy.editor.clearStatusOption,
                  icon: <StatusRingIcon status="" isDone={false} size={13} />,
                },
                ...statusOptions.map((col) => ({
                  value: col,
                  label: formatLocalizedStatus(col, copy, folderColumns),
                  icon: (
                    <StatusRingIcon
                      status={col}
                      isDone={normalizeStatusKey(col) === "done"}
                      size={13}
                    />
                  ),
                })),
              ]}
              onChange={(val) => patchProps({ status: val || null })}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propPriority}
            </span>
            <SelectPopover
              ariaLabel={copy.editor.propPriority}
              value={priority}
              compact
              minWidth={168}
              className="min-w-[148px]"
              options={[
                {
                  value: "",
                  label: copy.editor.clearPriorityOption,
                  icon: <PrioritySignalIcon priority={null} size={13} />,
                },
                {
                  value: "high",
                  label: copy.editor.priorityHigh,
                  icon: <PrioritySignalIcon priority="high" size={13} />,
                },
                {
                  value: "medium",
                  label: copy.editor.priorityMedium,
                  icon: <PrioritySignalIcon priority="medium" size={13} />,
                },
                {
                  value: "low",
                  label: copy.editor.priorityLow,
                  icon: <PrioritySignalIcon priority="low" size={13} />,
                },
              ]}
              onChange={(val) => patchProps({ priority: val || null })}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propDueDate}
            </span>
            <DateTimePicker
              ariaLabel={copy.editor.propDueDate}
              mode="date"
              value={dueDate}
              compact
              language={language}
              className="min-w-[148px]"
              onChange={(nextDate) =>
                patchProps({
                  due_date: nextDate || null,
                  ...(frontmatter.due !== undefined ? { due: null } : {}),
                })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propReminderAt}
            </span>
            <DateTimePicker
              ariaLabel={copy.editor.propReminderAt}
              mode="datetime"
              value={toLocalDatetimeInputValue(reminderAt)}
              compact
              language={language}
              className="min-w-[148px]"
              onChange={(raw) => {
                if (!raw.trim()) {
                  patchProps({ reminder_at: null });
                  return;
                }
                const utcIso = fromLocalDatetimeInputValue(raw);
                if (!utcIso) {
                  return;
                }
                patchProps({ reminder_at: utcIso });
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propRecurrence}
            </span>
            <SelectPopover
              ariaLabel={copy.editor.propRecurrence}
              value={recurrence}
              compact
              minWidth={148}
              options={[
                { value: "", label: copy.editor.recurrenceNone },
                { value: "daily", label: copy.editor.recurrenceDaily },
                { value: "weekdays", label: copy.editor.recurrenceWeekdays },
                { value: "weekly", label: copy.editor.recurrenceWeekly },
                { value: "monthly", label: copy.editor.recurrenceMonthly },
              ]}
              onChange={(val) => patchProps({ recurrence: val || null })}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:col-span-2">
            <span
              className="inline-flex items-center gap-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <Tag className="h-3 w-3" aria-hidden="true" />
              {copy.editor.propTags}:
            </span>
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveTag(tag)}
                  aria-label={`${copy.editor.clearValue} ${tag}`}
                  className="rounded hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
            <input
              type="text"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  handleAddTag();
                }
              }}
              placeholder={copy.editor.addTagPlaceholder}
              aria-label={copy.editor.addTagPlaceholder}
              className="w-28 rounded border px-2 py-0.5 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {customEntries.map(([key, value]) => {
            const currentVal =
              key in customDrafts ? customDrafts[key] : asString(value);
            return (
              <div
                key={key}
                className="flex items-center justify-between gap-2 sm:col-span-2"
              >
                <span
                  className="font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {key}
                </span>
                <div className="flex flex-1 items-center gap-1">
                  <input
                    type="text"
                    aria-label={key}
                    value={currentVal}
                    onChange={(e) =>
                      setCustomDrafts((prev) => ({
                        ...prev,
                        [key]: e.target.value,
                      }))
                    }
                    onBlur={() => {
                      const next = (customDrafts[key] ?? asString(value)).trim();
                      if (next !== asString(value)) {
                        patchProps({ [key]: next });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const next = (customDrafts[key] ?? asString(value)).trim();
                        patchProps({ [key]: next });
                      }
                    }}
                    className="min-w-0 flex-1 rounded border px-2 py-1 text-xs"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-canvas)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => patchProps({ [key]: null })}
                    aria-label={`${copy.editor.clearValue} ${key}`}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}

          <form
            onSubmit={handleAddCustomProperty}
            className="flex flex-wrap items-center gap-1.5 pt-1 sm:col-span-2"
          >
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder={copy.editor.propKeyPlaceholder}
              aria-label={copy.editor.propKeyPlaceholder}
              className="w-32 rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            <input
              type="text"
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              placeholder={copy.editor.propValuePlaceholder}
              aria-label={copy.editor.propValuePlaceholder}
              className="min-w-[120px] flex-1 rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-hover)]"
              style={{ borderColor: "var(--border-strong)" }}
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>{copy.editor.addProperty}</span>
            </button>
          </form>
        </div>
      </Collapse>
    </section>
  );
}
