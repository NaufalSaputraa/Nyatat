import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bot,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileArchive,
  FileText,
  Folder,
  Monitor,
  Moon,
  Network,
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
import { Tooltip } from "../ui/Tooltip";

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
    case "graph":
      return <Network className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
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
    sidePeekRelPath,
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

  const tabStripRef = useRef<HTMLElement>(null);
  const tabItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const allTabsMenuRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [allTabsOpen, setAllTabsOpen] = useState(false);

  const showUtilityInTopBar = !workspaceInfo || sidebarCollapsed;
  const compactMode = askAiOpen || Boolean(splitPanePath) || Boolean(sidePeekRelPath);

  const updateTabScrollState = useCallback(() => {
    const el = tabStripRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateTabScrollState();
    const el = tabStripRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => updateTabScrollState());
    ro.observe(el);
    return () => ro.disconnect();
  }, [tabs.length, sidebarCollapsed, askAiOpen, splitPanePath, updateTabScrollState]);

  useEffect(() => {
    if (!activeTabId) return;
    const activeEl = tabItemRefs.current[activeTabId];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
    }
    const timer = window.setTimeout(updateTabScrollState, 160);
    return () => window.clearTimeout(timer);
  }, [activeTabId, tabs.length, updateTabScrollState]);

  useEffect(() => {
    if (!allTabsOpen) return undefined;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setAllTabsOpen(false);
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      if (allTabsMenuRef.current && !allTabsMenuRef.current.contains(e.target as Node)) {
        setAllTabsOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [allTabsOpen]);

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
        <Tooltip
          label={copy.topBar.toggleSidebar}
          description={copy.topBar.toggleSidebarDesc}
          shortcut="Ctrl+\"
          align="start"
        >
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={copy.topBar.toggleSidebar}
            aria-pressed={!sidebarCollapsed}
            className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>

        <Tooltip
          label={copy.topBar.back}
          description={copy.topBar.backDesc}
          shortcut="Alt+←"
          align="start"
        >
          <button
            type="button"
            onClick={() => void goBack()}
            disabled={!canGoBack}
            aria-label={copy.topBar.back}
            className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>

        <Tooltip
          label={copy.topBar.forward}
          description={copy.topBar.forwardDesc}
          shortcut="Alt+→"
          align="start"
        >
          <button
            type="button"
            onClick={() => void goForward()}
            disabled={!canGoForward}
            aria-label={copy.topBar.forward}
            className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>
      </div>

      <div className="mr-1.5 flex min-w-0 flex-1 items-center gap-0.5">
        {canScrollLeft && (
          <button
            type="button"
            onClick={() => {
              tabStripRef.current?.scrollBy({ left: -160, behavior: "smooth" });
            }}
            aria-label={copy.topBar.scrollTabsLeft}
            className="nyatat-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <nav
          ref={tabStripRef}
          aria-label="Open tabs"
          onScroll={updateTabScrollState}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
          className="nyatat-tab-strip flex min-w-0 flex-1 items-center gap-1 py-1"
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
              const tabTitle =
                tab.kind === "all-tasks" ? copy.sidebar.allTasks : tab.title;

              return (
                <div
                  key={tab.id}
                  ref={(el) => {
                    tabItemRefs.current[tab.id] = el;
                  }}
                  role="tab"
                  aria-selected={isActive}
                  className="nyatat-btn group relative flex h-7 max-w-[190px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs hover:bg-[var(--bg-hover)]"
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
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="nyatat-tab-active-bar pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => void activateTab(tab.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <TabIcon kind={tab.kind} />
                    <span className="truncate font-medium">{tabTitle}</span>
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
                    aria-label={`${copy.topBar.closeTab} ${tabTitle}`}
                    className={`nyatat-icon-btn inline-flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)] ${
                      isActive
                        ? "opacity-70 hover:opacity-100"
                        : "opacity-0 group-hover:opacity-75 group-focus-within:opacity-75 hover:opacity-100"
                    }`}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </nav>

        {canScrollRight && (
          <button
            type="button"
            onClick={() => {
              tabStripRef.current?.scrollBy({ left: 160, behavior: "smooth" });
            }}
            aria-label={copy.topBar.scrollTabsRight}
            className="nyatat-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        {(tabs.length > 3 || canScrollLeft || canScrollRight) && (
          <div ref={allTabsMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAllTabsOpen((v) => !v)}
              aria-label={copy.topBar.allTabs}
              aria-expanded={allTabsOpen}
              title={copy.topBar.allTabs}
              className="nyatat-icon-btn tabular-nums inline-flex h-6 items-center gap-0.5 rounded px-1.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{tabs.length}</span>
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            </button>
            {allTabsOpen && (
              <div
                role="menu"
                aria-label={copy.topBar.allTabs}
                className="nyatat-popover-in nyatat-scroll absolute top-8 right-0 z-40 max-h-72 w-60 rounded-xl border p-1.5 shadow-xl"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                {tabs.map((tab) => {
                  const isActive = tab.id === activeTabId;
                  const tabTitle =
                    tab.kind === "all-tasks"
                      ? copy.sidebar.allTasks
                      : tab.kind === "graph"
                        ? copy.sidebar.graph
                        : tab.title;
                  return (
                    <div
                      key={tab.id}
                      className="flex items-center justify-between gap-1 rounded-md px-2 py-1 text-xs hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                        color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void activateTab(tab.id);
                          setAllTabsOpen(false);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium"
                      >
                        <TabIcon kind={tab.kind} />
                        <span className="truncate">{tabTitle}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void closeTab(tab.id)}
                        aria-label={`${copy.topBar.closeTab} ${tabTitle}`}
                        className="nyatat-icon-btn inline-flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 pl-1">
        {onOpenCommandPalette && (
          <Tooltip
            label={copy.topBar.searchLabel}
            description={copy.topBar.searchDesc}
            shortcut="Ctrl+K"
          >
            <button
              type="button"
              onClick={onOpenCommandPalette}
              aria-label={copy.topBar.searchLabel}
              className="nyatat-btn inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium hover:bg-[var(--bg-hover)]"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              {!compactMode && (
                <kbd
                  className="tabular-nums hidden rounded px-1 py-0.5 text-[10px] sm:inline-block"
                  style={{
                    backgroundColor: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Ctrl+K
                </kbd>
              )}
            </button>
          </Tooltip>
        )}

        {onOpenSmartInput && (
          <Tooltip
            label={copy.topBar.quickCapture}
            description={copy.topBar.quickCaptureDesc}
            shortcut="Ctrl+Shift+Space"
          >
            <button
              type="button"
              onClick={onOpenSmartInput}
              aria-label={copy.topBar.quickCapture}
              className="nyatat-btn inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium hover:bg-[var(--bg-hover)]"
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
              {!compactMode && <span>{copy.topBar.quickCapture}</span>}
              {!compactMode && (
                <kbd
                  className="tabular-nums hidden rounded px-1 py-0.5 text-[10px] lg:inline-block"
                  style={{
                    backgroundColor: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Ctrl+Shift+Space
                </kbd>
              )}
            </button>
          </Tooltip>
        )}

        {showUtilityInTopBar && (
          <>
            <Tooltip
              label={copy.topBar.languageLabel}
              description={copy.topBar.languageDesc}
            >
              <button
                type="button"
                onClick={() => setLanguage(language === "id" ? "en" : "id")}
                aria-label={copy.topBar.languageLabel}
                className="nyatat-icon-btn tabular-nums inline-flex h-7 items-center justify-center rounded px-2 text-xs font-semibold tracking-wide hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                {language.toUpperCase()}
              </button>
            </Tooltip>

            <Tooltip label={themeLabel} description={copy.topBar.themeDesc}>
              <button
                type="button"
                onClick={() => void cycleTheme()}
                aria-label={themeLabel}
                className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ThemeIcon className="h-4 w-4" aria-hidden="true" />
              </button>
            </Tooltip>
          </>
        )}

        <Tooltip
          label={splitPanePath ? copy.topBar.closeSplitView : copy.topBar.splitView}
          description={copy.topBar.splitViewDesc}
          align="end"
        >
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
            data-testid="topbar-split-view-button"
            className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
        </Tooltip>

        <Tooltip
          label={copy.topBar.exportPdf}
          description={copy.topBar.exportPdfDesc}
          shortcut="Ctrl+P"
          align="end"
        >
          <button
            type="button"
            onClick={() => (onExportPdf ? onExportPdf() : window.print())}
            aria-label={copy.topBar.exportPdf}
            data-testid="topbar-export-pdf-button"
            className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>

        {onToggleAskAi && (
          <Tooltip
            label={copy.topBar.askAi}
            description={copy.topBar.askAiDesc}
            align="end"
          >
            <button
              type="button"
              onClick={onToggleAskAi}
              aria-label={copy.topBar.askAi}
              aria-pressed={askAiOpen}
              data-testid="topbar-ask-ai-button"
              className="nyatat-btn inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
          </Tooltip>
        )}

        {showUtilityInTopBar && onOpenNotionImport && (
          <Tooltip
            label={copy.topBar.importNotion}
            description={copy.topBar.importNotionDesc}
            align="end"
          >
            <button
              type="button"
              onClick={onOpenNotionImport}
              aria-label={copy.topBar.importNotion}
              data-testid="topbar-notion-import-button"
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <FileArchive className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        )}

        {showUtilityInTopBar && onOpenDiagnostics && (
          <Tooltip
            label={copy.topBar.diagnostics}
            description={copy.topBar.diagnosticsDesc}
            align="end"
          >
            <button
              type="button"
              onClick={onOpenDiagnostics}
              aria-label={copy.topBar.diagnostics}
              data-testid="topbar-diagnostics-button"
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <Activity className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        )}

        {showUtilityInTopBar && onOpenAiSettings && (
          <Tooltip
            label={copy.topBar.aiSettings}
            description={copy.topBar.aiSettingsDesc}
            align="end"
          >
            <button
              type="button"
              onClick={onOpenAiSettings}
              aria-label={copy.topBar.aiSettings}
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
