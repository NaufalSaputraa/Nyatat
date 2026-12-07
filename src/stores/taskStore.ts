import { create } from "zustand";
import { isTaskStatusDone } from "../lib/taskUtils";
import {
  convertToTask as ipcConvertToTask,
  formatAppError,
  listAllTasks,
  listFolderItems,
  toggleInlineTask as ipcToggleInlineTask,
  updateNoteProperties as ipcUpdateNoteProperties,
} from "../lib/tauri";
import type {
  ConvertToTaskResult,
  NoteDocument,
  Priority,
  TaskItem,
  ToggleTaskResult,
} from "../types/ipc";
import { useEditorStore } from "./editorStore";
import { useWorkspaceStore } from "./workspaceStore";

export const UNDO_TOAST_DURATION_MS = 4000;

export type UndoAction =
  | {
      kind: "inline-toggle";
      relPath: string;
      lineIndex: number;
      previousIsDone: boolean;
      label: string;
    }
  | {
      kind: "property-update";
      relPath: string;
      previousPatch: Record<string, unknown>;
      label: string;
    }
  | {
      kind: "bulk";
      actions: UndoAction[];
      label: string;
    };

export interface UndoToast {
  id: number;
  message: string;
  action: UndoAction;
}

interface TaskState {
  tasks: TaskItem[];
  folderItemsByPath: Record<string, TaskItem[]>;
  isLoading: boolean;
  error: string | null;
  undoStack: UndoAction[];
  activeToast: UndoToast | null;
  loadAllTasks: () => Promise<TaskItem[]>;
  loadFolderItems: (folderRelPath: string) => Promise<TaskItem[]>;
  toggleInlineTask: (
    relPath: string,
    lineIndex: number,
    options?: { skipUndoToast?: boolean }
  ) => Promise<ToggleTaskResult | null>;
  updateTaskProperties: (
    relPath: string,
    patch: Record<string, unknown>,
    options?: { skipUndoToast?: boolean; label?: string }
  ) => Promise<string | null>;
  convertInlineTaskToPage: (
    relPath: string,
    lineIndex: number,
    options?: { expectedHash?: string }
  ) => Promise<ConvertToTaskResult | null>;
  bulkMarkDone: (items: TaskItem[], label?: string) => Promise<void>;
  bulkSetPriority: (
    items: TaskItem[],
    priority: Priority | null,
    label?: string
  ) => Promise<void>;
  undoLastAction: () => Promise<void>;
  dismissToast: () => void;
  clearError: () => void;
  reset: () => void;
}

const taskFileQueues = new Map<string, Promise<unknown>>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 1;

function enqueueTaskFileOp<T>(relPath: string, fn: () => Promise<T>): Promise<T> {
  const previous = taskFileQueues.get(relPath);
  let next: Promise<T>;
  if (!previous) {
    try {
      next = fn();
    } catch (err) {
      next = Promise.reject(err);
    }
  } else {
    next = previous.then(
      () => fn(),
      () => fn()
    );
  }
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  taskFileQueues.set(relPath, tail);
  tail.finally(() => {
    if (taskFileQueues.get(relPath) === tail) {
      taskFileQueues.delete(relPath);
    }
  });
  return next;
}

function clearToastTimer(): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function scheduleToastDismiss(
  toastId: number,
  get: () => TaskState,
  set: (partial: Partial<TaskState>) => void
): void {
  clearToastTimer();
  toastTimer = setTimeout(() => {
    if (get().activeToast?.id === toastId) {
      set({ activeToast: null });
    }
  }, UNDO_TOAST_DURATION_MS);
}

function findCurrentHashForPath(
  state: TaskState,
  relPath: string,
  lineIndex?: number
): string | null {
  if (lineIndex !== undefined) {
    const exact = state.tasks.find(
      (t) => t.relPath === relPath && t.lineIndex === lineIndex
    );
    if (exact) return exact.contentHash;
  }
  const anyTask = state.tasks.find((t) => t.relPath === relPath);
  if (anyTask) return anyTask.contentHash;

  for (const items of Object.values(state.folderItemsByPath)) {
    if (lineIndex !== undefined) {
      const exactFolder = items.find(
        (t) => t.relPath === relPath && t.lineIndex === lineIndex
      );
      if (exactFolder) return exactFolder.contentHash;
    }
    const anyFolder = items.find((t) => t.relPath === relPath);
    if (anyFolder) return anyFolder.contentHash;
  }

  return null;
}

