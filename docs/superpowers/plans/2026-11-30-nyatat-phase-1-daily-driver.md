# Nyatat Phase 1 (Daily Driver Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Nyatat's Phase 1 Daily Driver Core — a fast, local-first `.md` desktop workspace (Tauri v2 + Rust + React 19 + Tiptap v3) with Notion-grade block editing, combined Task management (`List | Table | Kanban` + `All Tasks`), `Today` Daily Notes + Mini Calendar, Tier-1 Smart Input + Desktop Reminders, and System Tray residency.

**Architecture:** A Cargo workspace shares `crates/nyatat-core` (path/symlink guard, Windows-resilient atomic I/O, raw-YAML-preserving parser, Tier-1 ID/EN Smart Input, and SQLite WAL index) with `src-tauri` (Zero-Egress CSP, `nyatat-asset` custom protocol, per-window capabilities, 30s reminder ticker, System Tray, and typed IPC). The React 19 + Zustand frontend enforces per-note write serialization, sequential inline-task hash propagation, virtualized lists (`@tanstack/react-virtual`), and *Calm Precision v2* WCAG 2.2 AA styling.

**Tech Stack:** Rust `1.97.1`, Tauri `v2` (`tray-icon`, `image-png`, `dialog`, `notification`, `opener`), `rusqlite 0.43` (`bundled`), `serde_yaml_ng 0.10`, `dunce 1`, `tempfile 3`, `ignore 0.4`, React `19`, TypeScript (strict), Tailwind CSS, Zustand, `@tiptap/react` + `@tiptap/markdown` (`^3.35.1`) + `@tiptap/extension-drag-handle` + `@tiptap/extension-details`, `@dnd-kit/core`, `@tanstack/react-virtual`, Vitest.

