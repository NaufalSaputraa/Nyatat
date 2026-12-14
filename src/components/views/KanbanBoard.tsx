import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react";
import { en, type Translations } from "../../i18n/en";
import { id } from "../../i18n/id";
import { isTaskStatusDone } from "../../lib/taskUtils";
import { updateNoteProperties as ipcUpdateNoteProperties } from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { TaskItem } from "../../types/ipc";
import {
  DEFAULT_KANBAN_COLUMNS,
  PrioritySignalIcon,
  StatusRingIcon,
  formatLocalizedPriority,
  formatLocalizedStatus,
  getLocalIsoDate,
  getTaskItemKey,
  normalizeDateKey,
  normalizeStatusKey,
} from "./taskViewUtils";

const NO_STATUS_COLUMN_ID = "__NO_STATUS__";

interface KanbanBoardProps {
  items: TaskItem[];
  columns?: string[];
  onOpenSidePeek?: (relPath: string) => void;
  onUpdateColumns?: (columns: string[]) => void;
}

function resolveColumnId(status: string, columns: string[]): string {
  const trimmed = status.trim();
  if (!trimmed) {
    return NO_STATUS_COLUMN_ID;
  }
  const norm = normalizeStatusKey(trimmed);
  const matched = columns.find((col) => normalizeStatusKey(col) === norm);
  return matched ?? NO_STATUS_COLUMN_ID;
}

interface KanbanCardProps {
  item: TaskItem;
  columnId: string;
  todayStr: string;
  dragLabel: string;
  copy: Translations;
  onOpen: (relPath: string) => void;
}

function KanbanCard({
  item,
  columnId,
  todayStr,
  dragLabel,
  copy,
  onOpen,
}: KanbanCardProps) {
  const cardId = getTaskItemKey(item);
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: cardId,
      data: { columnId, item },
    });

  const dateKey = normalizeDateKey(item.dueDate);
  const isOverdue = Boolean(dateKey && !item.isDone && dateKey < todayStr);

  const style: React.CSSProperties = {
    borderColor: isDragging ? "var(--accent)" : "var(--border-subtle)",
    backgroundColor: "var(--bg-card)",
    opacity: isDragging ? 0.72 : 1,
    transform: transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      data-testid="kanban-card"
      data-relpath={item.relPath}
      style={style}
      onPointerDown={(e) => {
        if (listeners?.onPointerDown) {
          (
            listeners.onPointerDown as React.PointerEventHandler<HTMLDivElement>
          )(e);
        }
      }}
      className="nyatat-card-interactive group flex flex-col gap-2 rounded-lg border p-2.5 text-left hover:border-[var(--border-strong)]"
    >
      <div className="flex items-start justify-between gap-1.5">
        <button
          type="button"
          onClick={() => onOpen(item.relPath)}
          className="flex min-w-0 flex-1 items-start gap-2 text-left text-xs font-medium hover:underline"
          style={{ color: "var(--text-primary)" }}
        >
          <span className="mt-0.5 shrink-0">
            <StatusRingIcon status={item.status} isDone={item.isDone} size={14} />
          </span>
          <span className="line-clamp-2 break-words">{item.title}</span>
        </button>

        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`${dragLabel}: ${item.title}`}
          title={dragLabel}
          className="inline-flex h-5 w-5 shrink-0 cursor-grab items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100 active:cursor-grabbing"
          style={{ color: "var(--text-secondary)" }}
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {(item.priority || dateKey || item.recurrence || item.tags.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {item.priority && (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              <PrioritySignalIcon priority={item.priority} size={12} />
              <span>{formatLocalizedPriority(item.priority, copy)}</span>
            </span>
          )}

          {dateKey && (
            <span
              className="tabular-nums rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: isOverdue ? "var(--danger)" : "var(--text-secondary)",
                fontWeight: isOverdue ? 600 : 400,
              }}
            >
              {dateKey}
            </span>
          )}

          {item.recurrence && (
            <span
              title={item.recurrence}
              aria-label={item.recurrence}
              className="inline-flex items-center rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Repeat className="h-3 w-3" aria-hidden="true" />
            </span>
          )}

          {item.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="truncate rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface KanbanColumnProps {
  columnId: string;
  title: string;
  testId: string;
  items: TaskItem[];
  todayStr: string;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  dragLabel: string;
  collapseLabel: string;
  expandLabel: string;
  copy: Translations;
  onOpen: (relPath: string) => void;
  canManageColumns?: boolean;
  canMoveLeft?: boolean;
  canMoveRight?: boolean;
  canDelete?: boolean;
  onRenameColumn?: (newName: string) => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onDeleteColumn?: () => void;
}