function propagateHashAndToggle(
  list: TaskItem[],
  relPath: string,
  newHash: string,
  toggledLineIndex?: number,
  isDone?: boolean
): TaskItem[] {
  let changed = false;
  const next = list.map((item) => {
    if (item.relPath !== relPath) {
      return item;
    }
    changed = true;
    const isTargetLine =
      toggledLineIndex !== undefined && item.lineIndex === toggledLineIndex;
    return {
      ...item,
      contentHash: newHash,
      ...(isTargetLine && isDone !== undefined
        ? {
            isDone,
            status: isDone ? "Done" : "To Do",
          }
        : {}),
    };
  });
  return changed ? next : list;
}

function propagateHashAndProperties(
  list: TaskItem[],
  relPath: string,
  newHash: string,
  patch: Record<string, unknown>
): TaskItem[] {
  let changed = false;
  const next = list.map((item) => {
    if (item.relPath !== relPath) {
      return item;
    }
    changed = true;
    if (item.kind !== "page") {
      return { ...item, contentHash: newHash };
    }
    const nextStatus =
      typeof patch.status === "string"
        ? patch.status
        : "status" in patch && patch.status === null
          ? ""
          : item.status;
    const nextDone =
      "status" in patch
        ? isTaskStatusDone(nextStatus)
        : item.isDone;
    const nextPriority: Priority | null =
      "priority" in patch
        ? (patch.priority as Priority | null)
        : item.priority;
    const nextDueDate =
      "due_date" in patch
        ? (patch.due_date as string | null)
        : "dueDate" in patch
          ? (patch.dueDate as string | null)
          : item.dueDate;
    const nextReminderAt =
      "reminder_at" in patch
        ? (patch.reminder_at as string | null)
        : "reminderAt" in patch
          ? (patch.reminderAt as string | null)
          : item.reminderAt;
    const nextTags = Array.isArray(patch.tags)
      ? patch.tags.map(String)
      : item.tags;

    return {
      ...item,
      contentHash: newHash,
      status: nextStatus,
      isDone: nextDone,
      priority: nextPriority,
      dueDate: nextDueDate,
      reminderAt: nextReminderAt,
      tags: nextTags,
    };
  });
  return changed ? next : list;
}

function taskItemFromNoteDocument(doc: NoteDocument): TaskItem | null {
  const fm = doc.frontmatter ?? {};
  const rawStatus = fm.status;
  const status = typeof rawStatus === "string" ? rawStatus.trim() : "";
  if (!status) {
    return null;
  }
  const rawPriority = fm.priority;
  const priority: Priority | null =
    rawPriority === "high" || rawPriority === "medium" || rawPriority === "low"
      ? rawPriority
      : null;
  const dueDate =
    typeof fm.due_date === "string"
      ? fm.due_date
      : typeof fm.dueDate === "string"
        ? fm.dueDate
        : null;
  const reminderAt =
    typeof fm.reminder_at === "string"
      ? fm.reminder_at
      : typeof fm.reminderAt === "string"
        ? fm.reminderAt
        : null;
  const tags = Array.isArray(fm.tags)
    ? fm.tags.map(String)
    : Array.isArray(fm.tag)
      ? fm.tag.map(String)
      : [];

  return {
    kind: "page",
    pageId: doc.id,
    relPath: doc.relPath,
    pageTitle: doc.title,
    title: doc.title,
    status,
    isDone: isTaskStatusDone(status),
    priority,
    dueDate,
    reminderAt,
    tags,
    contentHash: doc.contentHash,
  };
}

