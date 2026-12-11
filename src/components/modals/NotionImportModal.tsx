import { useEffect, useId, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, FileArchive, FolderOpen, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError, importNotionZip } from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { ImportSummary } from "../../types/ipc";

export interface NotionImportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function NotionImportModal({ isOpen, onClose }: NotionImportModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const zipInputId = useId();
  const folderInputId = useId();
  const zipInputRef = useRef<HTMLInputElement>(null);

  const [zipPath, setZipPath] = useState("");
  const [targetFolder, setTargetFolder] = useState("Imported/Notion");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSummary(null);
    const frame = requestAnimationFrame(() => {
      zipInputRef.current?.focus();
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

  const handleBrowseZip = async () => {
    if (importing) return;
    setError(null);
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "Notion Export", extensions: ["zip"] }],
      });
      if (typeof selected === "string" && selected.trim()) {
        setZipPath(selected);
        setSummary(null);
      }
    } catch (err) {
      setError(formatAppError(err));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedZip = zipPath.trim();
    if (!trimmedZip || importing) return;

    setImporting(true);
    setError(null);
    setSummary(null);
    try {
      const result = await importNotionZip(
        trimmedZip,
        targetFolder.trim() || "Imported/Notion"
      );
      setSummary(result);
      await Promise.allSettled([
        useWorkspaceStore.getState().refreshTree(),
        useTaskStore.getState().loadAllTasks(),
      ]);
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh]"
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
        data-testid="notion-import-modal"
        className="nyatat-modal-surface w-full max-w-lg rounded-xl border shadow-2xl"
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
            <FileArchive
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <div>
              <h2 id={headingId} className="text-sm font-semibold">
                {copy.notionImport.title}
              </h2>
              <p
                className="text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.notionImport.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={copy.notionImport.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4">
          <div className="space-y-1">
            <label
              htmlFor={zipInputId}
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.notionImport.zipLabel}
            </label>
            <div className="flex gap-2">
              <input
                id={zipInputId}
                ref={zipInputRef}
                type="text"
                required
                disabled={importing}
                value={zipPath}
                onChange={(e) => {
                  setZipPath(e.target.value);
                  setSummary(null);
                }}
                placeholder={copy.notionImport.zipPlaceholder}
                className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleBrowseZip()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.notionImport.browseZip}</span>
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={folderInputId}
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.notionImport.targetFolderLabel}
            </label>
            <input
              id={folderInputId}
              type="text"
              disabled={importing}
              value={targetFolder}
              onChange={(e) => {
                setTargetFolder(e.target.value);
                setSummary(null);
              }}
              placeholder={copy.notionImport.targetFolderPlaceholder}
              className="w-full rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          {summary && (
            <div
              role="status"
              data-testid="notion-import-summary"
              className="space-y-3 rounded-lg border p-3 text-xs"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-sidebar)",
              }}
            >
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{ color: "var(--success)" }}
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{copy.notionImport.summaryTitle}</span>
              </div>

              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div
                  className="rounded-md border px-2.5 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.notionImport.pages}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {summary.importedPages}
                  </dd>
                </div>

                <div
                  className="rounded-md border px-2.5 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.notionImport.databases}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {summary.importedDatabases}
                  </dd>
                </div>

                <div
                  className="rounded-md border px-2.5 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.notionImport.assets}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {summary.importedAssets}
                  </dd>
                </div>

                <div
                  className="rounded-md border px-2.5 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.notionImport.rewrittenLinks}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {summary.rewrittenLinks}
                  </dd>
                </div>
              </dl>

              <div className="space-y-1">
                <p
                  className="text-[11px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.notionImport.warnings}
                </p>
                {summary.warnings.length === 0 ? (
                  <p
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.notionImport.noWarnings}
                  </p>
                ) : (
                  <ul
                    className="nyatat-scroll max-h-28 space-y-1 rounded border p-2 text-[11px]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    {summary.warnings.map((warning, idx) => (
                      <li key={`${idx}-${warning}`} className="break-words">
                        {warning}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-secondary)",
              }}
            >
              {copy.notionImport.close}
            </button>
            <button
              type="submit"
              disabled={!zipPath.trim() || importing}
              className="rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              {importing ? copy.notionImport.importing : copy.notionImport.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