function KanbanColumn({
  columnId,
  title,
  testId,
  items,
  todayStr,
  collapsible = false,
  collapsed = false,
  onToggleCollapse,
  dragLabel,
  collapseLabel,
  expandLabel,
  copy,
  onOpen,
  canManageColumns = false,
  canMoveLeft = false,
  canMoveRight = false,
  canDelete = false,
  onRenameColumn,
  onMoveLeft,
  onMoveRight,
  onDeleteColumn,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: columnId,
    data: { columnId },
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(columnId);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuOpen]);

  const commitRename = () => {
    const trimmed = draftName.trim();
    setRenaming(false);
    if (trimmed && trimmed !== columnId && onRenameColumn) {
      onRenameColumn(trimmed);
    }
  };

  return (
    <section
      ref={setNodeRef}
      data-testid={testId}
      aria-label={title}
      className={`flex min-h-[260px] flex-col rounded-xl border p-2.5 transition-[width,background-color,border-color,box-shadow] duration-200 ${
        collapsed ? "w-[164px] shrink-0" : "min-w-[224px] max-w-[300px] flex-1"
      }`}
      style={{
        borderColor: isOver ? "var(--accent)" : "var(--border-subtle)",
        backgroundColor: isOver ? "var(--bg-active)" : "var(--bg-sidebar)",
        boxShadow: isOver ? "0 0 0 1px var(--accent)" : undefined,
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-1.5 px-1">
        {renaming ? (
          <input
            type="text"
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") {
                setDraftName(columnId);
                setRenaming(false);
              }
            }}
            aria-label={copy.views.columnNamePlaceholder}
            className="h-6 min-w-0 flex-1 rounded border px-1.5 text-xs font-semibold outline-none"
            style={{
              borderColor: "var(--accent)",
              backgroundColor: "var(--bg-card)",
              color: "var(--text-primary)",
            }}
          />
        ) : collapsible ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-expanded={!collapsed}
            aria-label={`${title} (${collapsed ? expandLabel : collapseLabel})`}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs font-semibold hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-primary)" }}
          >
            {collapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{title}</span>
          </button>
        ) : (
          <h3
            className="min-w-0 flex-1 truncate px-1 text-xs font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {title}
          </h3>
        )}

        <div className="flex shrink-0 items-center gap-1">
          <span
            className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {items.length}
          </span>

          {canManageColumns && (
            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-label={`${title} ${copy.views.renameColumn}`}
                onClick={() => setMenuOpen((prev) => !prev)}
                className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="nyatat-popover-surface absolute right-0 top-7 z-30 min-w-[148px] rounded-xl border p-1 shadow-lg"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDraftName(columnId);
                      setRenaming(true);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.views.renameColumn}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canMoveLeft}
                    onClick={() => {
                      onMoveLeft?.();
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.views.moveLeft}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canMoveRight}
                    onClick={() => {
                      onMoveRight?.();
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.views.moveRight}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canDelete}
                    onClick={() => {
                      onDeleteColumn?.();
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    style={{ color: "var(--danger)" }}
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.views.deleteColumn}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="nyatat-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {items.map((item) => (
            <KanbanCard
              key={getTaskItemKey(item)}
              item={item}
              columnId={columnId}
              todayStr={todayStr}
              dragLabel={dragLabel}
              copy={copy}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function KanbanBoard({
  items,
  columns = DEFAULT_KANBAN_COLUMNS,
  onOpenSidePeek,
  onUpdateColumns,
}: KanbanBoardProps) {
  const language = useWorkspaceStore((s) => s.language);
  const storeOpenSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const copy = language === "id" ? id : en;

  const [noStatusCollapsedOverride, setNoStatusCollapsedOverride] = useState<
    boolean | null
  >(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [optimisticStatus, setOptimisticStatus] = useState<Record<string, string>>(
    {}
  );

  const activeColumns =
    columns.length > 0 ? columns : DEFAULT_KANBAN_COLUMNS;
  const todayStr = getLocalIsoDate();

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor)
  );

  const grouped = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const col of activeColumns) {
      map.set(col, []);
    }
    map.set(NO_STATUS_COLUMN_ID, []);

    for (const item of items) {
      const key = getTaskItemKey(item);
      const effectiveStatus =
        key in optimisticStatus ? optimisticStatus[key] : item.status;
      const colId = resolveColumnId(effectiveStatus, activeColumns);
      const bucket = map.get(colId) ?? map.get(NO_STATUS_COLUMN_ID)!;
      bucket.push(
        effectiveStatus === item.status
          ? item
          : {
              ...item,
              status: effectiveStatus,
              isDone: isTaskStatusDone(effectiveStatus),
            }
      );
    }
    return map;
  }, [activeColumns, items, optimisticStatus]);

  const handleOpen = (relPath: string) => {
    if (onOpenSidePeek) {
      onOpenSidePeek(relPath);
    } else {
      storeOpenSidePeek(relPath);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;

    const itemKey = String(active.id);
    const draggedItem = items.find((it) => getTaskItemKey(it) === itemKey);
    if (!draggedItem) return;

    const targetColumnId =
      typeof over.data?.current?.columnId === "string"
        ? over.data.current.columnId
        : String(over.id);

    const currentStatus =
      itemKey in optimisticStatus
        ? optimisticStatus[itemKey]
        : draggedItem.status;
    const currentColumnId = resolveColumnId(currentStatus, activeColumns);

    if (targetColumnId === currentColumnId) {
      return;
    }

    const nextStatus =
      targetColumnId === NO_STATUS_COLUMN_ID ? "" : targetColumnId;
    const patchStatus = targetColumnId === NO_STATUS_COLUMN_ID ? null : targetColumnId;

    setOptimisticStatus((prev) => ({ ...prev, [itemKey]: nextStatus }));

    try {
      const res = await useTaskStore
        .getState()
        .updateTaskProperties(draggedItem.relPath, { status: patchStatus });
      if (res === null) {
        await ipcUpdateNoteProperties(
          draggedItem.relPath,
          { status: patchStatus },
          draggedItem.contentHash
        );
      }
    } catch {
      // Error is captured in taskStore.error; finally clears optimistic override.
    } finally {
      setOptimisticStatus((prev) => {
        if (!(itemKey in prev)) return prev;
        const copyMap = { ...prev };
        delete copyMap[itemKey];
        return copyMap;
      });
    }
  };

  const noStatusItems = grouped.get(NO_STATUS_COLUMN_ID) ?? [];
  const noStatusCollapsed =
    noStatusCollapsedOverride ?? noStatusItems.length === 0;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragEnd={(event) => void handleDragEnd(event)}
    >
      <div
        data-testid="kanban-board"
        className="nyatat-scroll flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-2"
      >
        {activeColumns.map((col, idx) => (
          <KanbanColumn
            key={col}
            columnId={col}
            title={formatLocalizedStatus(col, copy, activeColumns)}
            testId={`kanban-column-${col}`}
            items={grouped.get(col) ?? []}
            todayStr={todayStr}
            dragLabel={copy.views.dragCard}
            collapseLabel={copy.views.collapseColumn}
            expandLabel={copy.views.expandColumn}
            copy={copy}
            onOpen={handleOpen}
            canManageColumns={Boolean(onUpdateColumns)}
            canMoveLeft={idx > 0}
            canMoveRight={idx < activeColumns.length - 1}
            canDelete={activeColumns.length > 1}
            onRenameColumn={(nextName) => {
              if (!onUpdateColumns) return;
              if (
                activeColumns.some(
                  (c, i) =>
                    i !== idx &&
                    normalizeStatusKey(c) === normalizeStatusKey(nextName)
                )
              ) {
                return;
              }
              const next = activeColumns.map((c, i) =>
                i === idx ? nextName : c
              );
              onUpdateColumns(next);
            }}
            onMoveLeft={() => {
              if (!onUpdateColumns || idx === 0) return;
              const next = [...activeColumns];
              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
              onUpdateColumns(next);
            }}
            onMoveRight={() => {
              if (!onUpdateColumns || idx >= activeColumns.length - 1) return;
              const next = [...activeColumns];
              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
              onUpdateColumns(next);
            }}
            onDeleteColumn={() => {
              if (!onUpdateColumns || activeColumns.length <= 1) return;
              onUpdateColumns(activeColumns.filter((_, i) => i !== idx));
            }}
          />
        ))}

        {onUpdateColumns && (
          <div className="flex shrink-0 flex-col">
            {addingColumn ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = newColumnName.trim();
                  if (
                    trimmed &&
                    !activeColumns.some(
                      (c) => normalizeStatusKey(c) === normalizeStatusKey(trimmed)
                    )
                  ) {
                    onUpdateColumns([...activeColumns, trimmed]);
                  }
                  setNewColumnName("");
                  setAddingColumn(false);
                }}
                className="flex w-[200px] flex-col gap-2 rounded-xl border p-2.5"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-sidebar)",
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={newColumnName}
                  onChange={(e) => setNewColumnName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setNewColumnName("");
                      setAddingColumn(false);
                    }
                  }}
                  placeholder={copy.views.columnNamePlaceholder}
                  aria-label={copy.views.columnNamePlaceholder}
                  className="h-7 rounded-lg border px-2 text-xs outline-none focus:border-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setNewColumnName("");
                      setAddingColumn(false);
                    }}
                    className="rounded-md px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.status.dismiss}
                  </button>
                  <button
                    type="submit"
                    className="rounded-md px-2.5 py-1 text-[11px] font-medium"
                    style={{
                      backgroundColor: "var(--accent)",
                      color: "var(--accent-fg)",
                    }}
                  >
                    {copy.views.addColumn}
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                data-testid="add-kanban-column"
                onClick={() => setAddingColumn(true)}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-dashed px-3.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)",
                }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.views.addColumn}</span>
              </button>
            )}
          </div>
        )}

        <KanbanColumn
          columnId={NO_STATUS_COLUMN_ID}
          title={copy.views.noStatus}
          testId="kanban-column-no-status"
          items={noStatusItems}
          todayStr={todayStr}
          collapsible
          collapsed={noStatusCollapsed}
          onToggleCollapse={() =>
            setNoStatusCollapsedOverride((prev) =>
              prev === null ? !noStatusCollapsed : !prev
            )
          }
          dragLabel={copy.views.dragCard}
          collapseLabel={copy.views.collapseColumn}
          expandLabel={copy.views.expandColumn}
          copy={copy}
          onOpen={handleOpen}
        />
      </div>
    </DndContext>
  );
}
