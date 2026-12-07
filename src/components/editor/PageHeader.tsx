import { useEffect, useRef, useState } from "react";
import { Smile, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError, renameNote } from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const PRESET_EMOJIS = [
  "📝",
  "✅",
  "📅",
  "💡",
  "📌",
  "🚀",
  "📚",
  "🔧",
  "🌿",
  "🎯",
  "⚡",
  "🗂️",
];

interface PageHeaderProps {
  relPath: string;
  title: string;
  icon: string | null;
}

export function PageHeader({ relPath, title, icon }: PageHeaderProps) {
  const language = useWorkspaceStore((s) => s.language);
  const handleNoteRenamed = useWorkspaceStore((s) => s.handleNoteRenamed);
  const copy = language === "id" ? id : en;

  const [draftTitle, setDraftTitle] = useState(title);
  const [iconMenuOpen, setIconMenuOpen] = useState(false);
  const [customEmoji, setCustomEmoji] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);

  const isRenamingRef = useRef(false);
  const lastCommittedTitleRef = useRef(title);
  const skipNextBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftTitle(title);
    lastCommittedTitleRef.current = title;
    skipNextBlurCommitRef.current = false;
    setRenameError(null);
    setIconMenuOpen(false);
  }, [relPath, title]);

  const commitTitleRename = async () => {
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setDraftTitle(lastCommittedTitleRef.current);
      return;
    }
    if (trimmed === lastCommittedTitleRef.current || isRenamingRef.current) {
      return;
    }

    isRenamingRef.current = true;
    setRenameError(null);
    try {
      const editorStore = useEditorStore.getState();
      await editorStore.flushPendingSave(relPath);

      const slashIdx = relPath.lastIndexOf("/");
      const folderPrefix = slashIdx >= 0 ? relPath.slice(0, slashIdx + 1) : "";
      const safeLeaf = trimmed.replace(/\//g, "-");
      const targetRelPath = `${folderPrefix}${safeLeaf}.md`;

      const result = await renameNote(relPath, targetRelPath);
      lastCommittedTitleRef.current = trimmed;
      editorStore.renameDocumentPath(relPath, result.newRelPath);
      handleNoteRenamed(relPath, result.newRelPath, trimmed);
      await editorStore.openNote(result.newRelPath).catch(() => undefined);
    } catch (err) {
      setRenameError(formatAppError(err));
      setDraftTitle(lastCommittedTitleRef.current);
    } finally {
      isRenamingRef.current = false;
    }
  };

  const handleSelectIcon = async (nextIcon: string | null) => {
    setIconMenuOpen(false);
    setCustomEmoji("");
    await useEditorStore
      .getState()
      .updateProperties(relPath, { icon: nextIcon })
      .catch((err) => setRenameError(formatAppError(err)));
  };

  return (
    <header className="relative flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setIconMenuOpen((prev) => !prev)}
            aria-label={copy.editor.chooseIcon}
            title={copy.editor.chooseIcon}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border text-xl transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: icon ? "var(--border-subtle)" : "transparent",
              color: "var(--text-secondary)",
            }}
          >
            {icon ? (
              <span>{icon}</span>
            ) : (
              <Smile className="h-5 w-5" aria-hidden="true" />
            )}
          </button>

          {iconMenuOpen && (
            <div
              role="dialog"
              aria-label={copy.editor.chooseIcon}
              className="absolute top-11 left-0 z-30 w-60 rounded-lg border p-2.5 shadow-lg"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-primary)",
              }}
            >
              <div className="mb-2 grid grid-cols-6 gap-1">
                {PRESET_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => void handleSelectIcon(emoji)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded text-base hover:bg-[var(--bg-hover)]"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const val = customEmoji.trim();
                  if (val) {
                    void handleSelectIcon(val);
                  }
                }}
                className="flex gap-1"
              >
                <input
                  type="text"
                  value={customEmoji}
                  onChange={(e) => setCustomEmoji(e.target.value)}
                  placeholder={copy.editor.customEmojiPlaceholder}
                  aria-label={copy.editor.customEmojiPlaceholder}
                  className="min-w-0 flex-1 rounded border px-2 py-1 text-xs"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  className="rounded px-2 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  {copy.editor.applyIcon}
                </button>
              </form>

              {icon && (
                <button
                  type="button"
                  onClick={() => void handleSelectIcon(null)}
                  className="mt-2 flex w-full items-center justify-center gap-1 rounded border px-2 py-1 text-xs hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  <span>{copy.editor.removeIcon}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <input
          ref={inputRef}
          type="text"
          value={draftTitle}
          onFocus={() => {
            skipNextBlurCommitRef.current = false;
          }}
          onChange={(e) => {
            skipNextBlurCommitRef.current = false;
            setDraftTitle(e.target.value);
          }}
          onBlur={() => {
            if (skipNextBlurCommitRef.current) {
              skipNextBlurCommitRef.current = false;
              return;
            }
            void commitTitleRename();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              skipNextBlurCommitRef.current = false;
              void commitTitleRename();
              inputRef.current?.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              skipNextBlurCommitRef.current = true;
              setDraftTitle(lastCommittedTitleRef.current);
              inputRef.current?.blur();
            }
          }}
          placeholder={copy.editor.titlePlaceholder}
          aria-label={copy.editor.titlePlaceholder}
          className="min-w-0 flex-1 bg-transparent text-2xl font-bold tracking-tight outline-none"
          style={{ color: "var(--text-primary)" }}
        />
      </div>

      {renameError && (
        <p
          role="alert"
          className="text-xs"
          style={{ color: "var(--danger)" }}
        >
          {renameError}
        </p>
      )}
    </header>
  );
}
