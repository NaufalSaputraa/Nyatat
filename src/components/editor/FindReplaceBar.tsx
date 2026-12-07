import { useEffect, useRef } from "react";
import { ArrowDown, ArrowUp, CaseSensitive, Replace, X } from "lucide-react";
import type { Translations } from "../../i18n/en";

interface FindReplaceBarProps {
  isOpen: boolean;
  showReplace: boolean;
  query: string;
  replaceText: string;
  caseSensitive: boolean;
  matchCount: number;
  activeMatchIndex: number;
  copy: Translations;
  focusTrigger: number;
  onQueryChange: (value: string) => void;
  onReplaceTextChange: (value: string) => void;
  onToggleCaseSensitive: () => void;
  onToggleReplaceRow: () => void;
  onFindPrev: () => void;
  onFindNext: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export function FindReplaceBar({
  isOpen,
  showReplace,
  query,
  replaceText,
  caseSensitive,
  matchCount,
  activeMatchIndex,
  copy,
  focusTrigger,
  onQueryChange,
  onReplaceTextChange,
  onToggleCaseSensitive,
  onToggleReplaceRow,
  onFindPrev,
  onFindNext,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: FindReplaceBarProps) {
  const findInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [isOpen, focusTrigger]);

  if (!isOpen) {
    return null;
  }

  const counterText =
    matchCount > 0
      ? `${Math.min(activeMatchIndex + 1, matchCount)}/${matchCount}`
      : copy.editor.noMatches;

  return (
    <div
      role="region"
      aria-label={copy.editor.findButton}
      data-testid="find-replace-bar"
      className="flex flex-col gap-1.5 rounded-lg border p-2 shadow-md"
      style={{
        borderColor: "var(--border-strong)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleReplaceRow}
          aria-expanded={showReplace}
          aria-label={copy.editor.replaceOne}
          title={copy.editor.replaceOne}
          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor: showReplace ? "var(--bg-active)" : "transparent",
            color: showReplace ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <Replace className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <input
          ref={findInputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "Enter" && e.shiftKey) {
              e.preventDefault();
              onFindPrev();
            } else if (e.key === "Enter") {
              e.preventDefault();
              onFindNext();
            }
          }}
          placeholder={copy.editor.findPlaceholder}
          aria-label={copy.editor.findPlaceholder}
          className="min-w-[160px] flex-1 rounded border px-2.5 py-1 text-xs"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />

        <span
          className="tabular-nums min-w-[36px] text-center text-[11px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {counterText}
        </span>

        <button
          type="button"
          onClick={onToggleCaseSensitive}
          aria-pressed={caseSensitive}
          aria-label={copy.editor.matchCase}
          title={copy.editor.matchCase}
          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor: caseSensitive ? "var(--bg-active)" : "transparent",
            color: caseSensitive ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <CaseSensitive className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onFindPrev}
          disabled={matchCount === 0}
          aria-label={copy.editor.findPrev}
          title={copy.editor.findPrev}
          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onFindNext}
          disabled={matchCount === 0}
          aria-label={copy.editor.findNext}
          title={copy.editor.findNext}
          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onClose}
          aria-label={copy.editor.closeFind}
          title={copy.editor.closeFind}
          className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {showReplace && (
        <div className="flex flex-wrap items-center gap-1.5 pl-8">
          <input
            type="text"
            value={replaceText}
            onChange={(e) => onReplaceTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "Enter") {
                e.preventDefault();
                onReplaceOne();
              }
            }}
            placeholder={copy.editor.replacePlaceholder}
            aria-label={copy.editor.replacePlaceholder}
            className="min-w-[160px] flex-1 rounded border px-2.5 py-1 text-xs"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          />

          <button
            type="button"
            onClick={onReplaceOne}
            disabled={matchCount === 0}
            className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: "var(--border-strong)" }}
          >
            {copy.editor.replaceOne}
          </button>

          <button
            type="button"
            onClick={onReplaceAll}
            disabled={matchCount === 0}
            className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: "var(--border-strong)" }}
          >
            {copy.editor.replaceAll}
          </button>
        </div>
      )}
    </div>
  );
}
