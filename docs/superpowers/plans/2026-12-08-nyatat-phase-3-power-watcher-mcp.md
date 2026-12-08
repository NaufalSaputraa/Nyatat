# Nyatat Phase 3 (Power Features, Migration, Watcher & MCP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete Nyatat's power-user & ecosystem layer — live filesystem watcher with hash-aware self-write suppression & `ExternalConflictBanner`, 1-Click Notion ZIP Importer, read-write `nyatat-mcp` stdio server sharing `nyatat-core`, offline KaTeX Math + Callouts + Mini-TOC + Split View + Print PDF, Lazy Global Quick Capture (`Ctrl+Alt+N`), and Diagnostics & Health Panel.

**Architecture:** Add `crates/nyatat-core/src/importer.rs` (`zip` + `csv`) and binary crate `crates/nyatat-mcp` (stdio JSON-RPC 2.0 sharing `nyatat-core` WAL/atomic I/O). Extend `src-tauri` with `watcher.rs` (`notify 9` + `notify-debouncer-mini 0.8`), `quick_capture.rs` (`tauri-plugin-global-shortcut 2` + lazy `quick-capture` window bound by `capabilities/quick-capture.json`), and diagnostics/import commands. Extend Vite (`vite.config.ts` multi-page `index.html` + `quick-capture.html`) and React 19 with `ExternalConflictBanner`, `NotionImportModal`, `DiagnosticsModal`, `MiniTOC`, Split View, `print.css`, Callout & KaTeX Tiptap nodes, and `quick-capture.tsx`.

**Tech Stack:** Existing Phase 1+2 stack + Rust crates `notify = "9"`, `notify-debouncer-mini = "0.8"`, `zip = "2"`, `csv = "1"`, `tauri-plugin-global-shortcut = "2"` + Frontend `@tiptap/extension-mathematics` (`^3.35.1`), `katex`, `@types/katex`.

