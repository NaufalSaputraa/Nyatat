import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Tag, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  fromLocalDatetimeInputValue,
  toLocalDatetimeInputValue,
} from "../../lib/dateUtils";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const RESERVED_FRONTMATTER_KEYS = new Set([
  "id",
  "title",
  "icon",
  "status",
  "priority",
  "due_date",
  "reminder_at",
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
  const dueDate = asString(frontmatter.due_date);
  const reminderAt = asString(frontmatter.reminder_at);
  const tags = asTags(frontmatter.tags);

  const customEntries = Object.entries(frontmatter).filter(
    ([key]) => !RESERVED_FRONTMATTER_KEYS.has(key)
  );

  const statusOptions = Array.from(
    new Set(status ? [...folderColumns, status] : folderColumns)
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
    Boolean(status || priority || dueDate || reminderAt || tags.length > 0) ||
    customEntries.length > 0;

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
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            )}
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
              {status}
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
              {priority}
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

      {expanded && (
        <div
          className="grid grid-cols-1 gap-2 border-t px-3 py-2.5 sm:grid-cols-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <label className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propStatus}
            </span>
            <select
              aria-label={copy.editor.propStatus}
              value={status}
              onChange={(e) =>
                patchProps({ status: e.target.value || null })
              }
              className="min-w-[140px] rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">{copy.editor.clearValue}</option>
              {statusOptions.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propPriority}
            </span>
            <select
              aria-label={copy.editor.propPriority}
              value={priority}
              onChange={(e) =>
                patchProps({ priority: e.target.value || null })
              }
              className="min-w-[140px] rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">{copy.editor.priorityNone}</option>
              <option value="high">{copy.editor.priorityHigh}</option>
              <option value="medium">{copy.editor.priorityMedium}</option>
              <option value="low">{copy.editor.priorityLow}</option>
            </select>
          </label>

          <label className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propDueDate}
            </span>
            <input
              type="date"
              aria-label={copy.editor.propDueDate}
              value={dueDate}
              onChange={(e) =>
                patchProps({ due_date: e.target.value || null })
              }
              className="tabular-nums min-w-[140px] rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </label>

          <label className="flex items-center justify-between gap-2">
            <span style={{ color: "var(--text-secondary)" }}>
              {copy.editor.propReminderAt}
            </span>
            <input
              type="datetime-local"
              aria-label={copy.editor.propReminderAt}
              value={toLocalDatetimeInputValue(reminderAt)}
              onChange={(e) => {
                const raw = e.target.value;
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
              className="tabular-nums min-w-[140px] rounded border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </label>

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
      )}
    </section>
  );
}
