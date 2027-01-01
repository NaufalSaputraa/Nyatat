import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isSafeExternalUrl } from "./sanitize";
import type {
  AiConfig,
  AiConnectionTestResult,
  AiProvider,
  AiStreamEvent,
  AppConfigResponse,
  AppError,
  BacklinkItem,
  ConvertToTaskResult,
  FileChangedEvent,
  FileDeletedEvent,
  FileTreeNode,
  GitStatusInfo,
  GitSyncResult,
  HealthDiagnostics,
  ImportSummary,
  IndexProgressPayload,
  MigrateTasksResult,
  NoteDocument,
  RebuildIndexResult,
  ReminderDuePayload,
  RenameResult,
  ResolvedWikilink,
  SaveAssetResult,
  SaveNoteResult,
  SearchHit,
  SmartCaptureResult,
  SmartInputPreview,
  SnapshotDiff,
  SnapshotEntry,
  SnapshotReason,
  TaskItem,
  TemplateInfo,
  ToggleTaskResult,
  WorkspaceConfig,
  WorkspaceGraph,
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
  snapshotReason?: SnapshotReason | null;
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
    snapshotReason: options.snapshotReason ?? null,
  });
}

export async function createFolder(
  parentRelPath: string,
  folderName: string
): Promise<string> {
  return invoke<string>("create_folder", { parentRelPath, folderName });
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

export async function getBacklinks(pageId: string): Promise<BacklinkItem[]> {
  return invoke<BacklinkItem[]>("get_backlinks", { pageId });
}

export async function resolveWikilink(
  targetRaw: string
): Promise<ResolvedWikilink | null> {
  return invoke<ResolvedWikilink | null>("resolve_wikilink", { targetRaw });
}

export async function getWorkspaceGraph(): Promise<WorkspaceGraph> {
  return invoke<WorkspaceGraph>("get_workspace_graph");
}

export async function gitStatus(): Promise<GitStatusInfo> {
  return invoke<GitStatusInfo>("git_status");
}

export async function gitInitRepo(): Promise<GitStatusInfo> {
  return invoke<GitStatusInfo>("git_init_repo");
}

export async function gitSync(commitMessage?: string): Promise<GitSyncResult> {
  return invoke<GitSyncResult>("git_sync", {
    commitMessage: commitMessage?.trim() ? commitMessage.trim() : null,
  });
}

export async function convertToTask(
  sourceRelPath: string,
  lineIndex: number,
  expectedHash: string
): Promise<ConvertToTaskResult> {
  return invoke<ConvertToTaskResult>("convert_to_task", {
    sourceRelPath,
    lineIndex,
    expectedHash,
  });
}

export async function listSnapshots(relPath: string): Promise<SnapshotEntry[]> {
  return invoke<SnapshotEntry[]>("list_snapshots", { relPath });
}

export async function diffSnapshot(
  relPath: string,
  snapshotId: string
): Promise<SnapshotDiff> {
  return invoke<SnapshotDiff>("diff_snapshot", { relPath, snapshotId });
}

export async function restoreSnapshot(
  relPath: string,
  snapshotId: string,
  expectedHash: string
): Promise<NoteDocument> {
  return invoke<NoteDocument>("restore_snapshot", {
    relPath,
    snapshotId,
    expectedHash,
  });
}

export async function aiGetConfig(): Promise<AiConfig> {
  return invoke<AiConfig>("ai_get_config");
}

export interface AiSaveConfigParams {
  provider: AiProvider;
  endpointUrl: string;
  model: string;
  localOnlyLock: boolean;
  apiKey?: string | null;
}

export async function aiSaveConfig(
  params: AiSaveConfigParams
): Promise<AiConfig> {
  return invoke<AiConfig>("ai_save_config", {
    provider: params.provider,
    endpointUrl: params.endpointUrl,
    model: params.model,
    localOnlyLock: params.localOnlyLock,
    apiKey: params.apiKey ?? null,
  });
}

export interface AiStreamInlineParams {
  prompt: string;
  selection: string;
  noteRelPath?: string | null;
  onEvent: (event: AiStreamEvent) => void;
}

export async function aiStreamInline(
  params: AiStreamInlineParams
): Promise<void> {
  const channel = new Channel<AiStreamEvent>();
  channel.onmessage = params.onEvent;
  return invoke<void>("ai_stream_inline", {
    prompt: params.prompt,
    selection: params.selection,
    noteRelPath: params.noteRelPath ?? null,
    channel,
  });
}

export interface AiAskWorkspaceParams {
  query: string;
  contextRelPaths: string[];
  useWorkspaceRag: boolean;
  onEvent: (event: AiStreamEvent) => void;
}

export async function aiAskWorkspace(
  params: AiAskWorkspaceParams
): Promise<void> {
  const channel = new Channel<AiStreamEvent>();
  channel.onmessage = params.onEvent;
  return invoke<void>("ai_ask_workspace", {
    query: params.query,
    contextRelPaths: params.contextRelPaths,
    useWorkspaceRag: params.useWorkspaceRag,
    channel,
  });
}

export async function aiParseSmartInput(
  text: string
): Promise<SmartInputPreview[]> {
  return invoke<SmartInputPreview[]>("ai_parse_smart_input", { text });
}

export async function aiTestConnection(params: {
  provider: AiProvider;
  endpointUrl: string;
  model: string;
  localOnlyLock: boolean;
  apiKey?: string | null;
}): Promise<AiConnectionTestResult> {
  return invoke<AiConnectionTestResult>("ai_test_connection", {
    provider: params.provider,
    endpointUrl: params.endpointUrl,
    model: params.model,
    localOnlyLock: params.localOnlyLock,
    apiKey: params.apiKey ?? null,
  });
}

export async function importNotionZip(
  zipPath: string,
  targetFolder: string
): Promise<ImportSummary> {
  return invoke<ImportSummary>("import_notion_zip", { zipPath, targetFolder });
}

export async function getHealthDiagnostics(): Promise<HealthDiagnostics> {
  return invoke<HealthDiagnostics>("get_health_diagnostics");
}

export async function exportDiagnosticsBundle(destPath: string): Promise<void> {
  return invoke<void>("export_diagnostics_bundle", { destPath });
}

export interface McpIntegrationStatus {
  connected: boolean;
  configPath: string;
  binaryPath: string | null;
  configuredWorkspace: string | null;
  ruleInstalled: boolean;
  rulePath: string;
  basicMemoryPath: string | null;
}

export interface BasicMemoryImportResult {
  sourcePath: string;
  targetFolder: string;
  imported: number;
  skipped: number;
  errors: string[];
}

export async function getMcpIntegrationStatus(): Promise<McpIntegrationStatus> {
  return invoke<McpIntegrationStatus>("get_mcp_integration_status");
}

export async function connectAntigravityMcp(
  useActiveWorkspace: boolean,
  installRule: boolean
): Promise<McpIntegrationStatus> {
  return invoke<McpIntegrationStatus>("connect_antigravity_mcp", {
    useActiveWorkspace,
    installRule,
  });
}

export async function importBasicMemory(
  sourcePath: string | null,
  targetFolder: string,
  overwrite: boolean
): Promise<BasicMemoryImportResult> {
  return invoke<BasicMemoryImportResult>("import_basic_memory", {
    sourcePath,
    targetFolder,
    overwrite,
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

export function onQuickCaptureOpen(handler: () => void): Promise<UnlistenFn> {
  return safeListen<void>("nyatat://quick-capture-open", () => handler());
}

export function onOpenToday(handler: () => void): Promise<UnlistenFn> {
  return safeListen<void>("nyatat://open-today", () => handler());
}

export function onReminderDue(
  handler: (payload: ReminderDuePayload) => void
): Promise<UnlistenFn> {
  return safeListen<ReminderDuePayload>("nyatat://reminder-due", handler);
}

export function onFileChanged(
  handler: (payload: FileChangedEvent) => void
): Promise<UnlistenFn> {
  return safeListen<FileChangedEvent>("nyatat://file-changed", handler);
}

export function onFileDeleted(
  handler: (payload: FileDeletedEvent) => void
): Promise<UnlistenFn> {
  return safeListen<FileDeletedEvent>("nyatat://file-deleted", handler);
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
