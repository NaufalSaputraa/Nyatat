import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronRight,
  Columns2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Pin,
  Trash2,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { renameNote } from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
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
    openInSplitPane,
    togglePinPath,
    createAndOpenNote,
    createFolderAndRefresh,
    deleteNoteAndCleanup,
    renameFolderAndRefresh,
    deleteFolderAndCleanup,
    handleNoteRenamed,
    moveTreeNode,
  } = useWorkspaceStore();

  const documentsByPath = useEditorStore((s) => s.documentsByPath);
  const copy = language === "id" ? id : en;
  const parentRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [draggingRelPath, setDraggingRelPath] = useState<string | null>(null);

  const [menuNode, setMenuNode] = useState<FileTreeNode | null>(null);
  const [menuCoords, setMenuCoords] = useState<{
    top: number;
    left: number;
    openUp: boolean;
  } | null>(null);
  const [confirmDeleteRelPath, setConfirmDeleteRelPath] = useState<string | null>(null);
  const [renamingNode, setRenamingNode] = useState<FileTreeNode | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [creatingSubfolderIn, setCreatingSubfolderIn] = useState<string | null>(null);
  const [subfolderDraft, setSubfolderDraft] = useState("");

  useEffect(() => {
    if (!menuNode) return undefined;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuNode(null);
        setMenuCoords(null);
        setConfirmDeleteRelPath(null);
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (menuRef.current && menuRef.current.contains(target)) ||
        (menuTriggerRef.current && menuTriggerRef.current.contains(target))
      ) {
        return;
      }
      setMenuNode(null);
      setMenuCoords(null);
      setConfirmDeleteRelPath(null);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [menuNode]);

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

  const startRename = (node: FileTreeNode) => {
    setMenuNode(null);
    setConfirmDeleteRelPath(null);
    setRenamingNode(node);
    const loadedTitle = !node.isDir ? documentsByPath[node.relPath]?.document.title : undefined;
    setRenameDraft(
      loadedTitle || (node.isDir ? node.name : node.name.replace(/\.md$/i, ""))
    );
  };

  const commitRename = async () => {
    if (!renamingNode) return;
    const node = renamingNode;
    const trimmed = renameDraft.trim();
    setRenamingNode(null);
    if (!trimmed) return;

    const parentPrefix = node.relPath.includes("/")
      ? `${node.relPath.slice(0, node.relPath.lastIndexOf("/"))}/`
      : "";

    try {
      if (node.isDir) {
        if (trimmed === node.name) return;
        await renameFolderAndRefresh(node.relPath, `${parentPrefix}${trimmed}`);
      } else {
        const targetRel = `${parentPrefix}${trimmed.replace(/\.md$/i, "")}.md`;
        if (targetRel === node.relPath) return;
        const res = await renameNote(node.relPath, targetRel);
        useEditorStore.getState().renameDocumentPath(node.relPath, res.newRelPath);
        handleNoteRenamed(node.relPath, res.newRelPath, trimmed);
      }
    } catch {
      // Errors are surfaced or ignored cleanly without crashing the tree
    }
  };

  const commitSubfolder = async () => {
    if (!creatingSubfolderIn) return;
    const parent = creatingSubfolderIn;
    const trimmed = subfolderDraft.trim();
    setCreatingSubfolderIn(null);
    setSubfolderDraft("");
    if (!trimmed) return;
    try {
      await createFolderAndRefresh(parent, trimmed);
    } catch {
      // Ignore duplicate/invalid folder error inline
    }
  };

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
      className="nyatat-scroll relative min-h-0 flex-1 overflow-y-auto px-1"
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

          const loadedTitle = !node.isDir
            ? documentsByPath[node.relPath]?.document.title
            : undefined;
          const displayName = node.isDir
            ? node.name
            : loadedTitle || node.name.replace(/\.md$/i, "");

          const isRenaming = renamingNode?.relPath === node.relPath;
          const isMenuOpen = menuNode?.relPath === node.relPath;
          const isDropTarget = node.isDir && dragOverFolder === node.relPath;
          const isDragging = draggingRelPath === node.relPath;

          return (
            <div
              key={node.relPath}
              role="treeitem"
              aria-expanded={node.isDir ? isExpanded : undefined}
              aria-selected={isActive}
              draggable={!isRenaming}
              onDragStart={(e) => {
                if (isRenaming) {
                  e.preventDefault();
                  return;
                }
                setDraggingRelPath(node.relPath);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(
                  "application/x-nyatat-node",
                  JSON.stringify({ relPath: node.relPath, isDir: node.isDir })
                );
                e.dataTransfer.setData("text/plain", node.relPath);
              }}
              onDragEnd={() => {
                setDraggingRelPath(null);
                setDragOverFolder(null);
              }}
              onDragOver={
                node.isDir
                  ? (e) => {
                      if (!e.dataTransfer.types.includes("application/x-nyatat-node")) {
                        return;
                      }
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverFolder !== node.relPath) {
                        setDragOverFolder(node.relPath);
                      }
                    }
                  : undefined
              }
              onDragLeave={
                node.isDir
                  ? () => {
                      if (dragOverFolder === node.relPath) {
                        setDragOverFolder(null);
                      }
                    }
                  : undefined
              }
              onDrop={
                node.isDir
                  ? (e) => {
                      e.preventDefault();
                      setDragOverFolder(null);
                      const raw = e.dataTransfer.getData("application/x-nyatat-node");
                      if (!raw) return;
                      try {
                        const payload = JSON.parse(raw) as {
                          relPath: string;
                          isDir: boolean;
                        };
                        if (
                          !payload.relPath ||
                          payload.relPath === node.relPath ||
                          (payload.isDir &&
                            node.relPath.startsWith(`${payload.relPath}/`))
                        ) {
                          return;
                        }
                        void moveTreeNode(
                          payload.relPath,
                          node.relPath,
                          payload.isDir
                        );
                      } catch {
                        // Ignore malformed drag payload
                      }
                    }
                  : undefined
              }
              onContextMenu={(e) => {
                e.preventDefault();
                setConfirmDeleteRelPath(null);
                setMenuNode(node);
              }}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
                paddingLeft: `${8 + depth * 14}px`,
                backgroundColor: isDropTarget
                  ? "var(--accent-soft)"
                  : isActive
                    ? "var(--bg-active)"
                    : "transparent",
                color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                boxShadow: isDropTarget
                  ? "inset 0 0 0 1px var(--accent)"
                  : undefined,
                opacity: isDragging ? 0.55 : 1,
                zIndex: isMenuOpen ? 30 : 1,
              }}
              className="nyatat-btn group flex items-center gap-1 rounded-md pr-1 text-[13px] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
                  className="nyatat-icon-btn inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                >
                  <ChevronRight
                    className={`nyatat-chevron h-3.5 w-3.5 ${isExpanded ? "rotate-90" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <span className="w-5 shrink-0" aria-hidden="true" />
              )}

              {isRenaming ? (
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => void commitRename()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void commitRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenamingNode(null);
                    }
                  }}
                  className="min-w-0 flex-1 rounded border px-1.5 py-0.5 text-xs"
                  style={{
                    borderColor: "var(--accent)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
              ) : (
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
              )}

              {!isRenaming && !node.isDir && (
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

              {!isRenaming && (
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDeleteRelPath(null);
                      if (menuNode?.relPath === node.relPath) {
                        setMenuNode(null);
                        setMenuCoords(null);
                        menuTriggerRef.current = null;
                        return;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const menuW = 176;
                      const estH = 156;
                      const openUp =
                        typeof window !== "undefined" &&
                        window.innerHeight - rect.bottom < estH &&
                        rect.top > estH;
                      const top = openUp
                        ? Math.max(8, rect.top - 4)
                        : rect.bottom + 4;
                      const left =
                        typeof window !== "undefined"
                          ? Math.max(
                              8,
                              Math.min(
                                window.innerWidth - menuW - 8,
                                rect.right - menuW
                              )
                            )
                          : rect.left;
                      menuTriggerRef.current = e.currentTarget;
                      setMenuCoords({ top, left, openUp });
                      setMenuNode(node);
                    }}
                    aria-label={`${copy.sidebar.moreActions}: ${displayName}`}
                    className={`nyatat-icon-btn inline-flex h-5 w-5 items-center justify-center rounded transition-opacity hover:bg-[var(--bg-hover)] ${
                      isMenuOpen
                        ? "opacity-100"
                        : "opacity-0 group-focus-within:opacity-80 group-hover:opacity-80"
                    }`}
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {menuNode &&
        menuCoords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={copy.sidebar.moreActions}
            className="nyatat-popover-in fixed z-[75] w-44 rounded-xl border p-1 shadow-xl"
            style={{
              top: menuCoords.openUp ? undefined : `${menuCoords.top}px`,
              bottom: menuCoords.openUp
                ? `${window.innerHeight - menuCoords.top}px`
                : undefined,
              left: `${menuCoords.left}px`,
              transformOrigin: menuCoords.openUp ? "bottom right" : "top right",
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            {menuNode.isDir ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menuNode;
                    setMenuNode(null);
                    setMenuCoords(null);
                    void createAndOpenNote(
                      target.relPath,
                      copy.sidebar.newNotePlaceholder
                    );
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                >
                  <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{copy.sidebar.newNote}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menuNode;
                    setMenuNode(null);
                    setMenuCoords(null);
                    setCreatingSubfolderIn(target.relPath);
                    setSubfolderDraft("");
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{copy.sidebar.newFolder}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menuNode;
                  setMenuNode(null);
                  setMenuCoords(null);
                  void openInSplitPane(target.relPath);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
              >
                <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.sidebar.openInSplit}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => startRename(menuNode)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.sidebar.rename}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (confirmDeleteRelPath !== menuNode.relPath) {
                  setConfirmDeleteRelPath(menuNode.relPath);
                  return;
                }
                const target = menuNode;
                setMenuNode(null);
                setMenuCoords(null);
                setConfirmDeleteRelPath(null);
                if (target.isDir) {
                  void deleteFolderAndCleanup(target.relPath);
                } else {
                  void deleteNoteAndCleanup(target.relPath);
                }
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--danger)" }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {confirmDeleteRelPath === menuNode.relPath
                  ? copy.sidebar.confirmDelete
                  : copy.sidebar.deleteItem}
              </span>
            </button>
          </div>,
          document.body
        )}

      {creatingSubfolderIn && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void commitSubfolder();
          }}
          className="nyatat-popover-in mt-1 px-1 pb-2"
        >
          <input
            type="text"
            autoFocus
            value={subfolderDraft}
            onChange={(e) => setSubfolderDraft(e.target.value)}
            onBlur={() => setCreatingSubfolderIn(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setCreatingSubfolderIn(null);
              }
            }}
            placeholder={`${creatingSubfolderIn}/...`}
            aria-label={copy.sidebar.newFolderPlaceholder}
            className="w-full rounded-md border px-2 py-1 text-xs"
            style={{
              borderColor: "var(--accent)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          />
        </form>
      )}
    </div>
  );
}
