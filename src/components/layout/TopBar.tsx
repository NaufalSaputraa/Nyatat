import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bot,
  CalendarDays,
  CheckSquare,
  Columns2,
  FileArchive,
  FileText,
  Folder,
  Monitor,
  Moon,
  PanelLeft,
  Printer,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore, type TabKind } from "../../stores/workspaceStore";
import type { FileTreeNode } from "../../types/ipc";

interface TopBarProps {
  onOpenSmartInput?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenAiSettings?: () => void;
  onOpenNotionImport?: () => void;
  onOpenDiagnostics?: () => void;
  onExportPdf?: () => void;
  askAiOpen?: boolean;
  onToggleAskAi?: () => void;
}

function findFirstTreeNotePath(
  nodes: FileTreeNode[],
  excludeRelPath?: string
): string | null {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        const found = findFirstTreeNotePath(node.children, excludeRelPath);
        if (found) return found;
      }
    } else if (node.relPath !== excludeRelPath) {
      return node.relPath;
    }
  }
  return null;
}

function TabIcon({ kind }: { kind: TabKind }) {
  switch (kind) {
    case "today":
      return <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "all-tasks":
      return <CheckSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "folder":
      return <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    default:
      return <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function TopBar({
  onOpenSmartInput,
  onOpenCommandPalette,
  onOpenAiSettings,
  onOpenNotionImport,
  onOpenDiagnostics,
  onExportPdf,
  askAiOpen = false,
  onToggleAskAi,
}: TopBarProps) {
  const {
    workspaceInfo,
    tree,
    language,
    theme,
    tabs,
    activeTabId,
    history,
    historyIndex,
    sidebarCollapsed,
    splitPanePath,
    toggleSidebar,
    goBack,
    goForward,
    activateTab,
    closeTab,
    openInSplitPane,
    closeSplitPane,
    cycleTheme,
    setLanguage,
  } = useWorkspaceStore();

  const documentsByPath = useEditorStore((s) => s.documentsByPath);
  const editorActiveRelPath = useEditorStore((s) => s.activeRelPath);
  const copy = language === "id" ? id : en;

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex >= 0 && historyIndex < history.length - 1;
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const currentRelPath = activeTab?.relPath ?? editorActiveRelPath ?? undefined;
  const splitTargetPath =
    tabs.find(
      (t) =>
        t.id !== activeTabId &&
        (t.kind === "note" || t.kind === "today") &&
        Boolean(t.relPath)
    )?.relPath ??
    findFirstTreeNotePath(tree, currentRelPath) ??
    currentRelPath ??
    null;

  const themeLabel =
    theme === "dark"
      ? copy.topBar.themeDark
      : theme === "system"
        ? copy.topBar.themeSystem
        : copy.topBar.themeLight;

  const ThemeIcon = theme === "dark" ? Moon : theme === "system" ? Monitor : Sun;

  return (
    <header
      className="nyatat-no-print flex h-11 shrink-0 items-center gap-1 border-b px-2 select-none"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      <div className="flex items-center gap-0.5 pr-1">
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={copy.topBar.toggleSidebar}
          aria-pressed={!sidebarCollapsed}
          title={copy.topBar.toggleSidebar}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => void goBack()}
          disabled={!canGoBack}
          aria-label={copy.topBar.back}
          title={copy.topBar.back}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => void goForward()}
          disabled={!canGoForward}
          aria-label={copy.topBar.forward}
          title={copy.topBar.forward}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <nav
        aria-label="Open tabs"
        className="nyatat-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
      >
        {tabs.length === 0 ? (
          <span
            className="px-2 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.topBar.noTabs}
          </span>
        ) : (
          tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const session = tab.relPath ? documentsByPath[tab.relPath] : undefined;
            const isTabDirty = Boolean(session?.isDirty);

            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className="group flex h-7 max-w-[200px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors"
                style={{
                  borderColor: isActive ? "var(--border-strong)" : "transparent",
                  backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                  color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void closeTab(tab.id);
                  }
                }}
              >
                <button
                  type="button"
                  onClick={() => void activateTab(tab.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <TabIcon kind={tab.kind} />
                  <span className="truncate font-medium">{tab.title}</span>
                  {isTabDirty && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                      title={copy.topBar.unsavedChanges}
                      aria-label={copy.topBar.unsavedChanges}
                    />
                  )}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(tab.id);
                  }}
                  aria-label={`${copy.topBar.closeTab} ${tab.title}`}
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </nav>

      <div className="flex shrink-0 items-center gap-1 pl-1">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label={copy.topBar.searchLabel}
            title={copy.topBar.searchLabel}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <kbd
              className="tabular-nums hidden rounded px-1 py-0.5 text-[10px] sm:inline-block"
              style={{
                backgroundColor: "var(--bg-sidebar)",
                color: "var(--text-secondary)",
              }}
            >
              Ctrl+K
            </kbd>
          </button>
        )}

        {onOpenSmartInput && (
          <button
            type="button"
            onClick={onOpenSmartInput}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Sparkles
              className="h-3.5 w-3.5"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <span>{copy.topBar.quickCapture}</span>
            <kbd
              className="tabular-nums hidden rounded px-1 py-0.5 text-[10px] sm:inline-block"
              style={{
                backgroundColor: "var(--bg-sidebar)",
                color: "var(--text-secondary)",
              }}
            >
              Ctrl+Shift+Space
            </kbd>
          </button>
        )}

        <button
          type="button"
          onClick={() => setLanguage(language === "id" ? "en" : "id")}
          aria-label={copy.topBar.languageLabel}
          title={copy.topBar.languageLabel}
          className="tabular-nums inline-flex h-7 items-center justify-center rounded px-2 text-xs font-semibold tracking-wide hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          {language.toUpperCase()}
        </button>

        <button
          type="button"
          onClick={() => void cycleTheme()}
          aria-label={themeLabel}
          title={themeLabel}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ThemeIcon className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (splitPanePath) {
              closeSplitPane();
            } else if (splitTargetPath) {
              void openInSplitPane(splitTargetPath);
            }
          }}
          disabled={!splitPanePath && (!workspaceInfo || !splitTargetPath)}
          aria-label={
            splitPanePath ? copy.topBar.closeSplitView : copy.topBar.splitView
          }
          aria-pressed={Boolean(splitPanePath)}
          title={
            splitPanePath ? copy.topBar.closeSplitView : copy.topBar.splitView
          }
          data-testid="topbar-split-view-button"
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={
            splitPanePath
              ? {
                  backgroundColor: "var(--bg-active)",
                  color: "var(--accent)",
                }
              : undefined
          }
        >
          <Columns2 className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => (onExportPdf ? onExportPdf() : window.print())}
          aria-label={copy.topBar.exportPdf}
          title={copy.topBar.exportPdf}
          data-testid="topbar-export-pdf-button"
          className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          <Printer className="h-4 w-4" aria-hidden="true" />
        </button>

        {onToggleAskAi && (
          <button
            type="button"
            onClick={onToggleAskAi}
            aria-label={copy.topBar.askAi}
            aria-pressed={askAiOpen}
            title={copy.topBar.askAi}
            data-testid="topbar-ask-ai-button"
            className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={
              askAiOpen
                ? {
                    borderColor: "var(--accent)",
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }
                : {
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }
            }
          >
            <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{copy.topBar.askAi}</span>
          </button>
        )}

        {onOpenNotionImport && (
          <button
            type="button"
            onClick={onOpenNotionImport}
            aria-label={copy.topBar.importNotion}
            title={copy.topBar.importNotion}
            data-testid="topbar-notion-import-button"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <FileArchive className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        {onOpenDiagnostics && (
          <button
            type="button"
            onClick={onOpenDiagnostics}
            aria-label={copy.topBar.diagnostics}
            title={copy.topBar.diagnostics}
            data-testid="topbar-diagnostics-button"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <Activity className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        {onOpenAiSettings && (
          <button
            type="button"
            onClick={onOpenAiSettings}
            aria-label={copy.topBar.aiSettings}
            title={copy.topBar.aiSettings}
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
}
