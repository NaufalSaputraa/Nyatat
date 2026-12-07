import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Check, Sparkles, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { aiStreamInline, formatAppError } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface InlineAIMenuProps {
  isOpen: boolean;
  selectionText: string;
  noteRelPath: string;
  position?: { top: number; left: number };
  onApply: (proposedText: string) => Promise<void> | void;
  onClose: () => void;
}

export function InlineAIMenu({
  isOpen,
  selectionText,
  noteRelPath,
  position,
  onApply,
  onClose,
}: InlineAIMenuProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const promptInputRef = useRef<HTMLInputElement>(null);
  const streamSeqRef = useRef(0);

  const [prompt, setPrompt] = useState("");
  const [proposedText, setProposedText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDiscard = useCallback(() => {
    streamSeqRef.current += 1;
    setIsStreaming(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) {
      streamSeqRef.current += 1;
      return;
    }
    setPrompt("");
    setProposedText("");
    setIsStreaming(false);
    setIsApplying(false);
    setError(null);

    const frame = requestAnimationFrame(() => {
      promptInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, noteRelPath]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleDiscard();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, handleDiscard]);

  if (!isOpen) {
    return null;
  }

  const runGeneration = async (instruction: string) => {
    const trimmed = instruction.trim();
    if (!trimmed || isStreaming || isApplying) {
      return;
    }

    const seq = ++streamSeqRef.current;
    let accumulated = "";
    setError(null);
    setProposedText("");
    setIsStreaming(true);

    try {
      await aiStreamInline({
        prompt: trimmed,
        selection: selectionText,
        noteRelPath,
        onEvent: (ev) => {
          if (streamSeqRef.current !== seq) return;
          if (ev.event === "delta") {
            accumulated += ev.data.text;
            setProposedText(accumulated);
          } else if (ev.event === "done") {
            const finalText = ev.data.fullText || accumulated;
            accumulated = finalText;
            setProposedText(finalText);
            setIsStreaming(false);
          } else if (ev.event === "error") {
            setError(formatAppError(ev.data.error));
            setIsStreaming(false);
          }
        },
      });
      if (streamSeqRef.current === seq) {
        setIsStreaming(false);
      }
    } catch (err) {
      if (streamSeqRef.current !== seq) return;
      setError(formatAppError(err));
      setIsStreaming(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runGeneration(prompt);
  };

  const handlePresetClick = (presetInstruction: string) => {
    setPrompt(presetInstruction);
    void runGeneration(presetInstruction);
  };

  const handleApplyClick = async () => {
    if (isStreaming || isApplying || !proposedText.trim()) {
      return;
    }
    setIsApplying(true);
    setError(null);
    try {
      await onApply(proposedText);
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setIsApplying(false);
    }
  };

  const presets = [
    { id: "summarize", label: copy.inlineAi.presets.summarize },
    { id: "fixGrammar", label: copy.inlineAi.presets.fixGrammar },
    { id: "expand", label: copy.inlineAi.presets.expand },
    { id: "actionItems", label: copy.inlineAi.presets.actionItems },
  ];

  const showPreview = isStreaming || proposedText.length > 0;
  const clampedTop = position ? Math.min(Math.max(16, position.top), 520) : 120;
  const clampedLeft = position ? Math.min(Math.max(16, position.left), 460) : 80;

  return (
    <div
      role="dialog"
      aria-labelledby={headingId}
      data-testid="inline-ai-menu"
      className="fixed z-40 w-[440px] max-w-[92vw] rounded-xl border p-3 shadow-xl"
      style={{
        top: `${clampedTop}px`,
        left: `${clampedLeft}px`,
        borderColor: "var(--border-strong)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <h3 id={headingId} className="text-xs font-semibold">
            {copy.inlineAi.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={handleDiscard}
          aria-label={copy.inlineAi.close}
          className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <input
          ref={promptInputRef}
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={isStreaming || isApplying}
          aria-label={copy.inlineAi.promptLabel}
          placeholder={copy.inlineAi.promptPlaceholder}
          className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />
        <button
          type="submit"
          disabled={!prompt.trim() || isStreaming || isApplying}
          className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            backgroundColor: "var(--accent)",
            color: "var(--accent-fg)",
          }}
        >
          {isStreaming ? copy.inlineAi.generating : copy.inlineAi.generate}
        </button>
      </form>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={isStreaming || isApplying}
            onClick={() => handlePresetClick(preset.label)}
            className="rounded-md border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-card)",
              color: "var(--text-primary)",
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs"
          style={{
            borderColor: "var(--danger)",
            backgroundColor: "var(--bg-card)",
            color: "var(--danger)",
          }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
        </div>
      )}

      {showPreview && (
        <div
          data-testid="inline-ai-diff-preview"
          className="nyatat-scroll mt-3 max-h-60 space-y-2 rounded-lg border p-2.5 text-xs"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-sidebar)",
          }}
        >
          <div
            className="text-[10px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.inlineAi.diffPreviewTitle}
          </div>

          {selectionText.trim().length > 0 && (
            <div
              className="rounded-md border px-2.5 py-1.5"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "rgba(185, 28, 28, 0.08)",
              }}
            >
              <div
                className="mb-0.5 text-[10px] font-semibold uppercase"
                style={{ color: "var(--danger)" }}
              >
                {copy.inlineAi.beforeLabel}
              </div>
              <div
                className="whitespace-pre-wrap break-words"
                style={{ color: "var(--text-secondary)" }}
              >
                {selectionText}
              </div>
            </div>
          )}

          <div
            className="rounded-md border px-2.5 py-1.5"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "rgba(21, 128, 61, 0.08)",
            }}
          >
            <div
              className="mb-0.5 text-[10px] font-semibold uppercase"
              style={{ color: "var(--success)" }}
            >
              {copy.inlineAi.proposedLabel}
            </div>
            <div
              className="whitespace-pre-wrap break-words"
              style={{ color: "var(--text-primary)" }}
            >
              {proposedText || copy.inlineAi.generating}
            </div>
          </div>
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={handleDiscard}
          disabled={isApplying}
          className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--text-secondary)",
          }}
        >
          {copy.inlineAi.discard}
        </button>
        <button
          type="button"
          disabled={isStreaming || isApplying || !proposedText.trim()}
          onClick={() => void handleApplyClick()}
          className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            backgroundColor: "var(--accent)",
            color: "var(--accent-fg)",
          }}
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{isApplying ? copy.inlineAi.applying : copy.inlineAi.apply}</span>
        </button>
      </div>
    </div>
  );
}
