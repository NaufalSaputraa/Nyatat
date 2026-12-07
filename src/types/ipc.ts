export interface WorkspaceInfo {
  rootPath: string;
  name: string;
  totalPages: number;
  isIndexing: boolean;
  indexedMs: number;
}

export interface FileTreeNode {
  name: string;
  relPath: string;
  isDir: boolean;
  icon?: string;
  isPinned?: boolean;
  children?: FileTreeNode[];
}

export interface NoteDocument {
  id: string;
  relPath: string;
  title: string;
  icon: string | null;
  hasFrontmatter: boolean;
  frontmatter: Record<string, unknown>;
  bodyMarkdown: string;
  rawContent: string;
  contentHash: string;
  updatedAt: string | null;
}

export interface SaveNoteResult {
  contentHash: string;
  updatedAt: string;
  id: string;
}

export type TaskKind = "page" | "inline";

export type Priority = "high" | "medium" | "low";

export interface TaskItem {
  kind: TaskKind;
  pageId: string;
  relPath: string;
  pageTitle: string;
  lineIndex?: number;
  title: string;
  status: string;
  isDone: boolean;
  priority: Priority | null;
  dueDate: string | null;
  reminderAt: string | null;
  tags: string[];
  contentHash: string;
}

export interface ToggleTaskResult {
  newContentHash: string;
  isDone: boolean;
}

export type SmartInputKind = "task" | "reminder" | "note";

export interface SmartInputPreview {
  kind: SmartInputKind;
  title: string;
  dueDate: string | null;
  reminderAt: string | null;
  priority: Priority | null;
  tags: string[];
  targetFolder: string;
}

export interface SnippetToken {
  text: string;
  highlight: boolean;
}

export interface SearchHit {
  pageId: string;
  relPath: string;
  title: string;
  snippetTokens: SnippetToken[];
  score: number;
}

export interface BacklinkItem {
  sourcePageId: string;
  sourceRelPath: string;
  sourceTitle: string;
  contextLine: string;
}

export interface HealthDiagnostics {
  totalPages: number;
  totalTasks: number;
  indexSizeBytes: number;
  snapshotSizeBytes: number;
  ftsLatencyMs: number;
  lastErrors: string[];
}

export interface RebuildIndexResult {
  totalPages: number;
  elapsedMs: number;
}

export interface MigrateTasksResult {
  movedCount: number;
}

export interface TemplateInfo {
  name: string;
  relPath: string;
}

export interface IndexProgressPayload {
  processed: number;
  total: number;
  done: boolean;
}

export interface RenameResult {
  newRelPath: string;
  updatedLinks: number;
}

export interface SaveAssetResult {
  relPath: string;
  assetUrl: string;
}

export interface SmartCaptureResult {
  createdPaths: string[];
}

export interface ReminderDuePayload {
  title: string;
  relPath: string;
  reminderAt: string;
}

export type FolderViewKind = "list" | "table" | "kanban";

export interface FolderViewConfig {
  view: string;
  kanbanColumns: string[];
}

export interface WorkspaceConfig {
  theme: string;
  pinnedPaths: string[];
  lastOpenedPath: string | null;
  folderViews: Record<string, FolderViewConfig>;
  minimizeToTray: boolean;
}

export interface AppConfigResponse {
  lastWorkspace: string | null;
  minimizeToTray: boolean;
  language: string | null;
  workspaceConfig: WorkspaceConfig | null;
}

export type AppError =
  | { code: "WORKSPACE_NOT_OPEN"; message: string }
  | { code: "INVALID_PATH"; message: string }
  | { code: "SYMLINK_ESCAPE"; message: string }
  | { code: "IGNORED_PATH"; message: string }
  | { code: "FILE_TOO_LARGE"; message: string; maxBytes: number }
  | { code: "NOT_FOUND"; message: string }
  | {
      code: "CONFLICT_DETECTED";
      message: string;
      diskHash: string;
      diskContent: string;
    }
  | { code: "INVALID_LINE_TASK"; message: string }
  | { code: "IO_ERROR"; message: string }
  | { code: "DB_ERROR"; message: string }
  | { code: "PARSE_ERROR"; message: string }
  | { code: "AI_ERROR"; message: string }
  | { code: "NETWORK_BLOCKED"; message: string };