**Spec:** [2026-11-30-nyatat-design.md](file:///d:/Coding/Nyatat/docs/superpowers/specs/2026-11-30-nyatat-design.md)

## Global Constraints

- Toolchain: `rustc 1.97.1`, `node v24.22.1`, `pnpm 12.23.0`; Rust crates `rusqlite = { version = "0.43", features = ["bundled"] }`, `tauri = { version = "2", features = ["tray-icon", "image-png"] }`, `dunce = "1"`, `tauri-plugin-opener = "2"`, `serde_yaml_ng = "0.10"`.
- Zero-Egress WebView CSP: `default-src 'self'; script-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' nyatat-asset: http://nyatat-asset.localhost blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:`.
- `useHttpsScheme: false` locked permanently in `tauri.conf.json`; Windows WebView2 serves assets at `http://nyatat-asset.localhost/<filename>`, macOS/Linux at `nyatat-asset://localhost/<filename>`.
- Least-privilege capabilities: separate `src-tauri/capabilities/main.json` and `quick-capture.json`; `index.db` and `logs/` live strictly in `<OS App Cache Dir>/nyatat/`, never inside the user's BYOF workspace.
- File safety: LF-only (`\n`) UTF-8 without BOM, `10 MB` cap on `.md` files, `50 MB` cap on binary assets, canonical path + symlink escape rejection (`SYMLINK_ESCAPE`), Windows atomic write (`tempfile::NamedTempFile` + `sync_all()` + `persist()` with up to 5 retries, 20–50 ms).
- SQLite: `PRAGMA journal_mode = WAL; foreign_keys = ON; synchronous = NORMAL; temp_store = MEMORY; busy_timeout = 5000;` + `user_version` check & `SQLITE_CORRUPT` auto-quarantine/rebuild. NEVER use `INSERT OR REPLACE INTO pages`; always `ON CONFLICT(id) DO UPDATE SET ...` + `ON UPDATE CASCADE`.
- Zero silent frontmatter pollution: never inject `---` YAML into plain `.md` files on body edits; store `raw_frontmatter` verbatim and only serialize via `serde_yaml_ng` when properties change (or when a Windows-illegal title requires `title:` fallback).
- UI & Security: Zero `dangerouslySetInnerHTML`, zero `backdrop-filter: blur()` on scroll containers, WCAG 2.2 AA contrast (`>= 4.5:1` text, `>= 3:1` controls), `:focus-visible` rings, `prefers-reduced-motion` support, and `getCurrentWindow().onCloseRequested` flush (never `beforeunload`).

## Review Focus

1. **Malformed or empty YAML frontmatter** (`---\n---` or `---\n: bad: [yaml`): `parser.rs` must fall back gracefully without crashing or corrupting the body, treating invalid YAML as `has_frontmatter = false` (or returning `PARSE_ERROR` only on explicit property mutation) while preserving raw bytes.
2. **External Windows CRLF + UTF-8 BOM files**: opening a `\r\n` + BOM `.md` file from Notepad/VS Code must strip BOM/normalize `\r\n` -> `\n` consistently when computing `contentHash` on both `read_note` and `save_note` so the first save never triggers a false `CONFLICT_DETECTED`.
3. **Inline task line drift or checklist inside fenced code blocks**: `parser.rs` must ignore `- [ ]` inside ```` ```...``` ```` blocks, and `toggle_inline_task` must verify `line_index` actually starts with `- [ ]` or `- [x]` before mutating, returning `INVALID_LINE_TASK` if shifted.
4. **Case-only rename & collision on Windows NTFS**: `rename_note("Proyek/Plan.md", "Proyek/plan.md")` on case-insensitive Windows must succeed without deleting the file or falsely failing as `NOT_FOUND`/collision, whereas renaming onto a different existing file must fail cleanly instead of overwriting.
5. **Ambiguous Smart Input ID/EN phrases**: inputs with time-only or date-only words inside a sentence (e.g. `"beli kopi jam 2 siang"`, `"rapat besok pagi"`) must extract `reminderAt`/`dueDate` accurately without stripping non-temporal title words or returning an empty title.

---

## File Structure Map (Phase 1)

| Path | Responsibility |
|---|---|
| `Cargo.toml` | Cargo workspace root (`crates/nyatat-core`, `src-tauri`) |
| `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `tailwind.config.ts` | React 19 + Vite + Tailwind + Vitest config |
| `src-tauri/tauri.conf.json`, `src-tauri/capabilities/*.json` | Tauri v2 window, Zero-Egress CSP, `useHttpsScheme: false`, tray, per-window capabilities |
| `crates/nyatat-core/src/error.rs` | `AppError` enum matching IPC error union |
| `crates/nyatat-core/src/models.rs` | Rust DTOs (`WorkspaceInfo`, `NoteDocument`, `TaskItem`, `SmartInputPreview`, `SearchHit`, etc.) |
| `crates/nyatat-core/src/fs_ops.rs` | `dunce` canonical path/symlink guard, Windows atomic write, filename sanitizer, `.nyatatignore` walker, `trash` delete |
| `crates/nyatat-core/src/parser.rs` | Raw YAML split/stitch, `serde_yaml_ng` round-trip, `[[links]]`, `- [ ]` inline task extractor, `plain_text` |
| `crates/nyatat-core/src/smart_input.rs` | Tier-1 deterministic ID+EN parser (`task` / `reminder` / `note`) |
| `crates/nyatat-core/src/db.rs` | SQLite WAL, `user_version` + corrupt auto-recovery, `ON CONFLICT DO UPDATE`, `page_tasks`, weighted FTS5, grace-window reminder init |
| `src-tauri/src/lib.rs`, `state.rs`, `reminder.rs` | AppState, `nyatat-asset` protocol, System Tray, 30s reminder ticker, `tracing` daily logs |
| `src-tauri/src/commands/{workspace,notes,tasks,search}.rs` | Phase 1 Tauri IPC commands |
| `src/types/ipc.ts`, `src/lib/tauri.ts`, `src/lib/sanitize.ts` | 1:1 TypeScript IPC types, typed wrappers, external URL & XSS-safe snippet helpers |
| `src/i18n/{id,en}.ts`, `src/styles/globals.css` | Bilingual UI copy & *Calm Precision v2* WCAG 2.2 AA design tokens |
| `src/stores/{workspaceStore,editorStore,taskStore}.ts` | Workspace/tabs/history, per-note write serializer, sequential task queue & undo |
| `src/components/layout/*`, `src/components/sidebar/*` | 3-pane AppShell, Browser Tabs + `← →`, SidePeekDrawer, ErrorBoundary, VirtualFileTree, MiniCalendar |
| `src/components/editor/*` | Tiptap v3 (`@tiptap/markdown`, DragHandle, Details, `NyatatImage`, SlashMenu, Smart Paste, FindReplace), Title blur-rename, PropertiesPanel |
| `src/components/views/*`, `src/components/capture/SmartInputModal.tsx` | VirtualTableView, KanbanBoard (`KeyboardSensor`), VirtualAllTasksView (`J/K/S/P/C/X` + Bulk Edit), DailyNoteView, SmartInputModal |

---

### Task 1: Git Init, Cargo Workspace, Tauri v2 + React 19 Scaffold & Security Config

**Files:**
- Create: `.gitignore`, `Cargo.toml`, `crates/nyatat-core/Cargo.toml`, `crates/nyatat-core/src/lib.rs`
- Create: `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/main.json`, `src-tauri/capabilities/quick-capture.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `tailwind.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`

**Interfaces:**
- Consumes: System `cargo 1.97.1`, `node v24.22.1`, `pnpm 12.23.0`
- Produces: Compilable Cargo workspace (`nyatat-core` + `src-tauri`) and Vitest/Vite React 19 shell with Zero-Egress CSP & per-window capabilities.

- [ ] **Step 1: Initialize git repo and write workspace manifests**
  Run `git init` in `d:\Coding\Nyatat` (create `.gitignore` ignoring `target/`, `node_modules/`, `dist/`, `.nyatat/`). Create root `Cargo.toml` (`members = ["crates/nyatat-core", "src-tauri"]`, `resolver = "2"`), `crates/nyatat-core/Cargo.toml` (with `rusqlite = { version = "0.43", features = ["bundled"] }`, `serde`, `serde_json`, `serde_yaml_ng = "0.10"`, `dunce = "1"`, `tempfile = "3"`, `ignore = "0.4"`, `sha2`, `hex`, `ulid`, `trash = "5"`, `thiserror = "2"`, `regex`, `chrono`), and `src-tauri/Cargo.toml` (with `tauri = { version = "2", features = ["tray-icon", "image-png"] }`, `tauri-plugin-dialog = "2"`, `tauri-plugin-notification = "2"`, `tauri-plugin-opener = "2"`, `tokio`, `tracing`, `tracing-appender`, `nyatat-core = { path = "../crates/nyatat-core" }`).
- [ ] **Step 2: Configure Tauri Zero-Egress CSP & Least-Privilege Capabilities**
  Write `src-tauri/tauri.conf.json` with `useHttpsScheme: false` on main window, `register_uri_scheme_protocol` support for `nyatat-asset`, and exact CSP:
  `default-src 'self'; script-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' nyatat-asset: http://nyatat-asset.localhost blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:`
  Create `src-tauri/capabilities/main.json` (`identifier: "main"`, `windows: ["main"]`) and `src-tauri/capabilities/quick-capture.json` (`identifier: "quick-capture"`, `windows: ["quick-capture"]`, restricted to minimal permissions).
- [ ] **Step 3: Scaffold Frontend (`package.json`, Vite, Tailwind, Vitest) & install deps**
  Create `package.json` with React 19, TypeScript strict, Tailwind CSS, Zustand, `lucide-react`, `@dnd-kit/core`, `@tanstack/react-virtual`, `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/markdown` (`^3.35.1`), `@tiptap/extension-drag-handle`, `@tiptap/extension-details`, `@tiptap/extension-task-list`, `@tiptap/extension-task-item`, `@tiptap/extension-table`, `@tiptap/extension-table-row`, `@tiptap/extension-table-cell`, `@tiptap/extension-table-header`, `@tiptap/extension-code-block-lowlight`, `lowlight`, `vitest`, `@testing-library/react`, `jsdom`. Run `pnpm install`.
- [ ] **Step 4: Verify workspace compiles and empty test runner works**
  Run: `cargo check --workspace` and `pnpm vitest run --passWithNoTests`
  Expected: Both exit with code `0` and zero dependency/peer-dependency resolution errors.
- [ ] **Step 5: Commit**
  `git add -A && git commit -m "chore: initialize Nyatat Cargo workspace, Tauri v2 CSP, and React 19 scaffold"`

---

### Task 2: `nyatat-core` — Error Model, Path/Symlink Guard (`dunce`), Windows Atomic Write & `.nyatatignore` Scanner

**Files:**
- Create: `crates/nyatat-core/src/error.rs`
- Create: `crates/nyatat-core/src/models.rs`
- Create: `crates/nyatat-core/src/fs_ops.rs`
- Modify: `crates/nyatat-core/src/lib.rs`

**Interfaces:**
- Produces:
  - `AppError` (serialized `{ code, message, ... }`) with all 13 spec variants (`WorkspaceNotOpen`, `InvalidPath`, `SymlinkEscape`, `IgnoredPath`, `FileTooLarge { max_bytes }`, `NotFound`, `ConflictDetected { disk_hash, disk_content }`, `InvalidLineTask`, `IoError`, `DbError`, `ParseError`, `AiError`, `NetworkBlocked`).
  - `normalize_lf_and_strip_bom(raw: &[u8]) -> Result<String, AppError>`
  - `sha256_hex(content: &str) -> String`
  - `resolve_safe_path(root: &Path, rel_path: &str, must_exist: bool) -> Result<PathBuf, AppError>`
  - `sanitize_filename_stem(title: &str) -> (String, bool)` (returns `(sanitized_stem, had_illegal_chars)`)
  - `atomic_write_lf(target: &Path, content: &str) -> Result<String, AppError>` (returns new SHA-256 hash)
  - `atomic_rename_file(old_abs: &Path, new_abs: &Path) -> Result<(), AppError>` (handles Windows case-only rename!)
  - `scan_workspace_tree(root: &Path) -> Result<Vec<FileTreeNode>, AppError>` (respects `.nyatatignore` via `ignore` crate, ignores `.git`, `.nyatat`, `assets`, dotfiles)
  - `trash_path(abs_path: &Path) -> Result<(), AppError>`

- [ ] **Step 1: Write failing unit tests in `crates/nyatat-core/src/fs_ops.rs`**
  Add `#[cfg(test)] mod tests` testing:
  - `test_rejects_path_traversal`: `"../../etc/passwd"` and `"..\\Windows\\win.ini"` -> `Err(AppError::InvalidPath(_))`.
  - `test_rejects_symlink_escape`: symlink inside workspace pointing to temp dir outside root -> `Err(AppError::SymlinkEscape(_))` (handle Windows symlink privilege gracefully if unprivileged by testing `resolve_safe_path` parent-escape logic).
  - `test_crlf_and_bom_normalization`: `b"\xEF\xBB\xBFhello\r\nworld"` -> `"hello\nworld"`, consistent `sha256_hex` (Review Focus #2).
  - `test_windows_illegal_filename_sanitization`: `sanitize_filename_stem("Meeting: Review Q4?")` -> `("Meeting - Review Q4", true)`; `"Normal Title"` -> `("Normal Title", false)`.
  - `test_case_only_rename_on_same_dir` (Review Focus #4): `atomic_rename_file` from `Plan.md` to `plan.md` succeeds without deleting the file, while renaming onto a distinct existing file returns `Err(AppError::IoError(_))`.
  - `test_nyatatignore_excludes_private_folder`: `.nyatatignore` containing `Private/` omits `Private/Secret.md` from `scan_workspace_tree`.
  - `test_file_size_cap_10mb`: `read_note_raw` rejects files `> 10 * 1024 * 1024` bytes with `AppError::FileTooLarge { max_bytes: 10_485_760 }`.
- [ ] **Step 2: Run tests to verify they fail**
  Run: `cargo test -p nyatat-core fs_ops`
  Expected: FAIL (`fs_ops` module not implemented).
- [ ] **Step 3: Implement `error.rs`, `models.rs`, and `fs_ops.rs`**
  Implement `AppError` with `thiserror::Error` and custom `serde::Serialize` matching Section 6.1 JSON tags (`code`, `message`, etc.). Implement `fs_ops.rs` using `dunce::canonicalize` for root/parent verification, `tempfile::NamedTempFile` + `sync_all()` + `persist()` with 5-attempt retry backoff (20–50 ms), and `ignore::WalkBuilder` for `.nyatatignore`.
- [ ] **Step 4: Run tests to verify they pass**
  Run: `cargo test -p nyatat-core fs_ops`
  Expected: PASS (all 7 tests green).
- [ ] **Step 5: Commit**
  `git add crates/nyatat-core && git commit -m "feat(core): add error model, path/symlink guard, atomic write, and .nyatatignore scanner"`

---

### Task 3: `nyatat-core` — Raw Frontmatter Preserver, Task/Link Parser & Tier-1 Smart Input Engine

**Files:**
- Create: `crates/nyatat-core/src/parser.rs`
- Create: `crates/nyatat-core/src/smart_input.rs`
- Modify: `crates/nyatat-core/src/lib.rs`

**Interfaces:**
- Consumes: `AppError`, `SmartInputPreview`, `TaskItem` from `error.rs` / `models.rs`
- Produces:
  - `ParsedNote { raw_frontmatter: Option<String>, frontmatter: serde_json::Map<String, serde_json::Value>, body_markdown: String, plain_text: String, title: String, icon: Option<String>, is_pinned: bool, properties: Vec<ParsedProperty>, tasks: Vec<ParsedInlineTask>, links: Vec<ParsedLink> }`
  - `parse_note_content(rel_path: &str, normalized_lf: &str) -> ParsedNote`
  - `stitch_doc_save(existing_raw_frontmatter: Option<&str>, new_body_markdown: &str) -> String`
  - `apply_frontmatter_patch(existing_raw: &str, patch: &serde_json::Map<String, serde_json::Value>) -> Result<String, AppError>` (uses `serde_yaml_ng` preserving foreign keys)
  - `flip_inline_task_line(normalized_lf: &str, line_index: usize) -> Result<(String, bool), AppError>` (verifies `- [ ]` / `- [x]` and outside fenced code blocks; returns `(new_content, is_done)`)
  - `rewrite_wikilinks_in_markdown(content: &str, old_stem: &str, old_rel: &str, new_target: &str) -> (String, usize)` (preserves `#heading` and `|alias`, ignores code blocks)
  - `parse_smart_input(input: &str, now_local: DateTime<Local>) -> SmartInputPreview`

- [ ] **Step 1: Write failing unit tests for `parser.rs` and `smart_input.rs`**
  Test in `parser.rs`:
  - `test_plain_file_stitch_never_injects_frontmatter`: `stitch_doc_save(None, "# Hello\n")` == `"# Hello\n"` (no `---`).
  - `test_raw_frontmatter_byte_identical_preservation`: file with YAML comments + `custom_agent_id: 99` + `aliases: [abc]` stitched with updated body keeps exact frontmatter bytes; `apply_frontmatter_patch` updating `status` keeps `custom_agent_id` and `aliases` intact.
  - `test_malformed_or_empty_yaml_graceful` (Review Focus #1): `"---\n: bad: [yaml\n---\nBody"` and `"---\n---\nBody"` do not panic and preserve body.
  - `test_extracts_wikilinks_and_inline_tasks_ignoring_code_blocks` (Review Focus #3): `- [ ] Pay @due(2026-12-01) @remind(2026-12-01T09:00) !high` outside ```` ``` ```` is extracted with exact `line_index`; `- [ ] fake` inside ```` ``` ```` is ignored. `flip_inline_task_line` on a non-task line returns `Err(AppError::InvalidLineTask(_))`.
  - `test_safe_rename_wikilink_rewrite`: `[[A|Alias#Bab1]]` -> `[[A-Baru|Alias#Bab1]]`, skipping ```` ```[[A]]``` ````.
  Test in `smart_input.rs`:
  - `test_smart_input_indonesian_reminder`: `"ingatkan bayar kos besok jam 09:00 !!! #keuangan"` -> `kind: Reminder`, `priority: High`, `tags: ["keuangan"]`, `reminder_at` tomorrow 09:00 local->UTC, clean `title: "Bayar kos"`.
  - `test_smart_input_english_task_and_folder`: `"Fix login bug !medium tomorrow @Work #dev"` -> `kind: Task`, `priority: Medium`, `target_folder: "Work"`, `due_date` tomorrow.
  - `test_smart_input_preserves_meaningful_title` (Review Focus #5): `"beli kopi jam 2 siang"` -> `kind: Reminder`, `title: "Beli kopi"` (not empty), `reminder_at` today/tomorrow 14:00.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat-core parser smart_input`
  Expected: FAIL.
- [ ] **Step 3: Implement `parser.rs` and `smart_input.rs`**
  Implement `parser.rs` (handling frontmatter boundary `---\n`, `serde_yaml_ng`, fenced-code-aware line scanning) and `smart_input.rs` (single-pass token recognizer for `r:`/`t:`/`n:`, `ingatkan`/`remind`/`alarm`, `jam HH:mm`/`pukul HH:mm`/`2pm`/`jam 2 siang`, `hari ini`/`besok`/`lusa`/`today`/`tomorrow`/`+Nd`/`YYYY-MM-DD`, `!`/`!!`/`!!!`, `#tag`, `@Folder`).
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test -p nyatat-core parser smart_input`
  Expected: PASS (all tests green).
- [ ] **Step 5: Commit**
  `git add crates/nyatat-core && git commit -m "feat(core): add raw-YAML parser, inline task/wikilink extractor, and Tier-1 Smart Input"`

---

### Task 4: `nyatat-core` — SQLite WAL Index (`rusqlite 0.43`), True UPSERT, Auto-Recovery & Weighted FTS5

**Files:**
- Create: `crates/nyatat-core/src/db.rs`
- Modify: `crates/nyatat-core/src/lib.rs`

**Interfaces:**
- Consumes: `ParsedNote`, `AppError`, `TaskItem`, `SearchHit`, `BacklinkItem`
- Produces:
  - `IndexDb::open_or_recover(db_path: &Path) -> Result<(Self, bool), AppError>` (returns `(db, was_recovered_from_corruption)`)
  - `IndexDb::upsert_page(&self, rel_path: &str, file_mtime_ms: i64, file_size: i64, content_hash: &str, parsed: &ParsedNote, is_initial_scan: bool) -> Result<String, AppError>`
  - `IndexDb::delete_page_by_rel_path(&self, rel_path: &str) -> Result<(), AppError>`
  - `IndexDb::get_indexed_mtimes(&self) -> Result<HashMap<String, (i64, i64)>, AppError>`
  - `IndexDb::list_folder_items(&self, folder_path: &str) -> Result<Vec<TaskItem>, AppError>`
  - `IndexDb::list_all_tasks(&self) -> Result<Vec<TaskItem>, AppError>`
  - `IndexDb::search_notes(&self, query: &str, tag: Option<&str>, status: Option<&str>, limit: usize) -> Result<Vec<SearchHit>, AppError>` (uses `\u{0001}` / `\u{0002}` delimiters and `bm25(pages_fts, 0.0, 10.0, 5.0, 1.0)`)
  - `IndexDb::pop_due_reminders(&self, now_utc: &str) -> Result<Vec<(String, String, String)>, AppError>`

- [ ] **Step 1: Write failing unit tests in `crates/nyatat-core/src/db.rs`**
  - `test_backlink_survives_repeated_saves` (Scenario #3): insert page `A`, insert page `B` linking `[[A]]`, re-upsert `A` 3 times -> `page_links.target_page_id` remains `A.id` (never `NULL`), even when `A` transitions from deterministic ID to ULID.
  - `test_xss_safe_fts5_delimiters_and_weighted_ranking` (Scenario #8): note with `<img src=x onerror=alert(1)>` returns `snippetTokens` with `highlight: true` around matched term and raw text without HTML injection; title match outranks body match.
  - `test_grace_window_prevents_old_reminder_spam_on_rebuild`: initial scan of a note with `reminder_at` 2 hours in the past sets `reminder_fired = 1`, so `pop_due_reminders` returns empty; a reminder 2 minutes in the past returns the due item once.
  - `test_corrupt_sqlite_auto_recovery` (Scenario #20): write garbage bytes to `index.db`, call `IndexDb::open_or_recover` -> quarantines corrupt file to `*.corrupt.*`, creates fresh DB with `was_recovered = true`.
  - `test_list_all_tasks_only_includes_pages_with_status_plus_inline`: plain note without `status` is excluded from `list_all_tasks`; note with `status: "Done"` has `is_done = true`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat-core db`
  Expected: FAIL.
- [ ] **Step 3: Implement `crates/nyatat-core/src/db.rs`**
  Implement WAL pragmas, `user_version = 1`, `quick_check(1)` quarantine recovery, full DDL from Section 5.1, `upsert_page` with `ON CONFLICT(id) DO UPDATE SET ...` and `UPDATE pages SET id = ?new WHERE id = ?old`, weighted `bm25`, and `pop_due_reminders`.
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test -p nyatat-core db`
  Expected: PASS (all 5 tests green).
- [ ] **Step 5: Commit**
  `git add crates/nyatat-core && git commit -m "feat(core): add SQLite WAL index, true UPSERT, corrupt auto-recovery, and weighted FTS5"`

---

### Task 5: `src-tauri` — AppState, Phase 1 IPC Commands, `nyatat-asset` Protocol, 30s Reminder Ticker & System Tray

**Files:**
- Create: `src-tauri/src/state.rs`
- Create: `src-tauri/src/reminder.rs`
- Create: `src-tauri/src/commands/mod.rs`
- Create: `src-tauri/src/commands/workspace.rs`
- Create: `src-tauri/src/commands/notes.rs`
- Create: `src-tauri/src/commands/tasks.rs`
- Create: `src-tauri/src/commands/search.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: `nyatat_core::{fs_ops, parser, smart_input, db, models, error}`
- Produces: Tauri `invoke_handler` registering `open_workspace`, `get_workspace_tree`, `rebuild_index`, `open_daily_note`, `migrate_incomplete_tasks`, `read_note`, `save_note`, `create_note`, `rename_note`, `rename_folder`, `delete_note`, `delete_folder`, `save_asset` (Raw IPC), `list_folder_items`, `list_all_tasks`, `toggle_inline_task`, `update_note_properties`, `parse_smart_input`, `smart_capture`, `search_notes`, `get_app_config`, `save_workspace_config`, `list_templates`. Also `nyatat-asset` custom URI protocol + 30s reminder ticker + System Tray + daily `tracing` log in `<OS Cache>/nyatat/logs/`.

- [ ] **Step 1: Write failing tests in `src-tauri/src/lib.rs` (or `commands/notes.rs`)**
  Test:
  - `test_asset_url_platform_formatting`: returns `http://nyatat-asset.localhost/abc.png` on Windows (`cfg(target_os = "windows")`) and `nyatat-asset://localhost/abc.png` on Unix.
  - `test_save_note_doc_mode_stitches_raw_frontmatter`: calling internal `save_note_impl` with `body_markdown: Some(...)` preserves original YAML frontmatter byte-for-byte.
  - `test_smart_capture_creates_task_md_in_tasks_folder`: `smart_capture_impl` with a `Task` preview writes `Tasks/<Title>.md` with `status: To Do` and indexes it in SQLite.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat`
  Expected: FAIL.
- [ ] **Step 3: Implement `state.rs`, `reminder.rs`, `commands/*.rs`, and `lib.rs`**
  - Initialize `tracing-appender` daily rolling logs (`<OS Cache>/nyatat/logs/`) with zero note-body/key logging.
  - Register `nyatat-asset` custom protocol serving ONLY canonicalized files inside `<active_workspace>/assets/` with `X-Content-Type-Options: nosniff`.
  - Implement non-blocking `open_workspace`: open `index.db` immediately, return `WorkspaceInfo { isIndexing: true }`, and run incremental `(mtime, size)` diff scan in `tokio::spawn_blocking` emitting `nyatat://index-progress` + `nyatat://tree-updated`.
  - Implement System Tray (`tray-icon` + `image-png`) with menu (`Buka Nyatat`, `Smart Input`, `Today`, `Keluar`), close-to-tray behavior when `minimizeToTray` is true, and 30s `reminder.rs` tokio ticker firing `NotificationExt` + `nyatat://reminder-due`.
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test --workspace && cargo clippy --workspace -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add src-tauri && git commit -m "feat(tauri): add Phase 1 IPC commands, nyatat-asset protocol, reminder ticker, and tray"`

---

### Task 6: Frontend Foundation — `Calm Precision v2` Tokens, i18n, Typed IPC, Stores (Write Serializer) & 3-Pane AppShell

**Files:**
- Create: `src/styles/globals.css`, `src/i18n/id.ts`, `src/i18n/en.ts`, `src/types/ipc.ts`, `src/lib/tauri.ts`, `src/lib/sanitize.ts`
- Create: `src/stores/workspaceStore.ts`, `src/stores/editorStore.ts`, `src/stores/taskStore.ts`
- Create: `src/components/layout/AppShell.tsx`, `src/components/layout/TopBar.tsx`, `src/components/layout/SidePeekDrawer.tsx`, `src/components/layout/ErrorBoundary.tsx`
- Create: `src/components/sidebar/Sidebar.tsx`, `src/components/sidebar/VirtualFileTree.tsx`, `src/components/sidebar/MiniCalendar.tsx`
- Modify: `src/App.tsx`, `src/main.tsx`

**Interfaces:**
- Consumes: Tauri Phase 1 commands & events
- Produces:
  - `editorStore` with per-`relPath` write serializer (`enqueueWrite(relPath, fn)` flushing pending 800 ms debounce before `update_note_properties`, updating `baseHash` synchronously).
  - `taskStore` with sequential per-file `toggleInlineTask` queue propagating `newContentHash` to all sibling rows + 4s Undo toast.
  - `workspaceStore` managing browser-style closable tabs + `Back / Forward` (`Alt+←` / `Alt+→`) history stack, theme (`light | dark | system`), and onboarding starter seeding (`Mulai di Sini.md` + 3 sample cards in `Tasks/`).

- [ ] **Step 1: Write failing Vitest unit tests (`src/stores/__tests__/writeSerializer.test.ts` & `src/lib/__tests__/sanitize.test.ts`)**
  - `test_per_note_write_serializer_prevents_property_race`: trigger debounced `saveNote` then immediately `updateProperties` on the same `relPath` -> verifies `saveNote` completes with `H1 -> H2` before `updateProperties` runs with `expectedHash = H2` (never `H1`).
  - `test_sequential_inline_task_hash_propagation`: rapid-click two inline tasks in the same `relPath` -> second call receives `newContentHash` returned by the first call.
  - `test_external_url_whitelist_blocks_javascript`: `isSafeExternalUrl("javascript:alert(1)") === false`, `isSafeExternalUrl("https://notion.com") === true`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/stores/__tests__/writeSerializer.test.ts src/lib/__tests__/sanitize.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement CSS tokens, i18n, IPC bridge, stores, AppShell, VirtualFileTree & MiniCalendar**
  - `globals.css`: Warm Editorial Light (`#FFFFFF`, `#F7F6F3`, `#1C1917`, `#78716C`, Warm Terracotta `#C2410C`), Linear Neutral Dark (`#0D0E11`, `#13151A`, `#1B1E26`, `#EDEEF0`, `#8A8F98`), `tabular-nums`, `:focus-visible`, `prefers-reduced-motion`, zero `backdrop-filter: blur()` on scroll containers.
  - Wrap Sidebar, Main Canvas, and SidePeekDrawer in `ErrorBoundary` components.
  - Use `@tanstack/react-virtual` in `VirtualFileTree`.
- [ ] **Step 4: Run tests to verify pass**
  Run: `pnpm vitest run`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(ui): add Calm Precision v2 tokens, write-serialized stores, 3-pane AppShell, and virtual tree"`

---

### Task 7: Notion-Grade Block Editor — Tiptap v3 (`@tiptap/markdown`), Drag Handle, Details, `NyatatImage`, Smart Paste & Find/Replace

**Files:**
- Create: `src/lib/markdown.ts`
- Create: `src/components/editor/TiptapEditor.tsx`
- Create: `src/components/editor/SlashMenu.tsx`
- Create: `src/components/editor/FindReplaceBar.tsx`
- Create: `src/components/editor/PropertiesPanel.tsx`
- Create: `src/components/editor/PageHeader.tsx`

**Interfaces:**
- Consumes: `editorStore`, `workspaceStore`, `tauri.ts` (`rename_note`, `update_note_properties`, `save_asset`)
- Produces: Notion-style block editor with `@tiptap/markdown` (`^3.35.1`), `@tiptap/extension-drag-handle` (`⋮⋮` drag + *Turn Into* / *Duplicate* / *Delete* menu), `@tiptap/extension-details` (`<details><summary>`), custom `NyatatImage` node (portable `markdownSrc` -> platform `nyatat-asset` URL), Slash Menu (`/`), URL-on-selection Smart Paste (`[text](url)`), in-note Find & Replace (`Ctrl+F`/`Ctrl+H`), PageHeader (emoji icon + title triggering `rename_note` on `blur`/`Enter` only), and compact 1-row expandable `PropertiesPanel`.

- [ ] **Step 1: Write failing Vitest tests (`src/lib/__tests__/markdown.test.ts`)**
  - `test_markdown_roundtrip_idempotency`: parse and serialize a document with Headings, Details `<details><summary>`, TaskList `- [ ]`, Table, and Code Block twice -> second output equals first output.
  - `test_nyatat_image_keeps_portable_markdown_src`: node with `markdownSrc: "../assets/abc.png"` renders `<img>` with platform `nyatat-asset` URL while `renderMarkdown` outputs `![alt](../assets/abc.png)`.
  - `test_url_smart_paste_wraps_selected_text`: pasting `"https://example.com"` with `"docs"` selected produces `[docs](https://example.com)` (and rejects `javascript:` URLs).
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/lib/__tests__/markdown.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `markdown.ts` and editor components**
  Wire `TiptapEditor` with `editorStore` auto-save (800 ms debounce + `onCloseRequested` flush), `FindReplaceBar`, `SlashMenu`, `PageHeader` (`blur`/`Enter` rename), and `PropertiesPanel`.
- [ ] **Step 4: Run tests to verify pass**
  Run: `pnpm vitest run src/lib/__tests__/markdown.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(editor): add Tiptap v3 block editor with drag handle, toggle details, NyatatImage, and Find/Replace"`

---

### Task 8: Combined Task System — Virtualized Folder Views (`List | Table | Kanban`), `All Tasks` & `Today` Daily Note

**Files:**
- Create: `src/components/views/FolderViewContainer.tsx`
- Create: `src/components/views/VirtualTableView.tsx`
- Create: `src/components/views/KanbanBoard.tsx`
- Create: `src/components/views/VirtualAllTasksView.tsx`
- Create: `src/components/views/DailyNoteView.tsx`

**Interfaces:**
- Consumes: `taskStore`, `workspaceStore`, `SidePeekDrawer`, `tauri.ts` (`list_folder_items`, `list_all_tasks`, `toggle_inline_task`, `update_note_properties`, `open_daily_note`, `migrate_incomplete_tasks`)
- Produces:
  - Folder Views (`List | Table | Kanban` persisted in `.nyatat/workspace.json`), Kanban with `@dnd-kit/core` (`PointerSensor` + `KeyboardSensor`) and collapsible `"No Status"` column.
  - `VirtualAllTasksView` grouped into `Overdue`, `Today`, `Upcoming`, `No Date`, `Completed` (collapsed), with single-key shortcuts (`C`, `J/K`, `S`, `P`, `X`) scoped strictly when focus is outside text inputs/editors, plus floating Bulk Edit bar + 4s Undo toast.
  - `DailyNoteView` with 1-click `"Pindahkan task belum selesai dari kemarin"` and `Templates/` picker on `+ New`.

- [ ] **Step 1: Write failing Vitest tests (`src/components/views/__tests__/tasksView.test.ts`)**
  - `test_single_key_shortcuts_disabled_when_typing_in_input`: pressing `j`, `k`, `s`, `c` while an `<input>` or `[contenteditable="true"]` has focus does NOT trigger task shortcuts.
  - `test_kanban_groups_unassigned_notes_into_no_status`: notes without `status` appear under `"No Status"`; dropping into `"In Progress"` calls `update_note_properties` with `{ status: "In Progress" }`.
  - `test_bulk_select_and_undo_restores_previous_state`: selecting 2 tasks with `X`, marking Done, and clicking `Undo` restores their prior status.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/views/__tests__/tasksView.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement Folder Views, KanbanBoard, VirtualAllTasksView & DailyNoteView**
  Use `@tanstack/react-virtual` for `VirtualTableView` and `VirtualAllTasksView`, Linear geometric status rings & 3-bar priority icons, and `SidePeekDrawer` (`480px`) on card/row click.
- [ ] **Step 4: Run tests to verify pass**
  Run: `pnpm vitest run src/components/views/__tests__/tasksView.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(tasks): add virtualized Folder Views, Kanban DnD, All Tasks shortcuts, and Daily Notes"`

---

### Task 9: Smart Input Tier-1 Modal, `onCloseRequested` Flush & Phase 1 Quality Gate

**Files:**
- Create: `src/components/capture/SmartInputModal.tsx`
- Modify: `src/App.tsx` (wire `Ctrl+Shift+Space` Smart Input modal + `getCurrentWindow().onCloseRequested` flush)

**Interfaces:**
- Consumes: `tauri.ts` (`parse_smart_input`, `smart_capture`), `editorStore.flushPendingSave()`, `workspaceStore`
- Produces: In-app Smart Input modal with real-time Tier-1 Live Preview Chips (clickable overrides for `kind`, `dueDate`/`reminderAt`, `priority`, `targetFolder`) and verified safe-shutdown flush.

- [ ] **Step 1: Write failing Vitest test (`src/components/capture/__tests__/SmartInputModal.test.tsx`)**
  - `test_smart_input_renders_clickable_preview_chips_and_submits`: typing `"ingatkan bayar kos besok jam 09:00 !!! #keuangan"` calls `parse_smart_input`, renders `Reminder`, `High`, `#keuangan` chips, allows toggling kind to `Task`, and submits via `smart_capture`.
  - `test_on_close_requested_flushes_dirty_editor`: simulates `onCloseRequested` while `editorStore.isDirty === true` -> verifies `event.preventDefault()` is called, `flushPendingSave()` finishes, and window hides/destroys cleanly.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/capture/__tests__/SmartInputModal.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `SmartInputModal.tsx` and wire `onCloseRequested` in `App.tsx`**
- [ ] **Step 4: Run full Phase 1 Verification Gate**
  Run:
  - `cargo test --workspace`
  - `cargo clippy --workspace -- -D warnings`
  - `pnpm vitest run`
  - `pnpm run build`
  - `pnpm tauri build --debug`
  Expected: All Rust tests, Clippy, Vitest, Vite build, and Tauri debug bundle succeed with zero errors/warnings.
- [ ] **Step 5: Commit**
  `git add src src-tauri && git commit -m "feat(phase-1): add Smart Input Tier-1 modal, safe-shutdown flush, and pass Phase 1 gate"`

---

## Self-Review Checklist
- **Spec coverage:** Every Phase 1 deliverable in Section 9 of `2026-11-30-nyatat-design.md` (Cargo workspace, BYOF guards, Zero-Egress CSP, `nyatat-asset`, SQLite WAL + corrupt auto-recovery, virtualized Tree/Table/AllTasks, Tiptap v3 + DragHandle + Details + `NyatatImage` + Smart Paste + Find/Replace, Folder Views + Kanban KeyboardSensor + SidePeek, `All Tasks` + shortcuts + Bulk Edit, `Today` + Mini Calendar + `Templates/`, Smart Input Tier 1 + Desktop Reminder + Tray, Browser Tabs, *Calm Precision v2* + WCAG 2.2 AA + ErrorBoundary + `tracing` + `i18n`, `onCloseRequested` flush) maps directly to Tasks 1–9. (Phase 2 BYOK AI/Snapshots/Wiki-links and Phase 3 Watcher/Notion ZIP Importer/Quick Capture/MCP will get their own dedicated plans after Phase 1 ships as a working daily driver.)
- **Type consistency:** `AppError`, `NoteDocument`, `SaveNoteResult`, `TaskItem`, `ToggleTaskResult`, `SmartInputPreview`, and `SearchHit` match Section 6 of the spec 1:1 across Rust and TypeScript.
- **Review Focus coverage:** All 5 failure modes have explicit failing tests in Tasks 2, 3, and 4.
