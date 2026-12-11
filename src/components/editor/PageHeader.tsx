import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Search, Smile, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError, renameNote } from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const PRESET_ICON_ITEMS: Array<{ emoji: string; keywords: string }> = [
  { emoji: "📝", keywords: "note memo write catatan tulis" },
  { emoji: "✅", keywords: "done check task centang tugas" },
  { emoji: "📅", keywords: "calendar date schedule kalender jadwal" },
  { emoji: "💡", keywords: "idea light bulb ide lampu" },
  { emoji: "📌", keywords: "pin semat" },
  { emoji: "🚀", keywords: "rocket launch project roket proyek" },
  { emoji: "📚", keywords: "books study docs buku belajar" },
  { emoji: "🔧", keywords: "tool fix config alat" },
  { emoji: "🌿", keywords: "leaf growth health alam tumbuh" },
  { emoji: "🎯", keywords: "target goal tujuan" },
  { emoji: "⚡", keywords: "zap fast energy kilat cepat" },
  { emoji: "🗂️", keywords: "folder index archive berkas" },
  { emoji: "🧠", keywords: "brain think ai otak" },
  { emoji: "💰", keywords: "money finance budget uang keuangan" },
  { emoji: "🏠", keywords: "home house kos rumah" },
  { emoji: "🎨", keywords: "art design color desain warna" },
  { emoji: "💻", keywords: "code dev laptop kode" },
  { emoji: "🔒", keywords: "lock private security kunci privat" },
  { emoji: "🔔", keywords: "bell reminder alert pengingat" },
  { emoji: "⭐", keywords: "star favorite bintang favorit" },
  { emoji: "🔥", keywords: "fire urgent hot api penting" },
  { emoji: "📊", keywords: "chart analytics stats grafik" },
  { emoji: "🗓️", keywords: "planner agenda rencana" },
  { emoji: "✨", keywords: "sparkle magic ai kilau" },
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
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number } | null>(
    null
  );

  const isRenamingRef = useRef(false);
  const lastCommittedTitleRef = useRef(title);
  const skipNextBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const iconTriggerRef = useRef<HTMLButtonElement | null>(null);
  const iconMenuRef = useRef<HTMLDivElement | null>(null);

  const filteredIcons = useMemo(() => {
    const q = customEmoji.trim().toLowerCase();
    if (!q) return PRESET_ICON_ITEMS;
    return PRESET_ICON_ITEMS.filter(
      (item) =>
        item.keywords.includes(q) || item.emoji.includes(q)
    );
  }, [customEmoji]);

  const updateMenuPosition = useCallback(() => {
    const el = iconTriggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const popW = 264;
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
    const top = Math.min(window.innerHeight - 240, rect.bottom + 6);
    setMenuCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!iconMenuOpen) {
      setMenuCoords(null);
      return;
    }
    updateMenuPosition();
  }, [iconMenuOpen, updateMenuPosition]);

  useEffect(() => {
    if (!iconMenuOpen) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (iconTriggerRef.current && iconTriggerRef.current.contains(target)) ||
        (iconMenuRef.current && iconMenuRef.current.contains(target))
      ) {
        return;
      }
      setIconMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIconMenuOpen(false);
        iconTriggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [iconMenuOpen, updateMenuPosition]);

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
            ref={iconTriggerRef}
            type="button"
            onClick={() => setIconMenuOpen((prev) => !prev)}
            aria-label={copy.editor.chooseIcon}
            aria-expanded={iconMenuOpen}
            title={copy.editor.chooseIcon}
            className="nyatat-icon-btn inline-flex h-9 w-9 items-center justify-center rounded-lg border text-xl hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: iconMenuOpen
                ? "var(--accent)"
                : icon
                  ? "var(--border-subtle)"
                  : "transparent",
              color: "var(--text-secondary)",
            }}
          >
            {icon ? (
              <span>{icon}</span>
            ) : (
              <Smile className="h-5 w-5" aria-hidden="true" />
            )}
          </button>

          {iconMenuOpen &&
            menuCoords &&
            typeof document !== "undefined" &&
            createPortal(
              <div
                ref={iconMenuRef}
                role="dialog"
                aria-label={copy.editor.chooseIcon}
                className="nyatat-popover-in fixed z-[75] w-[264px] rounded-xl border p-2.5 shadow-xl"
                style={{
                  top: `${menuCoords.top}px`,
                  left: `${menuCoords.left}px`,
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-primary)",
                }}
              >
                <div className="mb-2 grid grid-cols-6 gap-1">
                  {filteredIcons.map(({ emoji }) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void handleSelectIcon(emoji)}
                      className="nyatat-icon-btn inline-flex h-8 w-8 items-center justify-center rounded-md text-base hover:bg-[var(--bg-hover)]"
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
                  <div
                    className="flex min-w-0 flex-1 items-center gap-1 rounded-md border px-2 py-1"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    <Search
                      className="h-3 w-3 shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={customEmoji}
                      onChange={(e) => setCustomEmoji(e.target.value)}
                      placeholder={copy.editor.searchEmojiPlaceholder}
                      aria-label={copy.editor.searchEmojiPlaceholder}
                      className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                      style={{ color: "var(--text-primary)" }}
                    />
                  </div>
                  <button
                    type="submit"
                    className="nyatat-btn rounded-md px-2 py-1 text-xs font-medium"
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
                    className="nyatat-btn mt-2 flex w-full items-center justify-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-[var(--bg-hover)]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.editor.removeIcon}</span>
                  </button>
                )}
              </div>,
              document.body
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
