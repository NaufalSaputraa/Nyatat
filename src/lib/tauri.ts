import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isSafeExternalUrl } from "./sanitize";
import type {
  AppConfigResponse,
  AppError,
  FileTreeNode,
  IndexProgressPayload,
  MigrateTasksResult,
  NoteDocument,
  RebuildIndexResult,
  ReminderDuePayload,
  RenameResult,
  SaveAssetResult,
  SaveNoteResult,
  SearchHit,
  SmartCaptureResult,
  SmartInputPreview,
  TaskItem,
  TemplateInfo,
  ToggleTaskResult,
  WorkspaceConfig,
  WorkspaceInfo,
} from "../types/ipc";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function isAppError(err: unknown): err is AppError {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    "message" in err &&
    typeof (err as { code: unknown }).code === "string" &&
    typeof (err as { message: unknown }).message === "string"
  );
}

export function formatAppError(err: unknown): string {
  if (isAppError(err)) {
    return `${err.code}: ${err.message}`;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export async function openWorkspace(path: string): Promise<WorkspaceInfo> {
  return invoke<WorkspaceInfo>("open_workspace", { path });
}

export async function getWorkspaceTree(): Promise<FileTreeNode[]> {
  return invoke<FileTreeNode[]>("get_workspace_tree");
}

export async function rebuildIndex(): Promise<RebuildIndexResult> {
  return invoke<RebuildIndexResult>("rebuild_index");
}

export async function openDailyNote(date?: string | null): Promise<NoteDocument> {
  return invoke<NoteDocument>("open_daily_note", { date: date ?? null });
}

export async function migrateIncompleteTasks(
  fromDate: string,
  toDate: string
): Promise<MigrateTasksResult> {
  return invoke<MigrateTasksResult>("migrate_incomplete_tasks", {
    fromDate,
    toDate,
  });
}

export async function getAppConfig(): Promise<AppConfigResponse> {
  return invoke<AppConfigResponse>("get_app_config");
}

export async function saveWorkspaceConfig(config: WorkspaceConfig): Promise<void> {
  return invoke<void>("save_workspace_config", { config });
}

export async function listTemplates(): Promise<TemplateInfo[]> {
  return invoke<TemplateInfo[]>("list_templates");
}

export async function readNote(relPath: string): Promise<NoteDocument> {
  return invoke<NoteDocument>("read_note", { relPath });
}

export interface SaveNoteOptions {
  bodyMarkdown?: string;
  rawContent?: string;
  properties?: Record<string, unknown>;
}

export async function saveNote(
  relPath: string,
  expectedHash: string,
  options: SaveNoteOptions
): Promise<SaveNoteResult> {
  return invoke<SaveNoteResult>("save_note", {
    relPath,
    expectedHash,
    bodyMarkdown: options.bodyMarkdown ?? null,
    rawContent: options.rawContent ?? null,
    properties: options.properties ?? null,
  });
}

export async function createNote(
  folderRelPath: string,
  title: string,
  templateRelPath?: string | null
): Promise<NoteDocument> {
  return invoke<NoteDocument>("create_note", {
    folderRelPath,
    title,
    templateRelPath: templateRelPath ?? null,
  });
}

export async function renameNote(
  oldRelPath: string,
  newRelPath: string
): Promise<RenameResult> {
  return invoke<RenameResult>("rename_note", { oldRelPath, newRelPath });
}

export async function renameFolder(
  oldRelPath: string,
  newRelPath: string
): Promise<RenameResult> {
  return invoke<RenameResult>("rename_folder", { oldRelPath, newRelPath });
}

export async function deleteNote(relPath: string): Promise<void> {
  return invoke<void>("delete_note", { relPath });
}

export async function deleteFolder(relPath: string): Promise<void> {
  return invoke<void>("delete_folder", { relPath });
}

export async function saveAsset(
  bytes: Uint8Array,
  ext: string,
  noteRelPath?: string | null
): Promise<SaveAssetResult> {
  const headers: Record<string, string> = {
    "x-ext": ext,
  };
  if (noteRelPath) {
    headers["x-note-rel-path"] = noteRelPath;
  }
  return invoke<SaveAssetResult>("save_asset", bytes, { headers });
}

export async function listFolderItems(folderRelPath: string): Promise<TaskItem[]> {
  return invoke<TaskItem[]>("list_folder_items", { folderRelPath });
}

export async function listAllTasks(): Promise<TaskItem[]> {
  return invoke<TaskItem[]>("list_all_tasks");
}

export async function toggleInlineTask(
  relPath: string,
  lineIndex: number,
  expectedHash: string
): Promise<ToggleTaskResult> {
  return invoke<ToggleTaskResult>("toggle_inline_task", {
    relPath,
    lineIndex,
    expectedHash,
  });
}

export async function updateNoteProperties(
  relPath: string,
  patch: Record<string, unknown>,
  expectedHash: string
): Promise<SaveNoteResult> {
  return invoke<SaveNoteResult>("update_note_properties", {
    relPath,
    patch,
    expectedHash,
  });
}

export async function parseSmartInput(text: string): Promise<SmartInputPreview> {
  return invoke<SmartInputPreview>("parse_smart_input", { text });
}

export async function smartCapture(
  items: SmartInputPreview[]
): Promise<SmartCaptureResult> {
  return invoke<SmartCaptureResult>("smart_capture", { items });
}

export async function searchNotes(
  query: string,
  tag?: string | null,
  status?: string | null,
  limit?: number | null
): Promise<SearchHit[]> {
  return invoke<SearchHit[]>("search_notes", {
    query,
    tag: tag ?? null,
    status: status ?? null,
    limit: limit ?? null,
  });
}

export async function pickWorkspaceDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await openDialog({
    directory: true,
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

export async function openSafeExternalUrl(url: string): Promise<boolean> {
  if (!isSafeExternalUrl(url)) {
    return false;
  }
  if (isTauriRuntime()) {
    await openUrl(url.trim());
    return true;
  }
  if (typeof window !== "undefined") {
    window.open(url.trim(), "_blank", "noopener,noreferrer");
    return true;
  }
  return false;
}

async function safeListen<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(eventName, (event) => handler(event.payload));
}

export function onIndexProgress(
  handler: (payload: IndexProgressPayload) => void
): Promise<UnlistenFn> {
  return safeListen<IndexProgressPayload>("nyatat://index-progress", handler);
}

export function onTreeUpdated(
  handler: (tree: FileTreeNode[]) => void
): Promise<UnlistenFn> {
  return safeListen<FileTreeNode[]>("nyatat://tree-updated", handler);
}

export function onOpenSmartInput(handler: () => void): Promise<UnlistenFn> {
  return safeListen<void>("nyatat://open-smart-input", () => handler());
}

export function onOpenToday(handler: () => void): Promise<UnlistenFn> {
  return safeListen<void>("nyatat://open-today", () => handler());
}

export function onReminderDue(
  handler: (payload: ReminderDuePayload) => void
): Promise<UnlistenFn> {
  return safeListen<ReminderDuePayload>("nyatat://reminder-due", handler);
}

export async function onCloseRequestedFlush(
  shouldFlush: () => boolean,
  flush: () => Promise<void>,
  shouldMinimizeToTray: () => boolean
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const currentWindow = getCurrentWindow();
  return currentWindow.onCloseRequested(async (event) => {
    const needsFlush = shouldFlush();
    const minimize = shouldMinimizeToTray();
    if (needsFlush) {
      event.preventDefault();
      try {
        await flush();
      } catch {
        // Best-effort flush before hiding or closing
      }
      if (minimize) {
        await currentWindow.hide();
      } else {
        await currentWindow.destroy();
      }
      return;
    }
    if (minimize) {
      event.preventDefault();
      await currentWindow.hide();
    }
  });
}
