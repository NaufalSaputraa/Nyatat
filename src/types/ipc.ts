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

export type RecurrenceRule = "daily" | "weekdays" | "weekly" | "monthly";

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
  recurrence?: string | null;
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
  recurrence?: string | null;
  tags: string[];
  targetFolder: string;
}

export interface GraphNode {
  id: string;
  relPath: string;
  title: string;
  folderPath: string;
  icon: string | null;
  tags: string[];
  linkCount: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: string;
}

export interface WorkspaceGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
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

export interface ResolvedWikilink {
  relPath: string;
}

export interface ConvertToTaskResult {
  taskNote: NoteDocument;
  updatedSourceHash: string;
}

export type SnapshotReason =
  | "periodic"
  | "pre_conflict"
  | "pre_ai"
  | "pre_delete";

export interface SnapshotEntry {
  snapshotId: string;
  createdAt: string;
  reason: SnapshotReason;
  sizeBytes: number;
}

export type DiffLineKind = "equal" | "insert" | "delete";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface SnapshotDiff {
  snapshotId: string;
  lines: DiffLine[];
}

export type AiProvider = "gemini" | "openai" | "ollama";

export interface AiConfig {
  provider: AiProvider;
  endpointUrl: string;
  model: string;
  localOnlyLock: boolean;
  hasApiKey: boolean;
}

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export type AiStreamEvent =
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: { fullText: string } }
  | { event: "error"; data: { error: AppError } };

export interface HealthDiagnostics {
  totalPages: number;
  totalTasks: number;
  indexSizeBytes: number;
  snapshotSizeBytes: number;
  ftsLatencyMs: number;
  lastErrors: string[];
}

export type FileChangeSource = "external" | "self";

export interface FileChangedEvent {
  relPath: string;
  newHash: string;
  source: FileChangeSource;
}

export interface FileDeletedEvent {
  relPath: string;
}

export interface ImportSummary {
  importedPages: number;
  importedDatabases: number;
  importedAssets: number;
  rewrittenLinks: number;
  warnings: string[];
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

export interface SavedViewConfig {
  id: string;
  name: string;
  query: string;
  priority: string;
  tag: string | null;
}

export interface GitStatusInfo {
  isRepo: boolean;
  gitAvailable: boolean;
  branch: string | null;
  remote: string | null;
  changedFiles: number;
  ahead: number;
  behind: number;
  summaryLines: string[];
}

export interface GitSyncResult {
  committed: boolean;
  pulled: boolean;
  pushed: boolean;
  message: string;
}

export interface WorkspaceConfig {
  theme: string;
  pinnedPaths: string[];
  lastOpenedPath: string | null;
  folderViews: Record<string, FolderViewConfig>;
  minimizeToTray: boolean;
  savedViews?: SavedViewConfig[];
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
