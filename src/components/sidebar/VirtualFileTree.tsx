import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Pin,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { FileTreeNode } from "../../types/ipc";

interface FlatTreeRow {
  node: FileTreeNode;
  depth: number;
}

function flattenVisibleTree(
  nodes: FileTreeNode[],
  expandedFolders: Record<string, boolean>,
  depth = 0
): FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];
  for (const node of nodes) {
    rows.push({ node, depth });
    if (node.isDir && expandedFolders[node.relPath] && node.children?.length) {
      rows.push(...flattenVisibleTree(node.children, expandedFolders, depth + 1));
    }
  }
  return rows;
}

export function VirtualFileTree() {
  const {
    tree,
    expandedFolders,
    pinnedPaths,
    tabs,
    activeTabId,
    language,
    toggleFolderExpanded,
    openNoteTab,
    openFolderTab,
    togglePinPath,
  } = useWorkspaceStore();

  const copy = language === "id" ? id : en;
  const parentRef = useRef<HTMLDivElement>(null);

  const flatRows = useMemo(
    () => flattenVisibleTree(tree, expandedFolders),
    [tree, expandedFolders]
  );

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 28,
    overscan: 8,
  });

  const activeTab = tabs.find((t) => t.id === activeTabId);

  if (flatRows.length === 0) {
    return (
      <p
        className="px-2 py-3 text-xs"
        style={{ color: "var(--text-secondary)" }}
      >
        {copy.sidebar.emptyFiles}
      </p>
    );
  }

  return (
    <div
      ref={parentRef}
      data-testid="virtual-file-tree"
      role="tree"
      aria-label={copy.sidebar.files}
      className="nyatat-scroll min-h-0 flex-1 overflow-y-auto px-1"
    >
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const { node, depth } = flatRows[virtualRow.index];
          const isExpanded = Boolean(expandedFolders[node.relPath]);
          const isPinned =
            Boolean(node.isPinned) || pinnedPaths.includes(node.relPath);
          const isActive =
            (node.isDir &&
              activeTab?.kind === "folder" &&
              activeTab.relPath === node.relPath) ||
            (!node.isDir &&
              (activeTab?.kind === "note" || activeTab?.kind === "today") &&
              activeTab.relPath === node.relPath);

          const displayName = node.isDir
            ? node.name
            : node.name.replace(/\.md$/i, "");

          return (
            <div
              key={node.relPath}
              role="treeitem"
              aria-expanded={node.isDir ? isExpanded : undefined}
              aria-selected={isActive}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
                paddingLeft: `${8 + depth * 14}px`,
                backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
              }}
              className="group flex items-center gap-1 rounded-md pr-1 text-[13px] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {node.isDir ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFolderExpanded(node.relPath);
                  }}
                  aria-label={
                    isExpanded
                      ? `${copy.sidebar.collapseFolder} ${node.name}`
                      : `${copy.sidebar.expandFolder} ${node.name}`
                  }
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="w-5 shrink-0" aria-hidden="true" />
              )}

              <button
                type="button"
                onClick={() => {
                  if (node.isDir) {
                    if (!isExpanded) {
                      toggleFolderExpanded(node.relPath);
                    }
                    openFolderTab(node.relPath, node.name);
                  } else {
                    void openNoteTab(node.relPath, displayName);
                  }
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left"
              >
                {node.icon ? (
                  <span className="shrink-0 text-xs" aria-hidden="true">
                    {node.icon}
                  </span>
                ) : node.isDir ? (
                  isExpanded ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate font-medium">{displayName}</span>
              </button>

              {!node.isDir && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void togglePinPath(node.relPath);
                  }}
                  aria-label={
                    isPinned ? copy.sidebar.unpinNote : copy.sidebar.pinNote
                  }
                  title={isPinned ? copy.sidebar.unpinNote : copy.sidebar.pinNote}
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity hover:bg-[var(--bg-hover)] ${
                    isPinned
                      ? "opacity-100"
                      : "opacity-0 group-focus-within:opacity-80 group-hover:opacity-80"
                  }`}
                  style={{
                    color: isPinned ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  <Pin className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
