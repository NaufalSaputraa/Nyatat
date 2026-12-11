import { useEffect, useState } from "react";
import { ChevronRight, Link2 } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError, getBacklinks, isTauriRuntime } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { BacklinkItem } from "../../types/ipc";
import { Collapse } from "../ui/Collapse";

interface BacklinksPanelProps {
  pageId: string;
  relPath?: string;
  refreshToken?: string | number;
  onOpenNote?: (relPath: string) => void;
}

export function BacklinksPanel({
  pageId,
  relPath,
  refreshToken,
  onOpenNote,
}: BacklinksPanelProps) {
  const language = useWorkspaceStore((s) => s.language);
  const openNoteTab = useWorkspaceStore((s) => s.openNoteTab);
  const copy = language === "id" ? id : en;

  const [expanded, setExpanded] = useState(true);
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pageId) {
      setBacklinks([]);
      setLoading(false);
      setError(null);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void Promise.resolve(getBacklinks(pageId))
      .then((items) => {
        if (!cancelled) {
          setBacklinks(Array.isArray(items) ? items : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setBacklinks([]);
          if (isTauriRuntime()) {
            setError(formatAppError(err));
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pageId, relPath, refreshToken]);

  const handleOpenSource = (item: BacklinkItem) => {
    if (onOpenNote) {
      onOpenNote(item.sourceRelPath);
      return;
    }
    void openNoteTab(item.sourceRelPath, item.sourceTitle).catch(() => undefined);
  };

  return (
    <section
      data-testid="backlinks-panel"
      aria-label={copy.editor.backlinksTitle}
      className="rounded-lg border"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-label={
          expanded ? copy.editor.collapseBacklinks : copy.editor.expandBacklinks
        }
        className="nyatat-btn flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium hover:bg-[var(--bg-hover)]"
        style={{ color: "var(--text-secondary)" }}
      >
        <span className="flex items-center gap-1.5">
          <ChevronRight
            className={`nyatat-chevron h-3.5 w-3.5 shrink-0 ${expanded ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span style={{ color: "var(--text-primary)" }}>
            {copy.editor.backlinksTitle}
          </span>
        </span>

        <span
          className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: "var(--bg-hover)",
            color: "var(--text-secondary)",
          }}
        >
          {backlinks.length}
        </span>
      </button>

      <Collapse open={expanded}>
        <div
          className="border-t px-3 py-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {error ? (
            <p role="alert" className="text-xs" style={{ color: "var(--danger)" }}>
              {error}
            </p>
          ) : loading && backlinks.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {copy.sidePeek.loading}
            </p>
          ) : backlinks.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {copy.editor.backlinksEmpty}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {backlinks.map((item, idx) => (
                <li key={`${item.sourcePageId}:${item.sourceRelPath}:${idx}`}>
                  <button
                    type="button"
                    onClick={() => handleOpenSource(item)}
                    className="w-full rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="truncate text-xs font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {item.sourceTitle}
                      </span>
                      <span
                        className="truncate text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.sourceRelPath}
                      </span>
                    </div>
                    {item.contextLine && (
                      <p
                        className="mt-0.5 line-clamp-2 text-xs"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.contextLine}
                      </p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Collapse>
    </section>
  );
}
