import { Maximize2, X } from "lucide-react";
import type { ReactNode } from "react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

interface SidePeekDrawerProps {
  renderContent?: (relPath: string) => ReactNode;
}

export function SidePeekDrawer({ renderContent }: SidePeekDrawerProps) {
  const { sidePeekRelPath, closeSidePeek, openNoteTab, language } =
    useWorkspaceStore();
  const session = useEditorStore((s) =>
    sidePeekRelPath ? s.documentsByPath[sidePeekRelPath] : undefined
  );
  const scheduleSaveNote = useEditorStore((s) => s.scheduleSaveNote);

  if (!sidePeekRelPath) {
    return null;
  }

  const copy = language === "id" ? id : en;
  const doc = session?.document;
  const displayTitle =
    doc?.title || sidePeekRelPath.split("/").pop()?.replace(/\.md$/i, "") || copy.sidePeek.title;

  const handleOpenFull = async () => {
    const target = sidePeekRelPath;
    closeSidePeek();
    await openNoteTab(target, displayTitle);
  };

  return (
    <aside
      role="complementary"
      aria-label={`${copy.sidePeek.title}: ${displayTitle}`}
      data-testid="side-peek-drawer"
      className="flex h-full w-[480px] max-w-[90vw] shrink-0 flex-col border-l"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-elevated)",
        boxShadow: "var(--shadow-drawer)",
      }}
    >
      <div
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
            title={sidePeekRelPath}
          >
            {sidePeekRelPath}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {session?.isSaving && (
            <span
              className="text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.status.saving}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleOpenFull()}
            aria-label={copy.sidePeek.openFull}
            title={copy.sidePeek.openFull}
            className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{copy.sidePeek.openFull}</span>
          </button>
          <button
            type="button"
            onClick={closeSidePeek}
            aria-label={copy.sidePeek.close}
            title={copy.sidePeek.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="nyatat-scroll flex-1 p-4">
        {renderContent ? (
          renderContent(sidePeekRelPath)
        ) : !doc ? (
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {copy.sidePeek.loading}
          </p>
        ) : (
          <div className="flex h-full flex-col gap-3">
            <h2
              className="text-lg font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {doc.icon ? `${doc.icon} ` : ""}
              {displayTitle}
            </h2>

            {Object.keys(doc.frontmatter).length > 0 && (
              <div
                className="flex flex-wrap gap-1.5 rounded-md border p-2.5 text-xs"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-sidebar)",
                }}
              >
                {Object.entries(doc.frontmatter).map(([key, value]) => (
                  <span
                    key={key}
                    className="tabular-nums inline-flex items-center gap-1 rounded px-1.5 py-0.5"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <strong style={{ color: "var(--text-primary)" }}>{key}:</strong>
                    <span>{Array.isArray(value) ? value.join(", ") : String(value)}</span>
                  </span>
                ))}
              </div>
            )}

            <textarea
              aria-label={displayTitle}
              value={session.pendingBodyMarkdown ?? doc.bodyMarkdown}
              onChange={(e) =>
                scheduleSaveNote(doc.relPath, { bodyMarkdown: e.target.value })
              }
              className="nyatat-scroll min-h-[320px] flex-1 resize-none rounded-md border p-3 font-mono text-sm leading-relaxed"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        )}
      </div>
    </aside>
  );
}