function applyInlineTaskConversion(
  list: TaskItem[],
  sourceRelPath: string,
  lineIndex: number,
  updatedSourceHash: string,
  newPageTask: TaskItem | null,
  appendPageTask: boolean
): TaskItem[] {
  const next: TaskItem[] = [];
  for (const item of list) {
    if (
      item.kind === "inline" &&
      item.relPath === sourceRelPath &&
      item.lineIndex === lineIndex
    ) {
      continue;
    }
    if (item.relPath === sourceRelPath) {
      next.push({ ...item, contentHash: updatedSourceHash });
    } else {
      next.push(item);
    }
  }
  if (
    appendPageTask &&
    newPageTask &&
    !next.some((t) => t.kind === "page" && t.relPath === newPageTask.relPath)
  ) {
    next.push(newPageTask);
  }
  return next;
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  folderItemsByPath: {},
  isLoading: false,
  error: null,
  undoStack: [],
  activeToast: null,

  loadAllTasks: async () => {
    set({ isLoading: true, error: null });
    try {
      const items = await listAllTasks();
      set({ tasks: items, isLoading: false });
      return items;
    } catch (err) {
      set({ isLoading: false, error: formatAppError(err) });
      throw err;
    }
  },

  loadFolderItems: async (folderRelPath) => {
    set({ isLoading: true, error: null });
    try {
      const items = await listFolderItems(folderRelPath);
      set((state) => ({
        isLoading: false,
        folderItemsByPath: {
          ...state.folderItemsByPath,
          [folderRelPath]: items,
        },
      }));
      return items;
    } catch (err) {
      set({ isLoading: false, error: formatAppError(err) });
      throw err;
    }
  },

  toggleInlineTask: (relPath, lineIndex, options) => {
    return enqueueTaskFileOp<ToggleTaskResult | null>(relPath, async () => {
      const stateBefore = get();
      const targetItem =
        stateBefore.tasks.find(
          (t) => t.relPath === relPath && t.lineIndex === lineIndex
        ) ??
        Object.values(stateBefore.folderItemsByPath)
          .flat()
          .find((t) => t.relPath === relPath && t.lineIndex === lineIndex);

      const expectedHash = findCurrentHashForPath(stateBefore, relPath, lineIndex);
      if (expectedHash === null) {
        return null;
      }

      try {
        const result = await ipcToggleInlineTask(relPath, lineIndex, expectedHash);
        const undoAction: UndoAction = {
          kind: "inline-toggle",
          relPath,
          lineIndex,
          previousIsDone: targetItem?.isDone ?? !result.isDone,
          label: targetItem?.title ?? relPath,
        };

        set((state) => {
          const nextTasks = propagateHashAndToggle(
            state.tasks,
            relPath,
            result.newContentHash,
            lineIndex,
            result.isDone
          );
          const nextFolderMap: Record<string, TaskItem[]> = {};
          for (const [folder, items] of Object.entries(state.folderItemsByPath)) {
            nextFolderMap[folder] = propagateHashAndToggle(
              items,
              relPath,
              result.newContentHash,
              lineIndex,
              result.isDone
            );
          }

          if (options?.skipUndoToast) {
            return {
              tasks: nextTasks,
              folderItemsByPath: nextFolderMap,
              error: null,
            };
          }

          const toastId = toastSeq++;
          return {
            tasks: nextTasks,
            folderItemsByPath: nextFolderMap,
            error: null,
            undoStack: [...state.undoStack, undoAction],
            activeToast: {
              id: toastId,
              message: targetItem?.title ?? relPath,
              action: undoAction,
            },
          };
        });

        if (!options?.skipUndoToast) {
          clearToastTimer();
          const currentToastId = get().activeToast?.id;
          toastTimer = setTimeout(() => {
            if (get().activeToast?.id === currentToastId) {
              set({ activeToast: null });
            }
          }, UNDO_TOAST_DURATION_MS);
        }

        await useEditorStore
          .getState()
          .syncAfterExternalMutation(relPath, result.newContentHash);

        return result;
      } catch (err) {
        set({ error: formatAppError(err) });
        throw err;
      }
    });
  },

  updateTaskProperties: (relPath, patch, options) => {
    return enqueueTaskFileOp<string | null>(relPath, async () => {
      const stateBefore = get();
      const targetItem =
        stateBefore.tasks.find(
          (t) => t.relPath === relPath && t.kind === "page"
        ) ??
        Object.values(stateBefore.folderItemsByPath)
          .flat()
          .find((t) => t.relPath === relPath && t.kind === "page");

      const expectedHash = findCurrentHashForPath(stateBefore, relPath);
      if (expectedHash === null) {
        return null;
      }

      const previousPatch: Record<string, unknown> = {};
      if (targetItem) {
        if ("status" in patch) previousPatch.status = targetItem.status;
        if ("priority" in patch) previousPatch.priority = targetItem.priority;
        if ("due_date" in patch) previousPatch.due_date = targetItem.dueDate;
        if ("reminder_at" in patch) previousPatch.reminder_at = targetItem.reminderAt;
        if ("tags" in patch) previousPatch.tags = targetItem.tags;
      }

      try {
        const result = await ipcUpdateNoteProperties(relPath, patch, expectedHash);
        const undoAction: UndoAction = {
          kind: "property-update",
          relPath,
          previousPatch,
          label: options?.label ?? targetItem?.title ?? relPath,
        };

        set((state) => {
          const nextTasks = propagateHashAndProperties(
            state.tasks,
            relPath,
            result.contentHash,
            patch
          );
          const nextFolderMap: Record<string, TaskItem[]> = {};
          for (const [folder, items] of Object.entries(state.folderItemsByPath)) {
            nextFolderMap[folder] = propagateHashAndProperties(
              items,
              relPath,
              result.contentHash,
              patch
            );
          }

          if (options?.skipUndoToast) {
            return {
              tasks: nextTasks,
              folderItemsByPath: nextFolderMap,
              error: null,
            };
          }

          const toastId = toastSeq++;
          return {
            tasks: nextTasks,
            folderItemsByPath: nextFolderMap,
            error: null,
            undoStack: [...state.undoStack, undoAction],
            activeToast: {
              id: toastId,
              message: undoAction.label,
              action: undoAction,
            },
          };
        });

        if (!options?.skipUndoToast) {
          clearToastTimer();
          const currentToastId = get().activeToast?.id;
          toastTimer = setTimeout(() => {
            if (get().activeToast?.id === currentToastId) {
              set({ activeToast: null });
            }
          }, UNDO_TOAST_DURATION_MS);
        }

        await useEditorStore
          .getState()
          .syncAfterExternalMutation(relPath, result.contentHash);

        return result.contentHash;
      } catch (err) {
        set({ error: formatAppError(err) });
        throw err;
      }
    });
  },

  convertInlineTaskToPage: (relPath, lineIndex, options) => {
    return enqueueTaskFileOp<ConvertToTaskResult | null>(relPath, async () => {
      const stateBefore = get();
      const hasKnownHash =
        options?.expectedHash !== undefined ||
        findCurrentHashForPath(stateBefore, relPath, lineIndex) !== null ||
        useEditorStore.getState().documentsByPath[relPath]?.baseHash !== undefined;
      if (!hasKnownHash) {
        return null;
      }

      try {
        const hadPendingOrSaving = Boolean(
          useEditorStore.getState().documentsByPath[relPath]?.isDirty ||
            useEditorStore.getState().documentsByPath[relPath]?.isSaving
        );
        const flushResult = await useEditorStore
          .getState()
          .flushPendingSave(relPath);
        if (flushResult) {
          set((state) => {
            const nextTasks = propagateHashAndToggle(
              state.tasks,
              relPath,
              flushResult.contentHash
            );
            const nextFolderMap: Record<string, TaskItem[]> = {};
            for (const [folder, items] of Object.entries(
              state.folderItemsByPath
            )) {
              nextFolderMap[folder] = propagateHashAndToggle(
                items,
                relPath,
                flushResult.contentHash
              );
            }
            return {
              tasks: nextTasks,
              folderItemsByPath: nextFolderMap,
            };
          });
        }

        const editorHashAfterFlush =
          useEditorStore.getState().documentsByPath[relPath]?.baseHash ?? null;
        const expectedHash =
          flushResult?.contentHash ??
          options?.expectedHash ??
          (hadPendingOrSaving ? editorHashAfterFlush : null) ??
          findCurrentHashForPath(get(), relPath, lineIndex) ??
          editorHashAfterFlush;
        if (expectedHash === null) {
          return null;
        }

        const result = await ipcConvertToTask(relPath, lineIndex, expectedHash);
        const newPageTask = taskItemFromNoteDocument(result.taskNote);

        set((state) => {
          const nextTasks = applyInlineTaskConversion(
            state.tasks,
            relPath,
            lineIndex,
            result.updatedSourceHash,
            newPageTask,
            true
          );
          const nextFolderMap: Record<string, TaskItem[]> = {};
          for (const [folder, items] of Object.entries(state.folderItemsByPath)) {
            nextFolderMap[folder] = applyInlineTaskConversion(
              items,
              relPath,
              lineIndex,
              result.updatedSourceHash,
              newPageTask,
              folder === "Tasks"
            );
          }
          return {
            tasks: nextTasks,
            folderItemsByPath: nextFolderMap,
            error: null,
          };
        });

        await useEditorStore
          .getState()
          .syncAfterExternalMutation(relPath, result.updatedSourceHash);
        await useWorkspaceStore
          .getState()
          .refreshTree()
          .catch(() => undefined);

        return result;
      } catch (err) {
        set({ error: formatAppError(err) });
        throw err;
      }
    });
  },

  bulkMarkDone: async (items, label) => {
    const recorded: UndoAction[] = [];
    for (const item of items) {
      if (item.kind === "inline") {
        if (item.lineIndex === undefined || item.isDone) continue;
        const res = await get().toggleInlineTask(item.relPath, item.lineIndex, {
          skipUndoToast: true,
        });
        if (res) {
          recorded.push({
            kind: "inline-toggle",
            relPath: item.relPath,
            lineIndex: item.lineIndex,
            previousIsDone: item.isDone,
            label: item.title,
          });
        }
      } else {
        const prevStatus = item.status;
        const res = await get().updateTaskProperties(
          item.relPath,
          { status: "Done" },
          { skipUndoToast: true }
        );
        if (res !== null) {
          recorded.push({
            kind: "property-update",
            relPath: item.relPath,
            previousPatch: { status: prevStatus || null },
            label: item.title,
          });
        }
      }
    }
    if (recorded.length === 0) return;

    const bulkAction: UndoAction = {
      kind: "bulk",
      actions: recorded,
      label: label ?? `${recorded.length} tasks marked Done`,
    };
    const toastId = toastSeq++;
    set((state) => ({
      undoStack: [...state.undoStack, bulkAction],
      activeToast: {
        id: toastId,
        message: bulkAction.label,
        action: bulkAction,
      },
    }));
    scheduleToastDismiss(toastId, get, set);
  },

  bulkSetPriority: async (items, priority, label) => {
    const recorded: UndoAction[] = [];
    for (const item of items) {
      if (item.kind !== "page") continue;
      const prevPriority = item.priority;
      const res = await get().updateTaskProperties(
        item.relPath,
        { priority },
        { skipUndoToast: true }
      );
      if (res !== null) {
        recorded.push({
          kind: "property-update",
          relPath: item.relPath,
          previousPatch: { priority: prevPriority },
          label: item.title,
        });
      }
    }
    if (recorded.length === 0) return;

    const bulkAction: UndoAction = {
      kind: "bulk",
      actions: recorded,
      label: label ?? `${recorded.length} tasks updated`,
    };
    const toastId = toastSeq++;
    set((state) => ({
      undoStack: [...state.undoStack, bulkAction],
      activeToast: {
        id: toastId,
        message: bulkAction.label,
        action: bulkAction,
      },
    }));
    scheduleToastDismiss(toastId, get, set);
  },

  undoLastAction: async () => {
    const stack = get().undoStack;
    if (stack.length === 0) {
      get().dismissToast();
      return;
    }
    const last = stack[stack.length - 1];
    clearToastTimer();
    set({
      undoStack: stack.slice(0, -1),
      activeToast: null,
    });

    const applySingleUndo = async (action: UndoAction): Promise<void> => {
      if (action.kind === "inline-toggle") {
        await get().toggleInlineTask(action.relPath, action.lineIndex, {
          skipUndoToast: true,
        });
      } else if (action.kind === "property-update") {
        await get().updateTaskProperties(action.relPath, action.previousPatch, {
          skipUndoToast: true,
        });
      } else {
        for (let i = action.actions.length - 1; i >= 0; i -= 1) {
          await applySingleUndo(action.actions[i]);
        }
      }
    };

    await applySingleUndo(last);
  },

  dismissToast: () => {
    clearToastTimer();
    set({ activeToast: null });
  },

  clearError: () => {
    set({ error: null });
  },

  reset: () => {
    clearToastTimer();
    taskFileQueues.clear();
    set({
      tasks: [],
      folderItemsByPath: {},
      isLoading: false,
      error: null,
      undoStack: [],
      activeToast: null,
    });
  },
}));
