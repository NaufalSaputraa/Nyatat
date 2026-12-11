import { useEffect, useId, useRef, useState } from "react";
import { FileText, Search, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { renderSnippetTokens } from "../../lib/sanitize";
import { formatAppError, searchNotes } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { SearchHit } from "../../types/ipc";

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CommandPaletteModal({
  isOpen,
  onClose,
}: CommandPaletteModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const openNoteTab = useWorkspaceStore((s) => s.openNoteTab);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const searchSeqRef = useRef(0);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    searchSeqRef.current += 1;
    setQuery("");
    setHits([]);
    setSelectedIndex(0);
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

  const handleQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    setError(null);
    const seq = ++searchSeqRef.current;

    if (!nextQuery.trim()) {
      setHits([]);
      setSelectedIndex(0);
      return;
    }

    void searchNotes(nextQuery, null, null, 30)
      .then((results) => {
        if (searchSeqRef.current !== seq) return;
        setHits(results);
        setSelectedIndex(0);
      })
      .catch((err) => {
        if (searchSeqRef.current !== seq) return;
        setError(formatAppError(err));
      });
  };

  const handleSelectHit = async (hit: SearchHit) => {
    await openNoteTab(hit.relPath, hit.title).catch(() => undefined);
    onClose();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (hits.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % hits.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + hits.length) % hits.length);
      }
    } else if (e.key === "Enter" && hits[selectedIndex]) {
      e.preventDefault();
      void handleSelectHit(hits[selectedIndex]);
    }
  };

  return (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh]"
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
        className="nyatat-modal-surface w-full max-w-xl overflow-hidden rounded-xl border shadow-2xl"
        style={{
          borderColor: "var(--border-strong)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
        }}
      >
        <h2 id={headingId} className="sr-only">
          {copy.commandPalette.title}
        </h2>

        <div
          className="flex items-center gap-2 border-b px-3.5 py-2.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Search
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--text-secondary)" }}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onKeyDown={handleInputKeyDown}
            aria-label={copy.commandPalette.inputLabel}
            placeholder={copy.commandPalette.placeholder}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.commandPalette.close}
            className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="nyatat-scroll max-h-[360px] overflow-y-auto p-2">
          {error && (
            <p
              role="alert"
              className="rounded-md border px-3 py-2 text-xs"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          {!query.trim() ? (
            <p
              className="px-3 py-6 text-center text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.commandPalette.emptyPrompt}
            </p>
          ) : hits.length === 0 ? (
            <p
              className="px-3 py-6 text-center text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.commandPalette.noResults}
            </p>
          ) : (
            <ul className="space-y-1">
              {hits.map((hit, idx) => {
                const isSelected = idx === selectedIndex;
                return (
                  <li key={`${hit.pageId}:${hit.relPath}`}>
                    <button
                      type="button"
                      onClick={() => void handleSelectHit(hit)}
                      className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      style={{
                        backgroundColor: isSelected
                          ? "var(--bg-active)"
                          : "transparent",
                      }}
                    >
                      <FileText
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{
                          color: isSelected
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                        }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">
                            {hit.title}
                          </span>
                          <span
                            className="truncate text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {hit.relPath}
                          </span>
                        </div>
                        {hit.snippetTokens.length > 0 && (
                          <p
                            className="mt-0.5 line-clamp-2 text-xs"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {renderSnippetTokens(hit.snippetTokens)}
                          </p>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