**Spec:** [2026-11-30-nyatat-design.md](file:///d:/Coding/Nyatat/docs/superpowers/specs/2026-11-30-nyatat-design.md)

## Global Constraints

- **Zero-Egress WebView CSP unchanged:** `default-src 'self'; script-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' nyatat-asset: http://nyatat-asset.localhost blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:`. KaTeX CSS & fonts MUST be bundled locally via Vite (never loaded from CDNs).
- **Least-privilege `quick-capture` window:** `src-tauri/capabilities/quick-capture.json` (`windows: ["quick-capture"]`) MUST ONLY permit invoking `parse_smart_input`, `smart_capture`, `ai_parse_smart_input`, and `get_workspace_tree` (never reading/deleting arbitrary notes or mutating AI config/keys).
- **Zip-slip & zip-bomb safety (`importer.rs`):** Reject/skip archive entries with `..`, leading `/`, or Windows drive prefixes, enforce `10 MB` (`10_485_760`) cap per `.md`, `50 MB` (`52_428_800`) cap per binary asset, and `500 MB` total uncompressed extraction cap before writing to disk.
- **Watcher self-write suppression:** Nyatat writes (`save_note`, `create_note`, `rename_note`, `delete_note`, `toggle_inline_task`, `update_note_properties`, `convert_to_task`, `restore_snapshot`, `smart_capture`) record `(rel_path, content_hash, expires_at)` in `WorkspaceState`. `watcher.rs` marks matching FS events as `source: "self"`, whereas any external change with a different hash emits `source: "external"`, and `.nyatatignore` / dotfiles / `assets/` are skipped.
- **`nyatat-mcp` safety & concurrency:** Strictly obeys `dunce` canonical/symlink escape guard, `.nyatatignore` exclusion (`IGNORED_PATH` on read/update, excluded from search/list), atomic LF writes, and SQLite WAL (`busy_timeout = 5000`, zero `SQLITE_BUSY` under concurrent desktop + MCP access).
- **UI & Security:** Zero `dangerouslySetInnerHTML`, zero `backdrop-filter: blur()` on scroll containers, WCAG 2.2 AA contrast (`--accent`/`--accent-fg`, `--accent-hover`), `:focus-visible` rings, `prefers-reduced-motion`, and clean `@media print` (`print.css`).

## Review Focus

1. **Zip-slip & oversized zip bomb in Notion ZIP Importer:** Malicious archive entries (`../../evil.md`, `C:\evil.txt`, or >10 MB `.md` / >50 MB asset) must be skipped/rejected cleanly with warnings or `FILE_TOO_LARGE`/`INVALID_PATH` without writing outside target folder.
2. **Self-write suppression expiry & rapid external edit after Nyatat save:** A Nyatat save marks exact `(rel_path, hash)` as `source: "self"`, whereas a subsequent external edit modifying the hash within the suppression window MUST emit `source: "external"` (hash-aware suppression, not blind time-only suppression).
3. **Concurrent SQLite WAL access (`nyatat-mcp` + desktop `IndexDb`):** Parallel writes/reads from two separate `IndexDb` connections on the same `index.db` must succeed without `SQLITE_BUSY` or lost backlinks (Scenario #12).
4. **Callout & KaTeX Markdown round-trip inside/outside code blocks:** `> [!WARNING]\n> Body` and `$E = mc^2$` / `$$\sum_{i=1}^n x_i$$` must be 2× `@tiptap/markdown` idempotent alongside Headings/Details/TaskList/Table/Code/Image/WikiLink (full Scenario #13), while `$100` prose prices and code blocks stay literal.
5. **Least-privilege `quick-capture` window isolation & lazy lifecycle:** Pressing `Escape` or submitting in `quick-capture` hides/closes the lazy window without quitting the main app/tray, and `quick-capture.json` never grants `dialog`, `opener`, or note-read/delete capabilities.

---

## File Structure Map (Phase 3)

| Path | Responsibility |
|---|---|
| `Cargo.toml`, `crates/nyatat-core/Cargo.toml`, `src-tauri/Cargo.toml`, `package.json` | Add `crates/nyatat-mcp` member, `zip`, `csv`, `notify`, `notify-debouncer-mini`, `tauri-plugin-global-shortcut`, `@tiptap/extension-mathematics`, `katex` |
| `crates/nyatat-core/src/models.rs`, `crates/nyatat-core/src/importer.rs` | `ImportSummary` DTO + 1-Click Notion ZIP Importer (UUID strip, CSV->MD, assets, links, zip-slip/cap guards) |
| `crates/nyatat-mcp/Cargo.toml`, `crates/nyatat-mcp/src/main.rs` | Stdio JSON-RPC 2.0 MCP server sharing `nyatat-core` (7 read-write tools + `.nyatatignore` + symlink guard) |
| `src-tauri/src/watcher.rs`, `src-tauri/src/quick_capture.rs` | `notify-debouncer-mini` 300 ms watcher + self-write suppression; `Ctrl+Alt+N` global shortcut & lazy `quick-capture` window |
| `src-tauri/src/commands/{snapshots,workspace}.rs`, `src-tauri/src/lib.rs`, `capabilities/quick-capture.json` | `import_notion_zip`, `get_health_diagnostics`, `export_diagnostics_bundle`, plugin registration, least-privilege capabilities |
| `vite.config.ts`, `quick-capture.html`, `src/quick-capture.tsx` | Multi-entry Vite build & standalone Quick Capture React root |
| `src/components/banners/ExternalConflictBanner.tsx`, `src/components/modals/{NotionImportModal,DiagnosticsModal}.tsx` | External edit conflict / deleted-on-disk banner, Notion ZIP import modal, Health Diagnostics modal |
| `src/lib/markdown.ts`, `src/components/editor/{MiniTOC,TiptapEditor}.tsx` | `NyatatCallout` (`> [!NOTE|TIP|WARNING]`), offline KaTeX Math, `MiniTOC` outline |
| `src/components/layout/AppShell.tsx`, `src/stores/workspaceStore.ts`, `src/styles/print.css` | Split View (dual pane), Export PDF (`Ctrl+P` + `print.css`), `nyatat://file-changed` / `file-deleted` listeners |

---

### Task 1: `nyatat-core` — 1-Click Notion ZIP Importer (`importer.rs`)

**Files:**
- Modify: `crates/nyatat-core/Cargo.toml` (add `zip = "2"`, `csv = "1"`), `crates/nyatat-core/src/models.rs`, `crates/nyatat-core/src/lib.rs`
- Create: `crates/nyatat-core/src/importer.rs`

**Interfaces:**
- Consumes: `AppError`, `fs_ops::{resolve_safe_path, sanitize_filename_stem, atomic_write_lf, atomic_write_bytes, sha256_hex}`, `parser::rewrite_wikilinks_in_markdown`, `db::IndexDb`
- Produces:
  - `ImportSummary { imported_pages: usize, imported_databases: usize, imported_assets: usize, rewritten_links: usize, warnings: Vec<String> }` (`#[serde(rename_all = "camelCase")]`)
  - `strip_notion_uuid_suffix(stem: &str) -> String` (strips trailing ` <32-hex-chars>` from Notion folder/file names)
  - `import_notion_zip(zip_path: &Path, workspace_root: &Path, target_folder: &str, db: &IndexDb) -> Result<ImportSummary, AppError>`

- [ ] **Step 1: Write failing unit tests in `crates/nyatat-core/src/importer.rs`**
  - `test_notion_zip_import_strips_uuids_converts_csv_and_rewrites_links` (Scenario #19): builds an in-memory/temp `.zip` containing `Project Overview 1234567890abcdef1234567890abcdef.md` (linking `[Tasks](Tasks%20abcdef1234567890abcdef1234567890ab.csv)` and `![shot](shot%2000112233445566778899aabbccddeeff.png)`), `Tasks abcdef1234567890abcdef1234567890ab.csv` (`Name,Status,Due\nShip v1,To Do,2026-12-20`), and a PNG asset -> verifies clean filenames without UUIDs, CSV rows converted to `.md` with YAML frontmatter, asset saved in `assets/<hash16>.png` with dynamic relative path, internal links rewritten to `[[...]]`, and `ImportSummary` counts accurate.
  - `test_notion_zip_rejects_zip_slip_and_oversized_entries` (Review Focus #1): zip entry `../../evil.md` is skipped with a warning and NEVER written outside `workspace_root`; entry exceeding `10 MB` cap is skipped/warned safely.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat-core importer`
  Expected: FAIL.
- [ ] **Step 3: Implement `importer.rs` and `ImportSummary` in `models.rs`**
  Validate every zip entry (`enclosed_name()` + reject `..`/absolute/drive prefixes), enforce `10 MB` `.md` / `50 MB` asset / `500 MB` total extraction caps, strip 32-hex Notion UUIDs, convert CSV databases to folder `.md` notes with YAML frontmatter, copy media to `assets/<sha256_16>.<ext>`, rewrite relative links to `[[Wiki-links]]` / asset paths, and upsert into `IndexDb` in batch.
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test -p nyatat-core && cargo clippy -p nyatat-core --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add crates/nyatat-core && git commit -m "feat(core): add 1-Click Notion ZIP importer with zip-slip and size-cap guards"`

---

### Task 2: `crates/nyatat-mcp` — Read-Write Stdio JSON-RPC 2.0 MCP Server

**Files:**
- Modify: `Cargo.toml` (add `"crates/nyatat-mcp"` to `members`)
- Create: `crates/nyatat-mcp/Cargo.toml`, `crates/nyatat-mcp/src/main.rs`

**Interfaces:**
- Consumes: `nyatat_core::{db::IndexDb, fs_ops::*, parser::*, error::AppError}`
- Produces:
  - CLI/Env/Fallback workspace resolver: `--workspace <path>` -> `NYATAT_WORKSPACE` -> `<OS Config Dir>/nyatat/app.json` (`lastWorkspace`)
  - Stdio JSON-RPC 2.0 MCP server (`initialize`, `tools/list`, `tools/call`) exposing 7 tools:
    `search_notes`, `read_note`, `create_note`, `update_note`, `list_tasks`, `update_task_status`, `toggle_inline_task`
  - Every tool enforces `resolve_safe_path`, `is_ignored_path` (`.nyatatignore` -> `IGNORED_PATH`), `atomic_write_lf`, and `IndexDb::upsert_page`.

- [ ] **Step 1: Write failing unit/integration tests in `crates/nyatat-mcp/src/main.rs`**
  - `test_mcp_tools_respect_nyatatignore_and_symlink_escape`: `read_note` / `update_note` on `.nyatatignore`-matched path returns `IGNORED_PATH`; `search_notes` omits ignored notes.
  - `test_mcp_concurrent_wal_with_second_connection` (Review Focus #3, Scenario #12): two concurrent `IndexDb` instances on the same `index.db` execute parallel `create_note` / `update_note` / `search_notes` calls without `SQLITE_BUSY`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat-mcp`
  Expected: FAIL.
- [ ] **Step 3: Implement `crates/nyatat-mcp/Cargo.toml` and `src/main.rs`**
  Implement line-delimited JSON-RPC 2.0 stdio loop, MCP `initialize`/`tools/list`/`tools/call`, and all 7 tool handlers sharing `nyatat-core`.
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add Cargo.toml crates/nyatat-mcp && git commit -m "feat(mcp): add read-write nyatat-mcp stdio server sharing nyatat-core"`

---

### Task 3: `src-tauri` — Live Filesystem Watcher (`watcher.rs`), `import_notion_zip` & Diagnostics IPC

**Files:**
- Modify: `src-tauri/Cargo.toml` (add `notify = "9"`, `notify-debouncer-mini = "0.8"`)
- Create: `src-tauri/src/watcher.rs`
- Modify: `src-tauri/src/{state.rs,lib.rs}`, `src-tauri/src/commands/{snapshots.rs,workspace.rs,notes.rs,tasks.rs}`

**Interfaces:**
- Consumes: `notify 9`, `notify-debouncer-mini 0.8` (`DebouncedEventBatch::{Events, Rescan}`), `nyatat_core::{importer, db::IndexDb, fs_ops::is_ignored_path}`
- Produces:
  - `WorkspaceState::record_self_write(rel_path, content_hash)` (records `(rel_path, hash, Instant::now() + 2s)` in `self_writes` map on every Nyatat write/rename/delete)
  - `watcher.rs`: 300 ms debouncer checking `.nyatatignore` & matching `(rel_path, disk_hash)` against `self_writes`: emits `nyatat://file-changed` (`{ relPath, newHash, source: "self" | "external" }`), `nyatat://file-deleted` (`{ relPath }`), and `nyatat://tree-updated`.
  - IPC commands registered in `lib.rs`: `import_notion_zip(zip_path, target_folder) -> ImportSummary`, `get_health_diagnostics() -> HealthDiagnostics`, `export_diagnostics_bundle(dest_path) -> ()` (sanitized logs + DB/snapshot stats, zero note content or API keys).

- [ ] **Step 1: Write failing tests in `src-tauri/src/watcher.rs` and `commands/workspace.rs`**
  - `test_self_write_suppression_is_hash_aware` (Review Focus #2, Scenario #10): recording `(rel_path, H1)` marks `H1` as `source: "self"`, whereas a different disk hash `H2` within the 2s window classifies as `source: "external"`.
  - `test_get_health_diagnostics_reports_fts_latency_and_sizes`: returns `HealthDiagnostics` with `total_pages`, `total_tasks`, `index_size_bytes`, `snapshot_size_bytes`, `fts_latency_ms`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat watcher diagnostics`
  Expected: FAIL.
- [ ] **Step 3: Implement `watcher.rs`, `self_writes` tracking across write commands, `import_notion_zip`, and `get_health_diagnostics`**
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add src-tauri && git commit -m "feat(tauri): add 300ms FS watcher with hash-aware self-write suppression, Notion import, and diagnostics"`

---

### Task 4: `src-tauri` & Vite Multi-Entry — Lazy Global Quick Capture (`Ctrl+Alt+N`)

**Files:**
- Modify: `src-tauri/Cargo.toml` (add `tauri-plugin-global-shortcut = "2"`), `src-tauri/capabilities/quick-capture.json`, `src-tauri/src/lib.rs`
- Create: `src-tauri/src/quick_capture.rs`, `quick-capture.html`, `src/quick-capture.tsx`
- Modify: `vite.config.ts` (multi-entry `main: "index.html"`, `quickCapture: "quick-capture.html"`), `package.json` (if `@tauri-apps/plugin-global-shortcut` needed, though shortcut registers in Rust)

**Interfaces:**
- Produces:
  - `quick_capture.rs`: registers `Ctrl+Alt+N` (`Cmd+Opt+N` on macOS) via `tauri-plugin-global-shortcut`, lazily creates/focuses `quick-capture` `WebviewWindow` (`560x360`, centered, alwaysOnTop) and emits `nyatat://quick-capture-open` (also wired to Tray `"Smart Input"`).
  - `quick-capture.html` + `src/quick-capture.tsx`: lightweight standalone React entry rendering `SmartInputModal` in embedded window mode (`Escape` or submit hides/closes the `quick-capture` window without quitting main app/tray).
  - `src-tauri/capabilities/quick-capture.json`: strictly scoped to `core:default` + window hide/close for `["quick-capture"]` (verified: no `dialog`, `opener`, `notification`, or note-read/delete permissions).

- [ ] **Step 1: Write failing Rust & Vitest tests (`quick_capture.rs` & `src/components/capture/__tests__/QuickCaptureWindow.test.tsx`)**
  - `test_quick_capture_capability_is_least_privilege` (Review Focus #5): asserts `capabilities/quick-capture.json` targets `["quick-capture"]` and omits `dialog:default` / `opener:default`.
  - `test_quick_capture_root_submits_and_hides_window`: rendering `QuickCaptureApp`, typing a reminder, submitting calls `smartCapture` and hides/closes the current window cleanly.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat quick_capture` and `pnpm vitest run src/components/capture/__tests__/QuickCaptureWindow.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `quick_capture.rs`, `quick-capture.html`, `src/quick-capture.tsx`, and multi-entry `vite.config.ts`**
- [ ] **Step 4: Run tests, clippy, and Vite multi-entry build**
  Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && pnpm vitest run && pnpm run build`
  Expected: PASS (`dist/index.html` and `dist/quick-capture.html` built).
- [ ] **Step 5: Commit**
  `git add src-tauri vite.config.ts quick-capture.html src/quick-capture.tsx src/components/capture/__tests__/QuickCaptureWindow.test.tsx && git commit -m "feat(quick-capture): add Ctrl+Alt+N global shortcut and lazy least-privilege Quick Capture window"`

---

### Task 5: Frontend — `ExternalConflictBanner`, `NotionImportModal` & `DiagnosticsModal`

**Files:**
- Modify: `src/types/ipc.ts`, `src/lib/tauri.ts`, `src/i18n/{id,en}.ts`, `src/stores/editorStore.ts`, `src/components/layout/{AppShell,TopBar}.tsx`
- Create: `src/components/banners/ExternalConflictBanner.tsx`, `src/components/modals/{NotionImportModal,DiagnosticsModal}.tsx`
- Create: `src/components/modals/__tests__/phase3ModalsAndBanner.test.tsx`

**Interfaces:**
- Consumes: `onFileChanged`, `onFileDeleted`, `importNotionZip`, `getHealthDiagnostics`, `exportDiagnosticsBundle`, `editorStore.{reloadNoteFromDisk, saveNowWithReason}`
- Produces:
  - `AppShell` subscribes to `nyatat://file-changed` (if `source === "external"` and `!isDirty` -> auto-reload via `reloadNoteFromDisk`; if `isDirty` -> set external conflict state on session) and `nyatat://file-deleted` (marks session `deletedOnDisk: true`).
  - `ExternalConflictBanner`: renders Reload from Disk / Keep Mine (takes `pre_conflict` snapshot + overwrites) / Save as Copy, or Deleted-on-Disk banner.
  - `NotionImportModal`: pick `.zip` via `dialog.open`, target folder input, triggers `importNotionZip`, displays `ImportSummary` (`importedPages`, `importedDatabases`, `importedAssets`, `rewrittenLinks`, `warnings`), refreshes tree & tasks.
  - `DiagnosticsModal`: displays `HealthDiagnostics` (`totalPages`, `totalTasks`, `indexSizeBytes`, `snapshotSizeBytes`, `ftsLatencyMs`, `lastErrors`) + 1-click sanitized bundle export.

- [ ] **Step 1: Write failing Vitest tests in `src/components/modals/__tests__/phase3ModalsAndBanner.test.tsx`**
  - `test_external_file_change_auto_reloads_clean_and_banners_dirty`: simulates `nyatat://file-changed` (`source: "external"`) -> clean session auto-reloads; dirty session surfaces `ExternalConflictBanner` without clobbering edits.
  - `test_notion_import_modal_runs_import_and_renders_summary`: submits zip path + target folder, calls `importNotionZip`, renders `ImportSummary` counts and refreshes tree.
  - `test_diagnostics_modal_displays_health_metrics`: loads `getHealthDiagnostics` and displays FTS latency & counts.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/modals/__tests__/phase3ModalsAndBanner.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `ExternalConflictBanner.tsx`, `NotionImportModal.tsx`, `DiagnosticsModal.tsx`, and wire into `AppShell`/`TopBar`/`editorStore`**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(ui): add ExternalConflictBanner, NotionImportModal, and DiagnosticsModal"`

---

### Task 6: Frontend — `NyatatCallout` & Offline KaTeX Math (`@tiptap/extension-mathematics`)

**Files:**
- Modify: `package.json` (install `@tiptap/extension-mathematics@^3.35.1`, `katex`, `@types/katex`), `src/lib/markdown.ts`, `src/components/editor/{SlashMenu,TiptapEditor}.tsx`, `src/styles/globals.css`, `src/lib/__tests__/markdown.test.ts`

**Interfaces:**
- Produces:
  - `NyatatCallout` Tiptap node (`calloutType: "NOTE" | "TIP" | "WARNING" | "IMPORTANT" | "CAUTION"`) parsing & serializing `> [!TYPE]\n> ...` blocks cleanly.
  - Offline KaTeX Math (`Mathematics` extension + bundled `katex/dist/katex.min.css`) supporting `$...$` inline and `$$...$$` display math while leaving `$100` prose prices and fenced code blocks untouched.
  - Slash Menu entries for Callout & Math Block.

- [ ] **Step 1: Write failing Vitest test in `src/lib/__tests__/markdown.test.ts`**
  - `test_callout_and_katex_roundtrip_and_prose_dollar_safety` (Review Focus #4, Scenario #13): parses & serializes `> [!WARNING]\n> Watch out`, `$E = mc^2$`, `$$\n\\sum_{i=1}^n x_i\n$$`, and `"Price is $100 and $200"` twice -> 2× idempotent, `$100` prose stays plain text, and full Scenario #13 combined doc (Heading, Details, Callout, Code, Table, TaskList, KaTeX, NyatatImage, WikiLink) is 2× idempotent.
- [ ] **Step 2: Run test to verify failure**
  Run: `pnpm vitest run src/lib/__tests__/markdown.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Install `katex` / `@tiptap/extension-mathematics` and implement `NyatatCallout`, KaTeX config, `SlashMenu` items, and CSS**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add package.json pnpm-lock.yaml src && git commit -m "feat(editor): add NyatatCallout and offline KaTeX math support"`

---

### Task 7: Frontend — `MiniTOC`, Split View (Dual Pane) & Export PDF (`print.css`)

**Files:**
- Create: `src/components/editor/MiniTOC.tsx`, `src/styles/print.css`, `src/components/editor/__tests__/powerEditorFeatures.test.tsx`
- Modify: `src/stores/workspaceStore.ts`, `src/components/layout/{AppShell,TopBar}.tsx`, `src/components/editor/TiptapEditor.tsx`, `src/main.tsx`, `src/i18n/{id,en}.ts`

**Interfaces:**
- Produces:
  - `MiniTOC.tsx`: extracts `h1`/`h2`/`h3` headings from the active document/editor, highlights active heading, and scrolls/focuses on click.
  - **Split View** in `workspaceStore` (`splitPanePath: string | null`, `openInSplitPane(relPath)`, `closeSplitPane()`) + dual-pane layout in `AppShell.tsx` (each pane wrapped in its own `ErrorBoundary`, sharing `editorStore` per-`relPath` sessions).
  - `src/styles/print.css` + `Ctrl+P` / `Export PDF` button hiding sidebar/topbar/drawers under `@media print` and styling clean page typography.

- [ ] **Step 1: Write failing Vitest tests in `src/components/editor/__tests__/powerEditorFeatures.test.tsx`**
  - `test_mini_toc_extracts_headings_and_jumps`: renders `MiniTOC` with `# H1`, `## H2`, `### H3` and verifies click invokes scroll/jump callback.
  - `test_split_view_renders_secondary_pane_independently`: calls `openInSplitPane("Notes/Ref.md")` and verifies `AppShell` renders both primary and secondary note panes without sharing mutable dirty state across distinct paths.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/editor/__tests__/powerEditorFeatures.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `MiniTOC.tsx`, `print.css`, Split View in `workspaceStore`/`AppShell`/`TopBar`, and `Ctrl+P` handler**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(editor): add MiniTOC, dual-pane Split View, and print.css PDF export"`

---

### Task 8: Phase 3 Integration Tests, 2,000-Row Virtualization Benchmark & Full Release Gate

**Files:**
- Create/Modify: `src-tauri/tests/phase3_integration.rs`, `src/components/views/__tests__/tasksView.test.ts`

- [ ] **Step 1: Add Phase 3 integration & scale tests**
  - `src-tauri/tests/phase3_integration.rs`: end-to-end Scenario #10 (`watcher` self-write vs external edit), Scenario #12 (concurrent `nyatat-mcp` / `IndexDb` WAL), Scenario #19 (Notion ZIP importer).
  - `src/components/views/__tests__/tasksView.test.ts`: Scenario #20 virtualized `VirtualAllTasksView` with **2,000+ tasks** confirming only visible window rows mount in DOM (virtualization active, not 2,000 DOM nodes).
- [ ] **Step 2: Run full 6-command Phase 3 Verification Gate**
  - `cargo test --workspace`
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `pnpm exec tsc --noEmit`
  - `pnpm vitest run`
  - `pnpm run build`
  - `pnpm tauri build --debug`
  Expected: All 6 commands exit `0` with zero errors/warnings.
- [ ] **Step 3: Commit**
  `git add -A && git commit -m "test(phase-3): verify Phase 3 integration scenarios, 2000-row virtualization, and release gate"`

---

## Self-Review Checklist
- **Spec coverage:** Every Phase 3 deliverable in Section 9 of `2026-11-30-nyatat-design.md` (`watcher.rs` + self-write suppression + `ExternalConflictBanner`, 1-Click Notion ZIP Importer, Split View, KaTeX Math, Callouts, Mini-TOC, Export PDF `print.css`, Lazy Global Quick Capture `Ctrl+Alt+N`, Diagnostics & Health Panel, `nyatat-mcp`) maps directly to Tasks 1–8 (`Doc | Raw` was already delivered in Phase 1).
- **Type consistency:** `ImportSummary`, `HealthDiagnostics`, `FileChangedEvent`, and MCP tool schemas match Spec Section 6 & 7.2 across Rust and TypeScript.
- **Review Focus coverage:** All 5 failure modes (zip-slip/bomb, hash-aware self-write suppression, concurrent WAL, Callout/KaTeX round-trip vs `$100`, `quick-capture` isolation) have explicit test pins in Tasks 1, 2, 3, 4, and 6.
