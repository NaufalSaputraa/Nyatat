# Nyatat Phase 2 (BYOK AI, Snapshots & Knowledge Graph) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add BYOK AI (Gemini, OpenAI-compatible, Ollama with OS Keyring & Local-Only Lock), Smart Input Tier-2 AI multi-task splitting, Inline `/ai` Diff Preview, Strict Opt-In `Ask AI` + `.nyatatignore` RAG, `zstd` Local Snapshots with Diff Restore, `[[Wiki-links]]` + `BacklinksPanel`, and `convert_to_task`.

**Architecture:** Extend `crates/nyatat-core` with `snapshots.rs` (`zstd` compressed pre-save/pre-conflict/pre-ai/pre-delete snapshots, `similar` unified diff, and 30-per-file / 100 MB total LRU pruning) and `.nyatatignore` path checking (`is_ignored_path`). Extend `src-tauri` with `ai.rs` (streaming `reqwest` client, `keyring = "4"` OS credential store, URL-parsed `Local-Only Lock`, and Tier-2 JSON validator) plus snapshot, backlink, `convert_to_task`, and AI IPC commands. Extend the React 19 frontend with `WikiLink` Tiptap node, `BacklinksPanel`, `SnapshotDrawer`, `aiStore`, `AISettingsModal`, Tier-2 `SmartInputModal`, `InlineAIMenu`, and `AskAIPanel`.

**Tech Stack:** Existing Phase 1 stack (Rust `1.97.1`, Tauri `v2`, `rusqlite 0.43`, `serde_yaml_ng 0.10`, `ignore 0.4`, React `19`, TypeScript strict, Tailwind v4, Zustand, Tiptap `3.35.1` + `@tiptap/markdown`, Vitest) + Rust crates `zstd = "0.13"`, `similar = "3"`, `reqwest = { version = "0.12", features = ["stream", "json"] }`, `keyring = "4"`, `futures-util = "0.3"`.

**Spec:** [2026-11-30-nyatat-design.md](file:///d:/Coding/Nyatat/docs/superpowers/specs/2026-11-30-nyatat-design.md)

## Global Constraints

- **Zero-Egress WebView CSP unchanged:** `default-src 'self'; script-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' nyatat-asset: http://nyatat-asset.localhost blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:`. ALL AI HTTP requests execute strictly in Rust (`reqwest`); WebView never contacts external origins.
- **API key isolation:** API keys are NEVER written to the BYOF workspace folder, `workspace.json`, `app.json`, or `tracing` logs. Keys live in the OS Keyring (`keyring = "4"`, service `"com.nyatat.app"`), with an isolated fallback file under `<OS App Config Dir>/nyatat/` only if the OS keyring backend is unavailable.
- **Local-Only Lock:** When `localOnlyLock` is `true`, any AI request whose parsed URL host is not a loopback address (`localhost`, `127.0.0.1`, `::1`) MUST fail before any network I/O with `AppError::NetworkBlocked`.
- **`.nyatatignore` enforcement:** Ignored paths MUST be rejected with `AppError::IgnoredPath` when passed to `Ask AI` context (`contextRelPaths`) and excluded from workspace RAG search and snapshots.
- **Snapshots storage & caps:** Snapshots live strictly in `<OS App Cache Dir>/nyatat/snapshots/<sha256_16(root)>/<sha256_16(rel_path)>/<unix_ms>-<reason>.md.zst` (never inside the user's BYOF workspace), capped at **30 versions per file** and **100 MB total LRU** across the workspace snapshot cache.
- **Write safety & UI hygiene:** Zero `dangerouslySetInnerHTML`, zero `backdrop-filter: blur()` on scroll containers, WCAG 2.2 AA contrast (`--accent`/`--accent-fg`), `:focus-visible` rings, `prefers-reduced-motion`, and all AI Apply / Snapshot Restore / Convert-to-Task writes go through `editorStore.enqueueWrite` / optimistic `expectedHash` checks.

## Review Focus

1. **Local-Only Lock URL spoofing:** Hostile or misconfigured endpoints such as `http://localhost.evil.com/v1`, `http://127.0.0.1@attacker.com/v1`, or `https://evil.com/?next=localhost` must be parsed via `reqwest::Url::host()` / `host_str()` and rejected with `NETWORK_BLOCKED` before making any request.
2. **`.nyatatignore` bypass via explicit `Ask AI` context chip:** Passing a `.nyatatignore`-matched `relPath` in `contextRelPaths` to `ai_ask_workspace` must fail with `IGNORED_PATH` without reading or sending its contents.
3. **Markdown-fenced or malformed JSON from Tier-2 AI Parse:** LLMs frequently wrap JSON in ```` ```json ... ``` ```` fences or emit invalid fields; `parse_tier2_json_response` must strip fences cleanly, validate `SmartInputPreview[]`, and return `PARSE_ERROR` on invalid schemas without panicking.
4. **Corrupt `.md.zst` snapshot & restore concurrency:** `restore_snapshot` must verify `expectedHash` against current disk content (`CONFLICT_DETECTED` on mismatch), capture a `pre_conflict` snapshot of current disk state before overwriting, and return `IO_ERROR` cleanly on corrupt `.zst` bytes.
5. **`[[Wiki-link]]` with `#heading` and `|alias` round-trip & inline code immunity:** `[[Proyek/Plan#Target|Rencana Q4]]` must survive 2× `@tiptap/markdown` round-trip identically while `` `[[NotALink]]` `` inside inline code or fenced code blocks stays literal code.

---

## File Structure Map (Phase 2)

| Path | Responsibility |
|---|---|
| `crates/nyatat-core/Cargo.toml`, `src-tauri/Cargo.toml` | Add `zstd`, `similar`, `reqwest`, `keyring`, `futures-util` |
| `crates/nyatat-core/src/models.rs` | Add `SnapshotReason`, `SnapshotEntry`, `DiffLine`, `SnapshotDiff` |
| `crates/nyatat-core/src/fs_ops.rs` | Export `is_ignored_path(root: &Path, rel_path: &str) -> Result<bool, AppError>` |
| `crates/nyatat-core/src/snapshots.rs` | `zstd` snapshot create/list/read/diff (`similar`)/restore/prune (30/file + 100 MB LRU) |
| `src-tauri/src/ai.rs` | BYOK AI provider client (Gemini, OpenAI-compatible, Ollama), `keyring`, `Local-Only Lock`, Tier-2 JSON parser |
| `src-tauri/src/commands/{snapshots,ai,tasks,search,notes}.rs`, `lib.rs` | Snapshot IPC, Backlinks IPC, `convert_to_task`, AI IPC, automatic snapshot hooks |
| `src/types/ipc.ts`, `src/lib/tauri.ts`, `src/i18n/{id,en}.ts` | Phase 2 DTOs, typed IPC wrappers, `AiStreamEvent` channel helper, bilingual copy |
| `src/lib/markdown.ts`, `src/components/editor/{WikiLinkAutocomplete,BacklinksPanel,SnapshotDrawer}.tsx` | `WikiLink` Tiptap extension, `[[` popup, `BacklinksPanel`, `SnapshotDrawer`, `Convert to Task` action |
| `src/stores/aiStore.ts`, `src/components/ai/{AISettingsModal,InlineAIMenu,AskAIPanel}.tsx` | AI config store, Keyring/Local-Only Lock settings, `/ai` Diff Preview, Strict Opt-In `Ask AI` |
| `src/components/capture/SmartInputModal.tsx`, `src/components/layout/AppShell.tsx` | Tier-2 `Tab` / `✨ AI Parse` multi-card preview, `AskAIPanel` & `SnapshotDrawer` integration |

---

### Task 1: `nyatat-core` — Local Snapshots Engine (`zstd` + `similar`) & `.nyatatignore` Path Guard

**Files:**
- Modify: `crates/nyatat-core/Cargo.toml` (add `zstd = "0.13"`, `similar = "3"`)
- Modify: `crates/nyatat-core/src/models.rs`, `crates/nyatat-core/src/fs_ops.rs`, `crates/nyatat-core/src/lib.rs`
- Create: `crates/nyatat-core/src/snapshots.rs`

**Interfaces:**
- Consumes: `AppError`, `sha256_hex`, `resolve_safe_path`, `normalize_lf_and_strip_bom`
- Produces:
  - `SnapshotReason` (`Periodic | PreConflict | PreAi | PreDelete`, serialized `snake_case`)
  - `SnapshotEntry { snapshot_id, created_at, reason, size_bytes }` (camelCase)
  - `DiffLine { kind: "equal" | "insert" | "delete", text: String }` (camelCase)
  - `SnapshotDiff { snapshot_id: String, lines: Vec<DiffLine> }` (camelCase)
  - `SnapshotStore::new(cache_root: &Path, workspace_root: &Path)`
  - `SnapshotStore::create_snapshot(&self, rel_path: &str, content: &str, reason: SnapshotReason) -> Result<SnapshotEntry, AppError>`
  - `SnapshotStore::list_snapshots(&self, rel_path: &str) -> Result<Vec<SnapshotEntry>, AppError>`
  - `SnapshotStore::read_snapshot_content(&self, rel_path: &str, snapshot_id: &str) -> Result<String, AppError>`
  - `SnapshotStore::diff_snapshot(&self, rel_path: &str, snapshot_id: &str, current_content: &str) -> Result<SnapshotDiff, AppError>`
  - `fs_ops::is_ignored_path(root: &Path, rel_path: &str) -> Result<bool, AppError>`

- [ ] **Step 1: Write failing unit tests in `crates/nyatat-core/src/snapshots.rs` and `fs_ops.rs`**
  - `test_snapshot_create_list_diff_and_corrupt_bytes` (Review Focus #4): creates a snapshot, lists newest-first, diffs against updated content (`DiffLine` insert/delete/equal), and verifies corrupt `.md.zst` returns `Err(AppError::IoError(_))`.
  - `test_snapshot_pruning_30_per_file_and_100mb_lru`: creating 35 snapshots for one file retains only the 30 newest; exceeding a configurable `max_total_bytes` cap prunes oldest snapshots across files first.
  - `test_is_ignored_path_matches_nyatatignore_and_dotfiles` (Review Focus #2): `.nyatatignore` with `Private/` returns `Ok(true)` for `"Private/Secret.md"` and `Ok(false)` for `"Notes/Public.md"`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat-core snapshots is_ignored_path`
  Expected: FAIL (`snapshots` module / `is_ignored_path` not defined).
- [ ] **Step 3: Implement `snapshots.rs`, `models.rs` additions, and `fs_ops::is_ignored_path`**
  Use `zstd::stream::{encode_all, decode_all}` (level 3), `similar::TextDiff::from_lines`, `ignore::gitignore::GitignoreBuilder` for `is_ignored_path`, and atomic temp write for `.md.zst` files.
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test -p nyatat-core && cargo clippy -p nyatat-core --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add crates/nyatat-core && git commit -m "feat(core): add zstd local snapshots, diff/LRU pruning, and .nyatatignore path guard"`

---

### Task 2: `src-tauri` — Snapshot IPC, Backlinks IPC, `convert_to_task` & Auto-Snapshot Hooks

**Files:**
- Create: `src-tauri/src/commands/snapshots.rs`
- Modify: `src-tauri/src/commands/{mod.rs,notes.rs,tasks.rs,search.rs}`, `src-tauri/src/state.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `nyatat_core::snapshots::SnapshotStore`, `IndexDb::{get_backlinks, resolve_wikilink}`, `fs_ops::{is_ignored_path, sanitize_filename_stem}`
- Produces IPC commands:
  - `list_snapshots(rel_path: String) -> Result<Vec<SnapshotEntry>, AppError>`
  - `diff_snapshot(rel_path: String, snapshot_id: String) -> Result<SnapshotDiff, AppError>`
  - `restore_snapshot(rel_path: String, snapshot_id: String, expected_hash: String) -> Result<NoteDocument, AppError>` (verifies `expected_hash`, takes `PreConflict` snapshot of current disk state first, writes restored content atomically, re-indexes)
  - `get_backlinks(page_id: String) -> Result<Vec<BacklinkItem>, AppError>`
  - `resolve_wikilink(target_raw: String) -> Result<Option<String>, AppError>`
  - `convert_to_task(source_rel_path: String, line_index: usize, expected_hash: String) -> Result<ConvertToTaskResult, AppError>` (`{ taskNote: NoteDocument, updatedSourceHash: String }`: creates `Tasks/<Sanitized>.md` with `status: To Do` + extracted `@due`/`@remind`/`!priority`/`#tags`, replaces `- [ ] ...` line with `- [ ] [[<TaskTitle>]]`, re-indexes both)
  - Auto-hooks: `delete_note` / `delete_folder` capture `PreDelete` snapshots before `trash_path`; `save_note` captures `Periodic` snapshot when the latest snapshot for `rel_path` is `> 5` minutes old (or missing); `save_note` captures `PreConflict` when `force_overwrite` / restore occurs.

- [ ] **Step 1: Write failing tests in `src-tauri/src/commands/snapshots.rs` and `tasks.rs`**
  - `test_restore_snapshot_captures_pre_conflict_and_checks_expected_hash` (Review Focus #4): stale `expected_hash` returns `CONFLICT_DETECTED`; matching `expected_hash` creates a `pre_conflict` snapshot of current content and restores target version.
  - `test_delete_note_creates_pre_delete_snapshot`: deleting a note preserves a `pre_delete` snapshot readable via `list_snapshots_impl`.
  - `test_convert_to_task_creates_task_file_and_rewrites_source_line`: converts line `- [ ] Beli domain !high @due(2026-12-10)` into `Tasks/Beli domain.md` (`status: To Do`, `priority: high`, `due_date: 2026-12-10`) and replaces source line with `- [ ] [[Beli domain]]`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat snapshots convert_to_task`
  Expected: FAIL.
- [ ] **Step 3: Implement `commands/snapshots.rs`, backlinks commands in `commands/search.rs`, `convert_to_task` in `commands/tasks.rs`, auto-hooks in `commands/notes.rs`, and register in `lib.rs`**
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add src-tauri && git commit -m "feat(tauri): add snapshot IPC, backlinks IPC, convert_to_task, and auto-snapshot hooks"`

---

### Task 3: `src-tauri` — BYOK AI Engine (`ai.rs`), OS Keyring, Local-Only Lock & Streaming IPC

**Files:**
- Modify: `src-tauri/Cargo.toml` (add `reqwest = { version = "0.12", features = ["stream", "json"] }`, `keyring = "4"`, `futures-util = "0.3"`)
- Create: `src-tauri/src/ai.rs`, `src-tauri/src/commands/ai.rs`
- Modify: `src-tauri/src/state.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Produces DTOs & events:
  - `AiProvider`: `"gemini" | "openai" | "ollama"`
  - `AiConfig { provider: AiProvider, endpointUrl: String, model: String, localOnlyLock: bool, hasApiKey: bool }`
  - `AiStreamEvent` (`Delta { text }`, `Done { fullText }`, `Error { error: AppError }`) sent over `tauri::ipc::Channel<AiStreamEvent>`
- Produces pure helpers & IPC commands:
  - `validate_endpoint_for_local_lock(endpoint_url: &str, local_only_lock: bool) -> Result<reqwest::Url, AppError>` (rejects non-loopback hosts including spoofed subdomains/userinfo/query strings with `AppError::NetworkBlocked`)
  - `parse_tier2_json_response(raw: &str, now_local: DateTime<Local>) -> Result<Vec<SmartInputPreview>, AppError>` (strips ```` ```json ```` fences, validates array, returns `ParseError` on invalid JSON)
  - `ai_get_config() -> Result<AiConfig, AppError>`
  - `ai_save_config(provider, endpoint_url, model, local_only_lock, api_key: Option<String>) -> Result<AiConfig, AppError>` (stores key in `keyring::Entry::new("com.nyatat.app", provider_key)` with fallback file `<OS Config Dir>/nyatat/secrets.json`; never logs key)
  - `ai_stream_inline(prompt: String, selection: String, note_rel_path: Option<String>, channel: Channel<AiStreamEvent>) -> Result<(), AppError>`
  - `ai_ask_workspace(query: String, context_rel_paths: Vec<String>, use_workspace_rag: bool, channel: Channel<AiStreamEvent>) -> Result<(), AppError>` (checks `is_ignored_path` for every `context_rel_paths` entry -> `AppError::IgnoredPath`; when `use_workspace_rag == true`, queries FTS5 and filters out ignored paths)
  - `ai_parse_smart_input(text: String) -> Result<Vec<SmartInputPreview>, AppError>`

- [ ] **Step 1: Write failing tests in `src-tauri/src/ai.rs` and `commands/ai.rs`**
  - `test_local_only_lock_blocks_spoofed_and_external_urls` (Review Focus #1): allows `http://localhost:11434/api/chat`, `http://127.0.0.1:8080`, `http://[::1]:11434`; rejects `http://localhost.evil.com`, `http://127.0.0.1@evil.com`, `https://generativelanguage.googleapis.com` with `AppError::NetworkBlocked`.
  - `test_ask_workspace_rejects_nyatatignore_context_paths` (Review Focus #2): passing `"Private/Secret.md"` when `.nyatatignore` ignores `Private/` returns `Err(AppError::IgnoredPath(_))`.
  - `test_parse_tier2_json_strips_markdown_fences_and_rejects_malformed` (Review Focus #3): parses fenced ```` ```json [...] ``` ```` into `Vec<SmartInputPreview>` and returns `Err(AppError::ParseError(_))` on malformed JSON.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test -p nyatat ai`
  Expected: FAIL.
- [ ] **Step 3: Implement `src-tauri/src/ai.rs` and `src-tauri/src/commands/ai.rs` and register in `lib.rs`**
- [ ] **Step 4: Run tests and clippy**
  Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
  Expected: PASS with 0 warnings.
- [ ] **Step 5: Commit**
  `git add src-tauri && git commit -m "feat(ai): add BYOK AI streaming engine, OS keyring, Local-Only Lock, and Tier-2 JSON parser"`

---

### Task 4: Frontend — `[[Wiki-links]]` Tiptap Node, Autocomplete, `BacklinksPanel` & `Convert to Task`

**Files:**
- Modify: `src/types/ipc.ts`, `src/lib/tauri.ts`, `src/i18n/{id,en}.ts`, `src/lib/markdown.ts`, `src/components/editor/TiptapEditor.tsx`, `src/components/views/VirtualAllTasksView.tsx`
- Create: `src/components/editor/WikiLinkAutocomplete.tsx`, `src/components/editor/BacklinksPanel.tsx`
- Modify/Test: `src/lib/__tests__/markdown.test.ts`, `src/components/editor/__tests__/editorComponents.test.tsx`

**Interfaces:**
- Consumes: `getBacklinks`, `resolveWikilink`, `convertToTask`, `searchNotes`
- Produces:
  - Custom `NyatatWikiLink` Tiptap node (`target`, `heading`, `alias`) with `@tiptap/markdown` tokenizer + serializer producing `[[target#heading|alias]]`, leaving `` `[[NotALink]]` `` inside code spans/blocks untouched.
  - Clicking a `[[Wiki-link]]` calls `resolveWikilink` and opens the target tab (or offers creating it if unresolved).
  - `BacklinksPanel.tsx` collapsible panel below editor showing `BacklinkItem[]` (`sourceTitle`, `contextLine`) with click-to-open.
  - `Convert to Task` action on inline tasks (`taskStore` / `VirtualAllTasksView` & editor slash/action menu) calling `convertToTask` and syncing `editorStore` + `workspaceStore`.

- [ ] **Step 1: Write failing Vitest tests in `src/lib/__tests__/markdown.test.ts` and `editorComponents.test.tsx`**
  - `test_wikilink_heading_alias_roundtrip_idempotency` (Review Focus #5, Scenario #13): `"See [[Proyek/Plan#Target|Rencana Q4]] and \`[[NotALink]]\`"` round-trips identically twice without corrupting `#heading`, `|alias`, or inline code.
  - `test_backlinks_panel_renders_and_opens_source_note`: renders `BacklinkItem[]` and clicking opens `sourceRelPath`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/lib/__tests__/markdown.test.ts src/components/editor/__tests__/editorComponents.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `NyatatWikiLink`, `WikiLinkAutocomplete`, `BacklinksPanel`, and `Convert to Task` wiring**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS with 0 errors.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(graph): add WikiLink Tiptap node, BacklinksPanel, and Convert to Task"`

---

### Task 5: Frontend — `SnapshotDrawer` (Version History & Diff Restore)

**Files:**
- Create: `src/components/editor/SnapshotDrawer.tsx`, `src/components/editor/__tests__/SnapshotDrawer.test.tsx`
- Modify: `src/stores/editorStore.ts`, `src/components/editor/TiptapEditor.tsx`, `src/i18n/{id,en}.ts`

**Interfaces:**
- Consumes: `listSnapshots`, `diffSnapshot`, `restoreSnapshot`, `editorStore.reloadNoteFromDisk` / `enqueueWrite`
- Produces:
  - History button in editor toolbar/header opening `SnapshotDrawer` (`440px` drawer).
  - Displays snapshot timeline (`reason` badge + `createdAt`), renders `SnapshotDiff.lines` as plain React elements with semantic `+`/`-` styling (zero `dangerouslySetInnerHTML`), and **Restore** button flushing pending save, calling `restoreSnapshot(relPath, snapshotId, baseHash)`, and updating `editorStore` + `TiptapEditor` cleanly.

- [ ] **Step 1: Write failing Vitest test in `src/components/editor/__tests__/SnapshotDrawer.test.tsx`**
  - `test_snapshot_drawer_displays_diff_and_restores_safely`: loads snapshots, renders diff lines safely (even with `<script>` text), clicks Restore, verifies `restoreSnapshot` is called with `baseHash` and updates editor content.
- [ ] **Step 2: Run test to verify failure**
  Run: `pnpm vitest run src/components/editor/__tests__/SnapshotDrawer.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `SnapshotDrawer.tsx` and wire into `TiptapEditor.tsx` & `editorStore.ts`**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(snapshots): add SnapshotDrawer version history and diff restore UI"`

---

### Task 6: Frontend — `aiStore`, `AISettingsModal` & Smart Input Tier-2 (`Tab` / `✨ AI Parse`)

**Files:**
- Create: `src/stores/aiStore.ts`, `src/components/ai/AISettingsModal.tsx`, `src/components/ai/__tests__/aiStoreAndSettings.test.tsx`
- Modify: `src/components/capture/SmartInputModal.tsx`, `src/components/capture/__tests__/SmartInputModal.test.tsx`, `src/components/layout/TopBar.tsx`, `src/i18n/{id,en}.ts`

**Interfaces:**
- Consumes: `aiGetConfig`, `aiSaveConfig`, `aiParseSmartInput`, `smartCapture`
- Produces:
  - `useAiStore`: holds `config` (`provider`, `endpointUrl`, `model`, `localOnlyLock`, `hasApiKey`), `isStreaming`, `streamBuffer`, `error`, `loadConfig()`, `saveConfig(...)`.
  - `AISettingsModal`: provider presets (`Gemini`, `OpenAI-compatible`, `Ollama`), masked API key input (never stored in Zustand state after save), and **Local-Only Lock** toggle.
  - `SmartInputModal` Tier-2 mode: pressing `Tab` or clicking `✨ AI Parse` calls `aiParseSmartInput(input)` to display multi-item `SmartInputPreview[]` cards with checkboxes + editable overrides before submitting checked items to `smartCapture`.

- [ ] **Step 1: Write failing Vitest tests in `aiStoreAndSettings.test.tsx` and `SmartInputModal.test.tsx`**
  - `test_ai_settings_saves_config_and_local_only_lock`: verifies `aiSaveConfig` is called with `localOnlyLock: true` and key is cleared from form state after save.
  - `test_smart_input_tier2_ai_parse_multi_card_capture`: clicking `✨ AI Parse` calls `aiParseSmartInput`, renders 2 cards with checkboxes, unchecking one submits only the checked card to `smartCapture`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/ai/__tests__/aiStoreAndSettings.test.tsx src/components/capture/__tests__/SmartInputModal.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `aiStore.ts`, `AISettingsModal.tsx`, and Tier-2 mode in `SmartInputModal.tsx`**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(ai-ui): add aiStore, AISettingsModal, and Smart Input Tier-2 AI Parse"`

---

### Task 7: Frontend — `InlineAIMenu` (`/ai` Diff Preview) & `AskAIPanel` (Strict Opt-In Context)

**Files:**
- Create: `src/components/ai/InlineAIMenu.tsx`, `src/components/ai/AskAIPanel.tsx`, `src/components/ai/__tests__/aiAssistant.test.tsx`
- Modify: `src/components/editor/{SlashMenu,TiptapEditor}.tsx`, `src/components/layout/{AppShell,TopBar}.tsx`, `src/i18n/{id,en}.ts`

**Interfaces:**
- Consumes: `aiStreamInline`, `aiAskWorkspace`, `editorStore` (`enqueueWrite` / `createPreAiSnapshot` via `save_note`), `workspaceStore`
- Produces:
  - `InlineAIMenu`: opened via `/ai` slash command or editor selection toolbar; streams `AiStreamEvent` into a plain-text **Diff Preview** (before vs proposed), and on **Apply** triggers `pre_ai` snapshot + updates editor via `editorStore` serializer.
  - `AskAIPanel`: right-side drawer (`380px`) with **Strict Opt-In Context Chips** (`+ Catatan Aktif`, `@Catatan`, `@Folder`) and **`🔍 Cari Seluruh Workspace (RAG)`** toggle (default `false` for `gemini`/`openai`; default `true` for `ollama` or when `localOnlyLock === true`).

- [ ] **Step 1: Write failing Vitest tests in `src/components/ai/__tests__/aiAssistant.test.tsx`**
  - `test_ask_ai_defaults_rag_off_for_cloud_and_on_for_ollama_or_local_lock`: verifies `useWorkspaceRag` defaults to `false` when `provider === "gemini"` and `true` when `provider === "ollama"` or `localOnlyLock === true`.
  - `test_inline_ai_streams_diff_preview_and_applies_safely`: streams delta chunks into diff preview and applies replacement only on explicit **Apply** click.
- [ ] **Step 2: Run tests to verify failure**
  Run: `pnpm vitest run src/components/ai/__tests__/aiAssistant.test.tsx`
  Expected: FAIL.
- [ ] **Step 3: Implement `InlineAIMenu.tsx`, `AskAIPanel.tsx`, and wire into `SlashMenu`, `TiptapEditor`, `TopBar`, and `AppShell`**
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run && pnpm exec tsc --noEmit`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git add src && git commit -m "feat(ai-ui): add InlineAIMenu Diff Preview and Strict Opt-In AskAIPanel"`

---

### Task 8: Phase 2 Integration Tests & Full Quality Gate

**Files:**
- Modify/Verify: `crates/nyatat-core`, `src-tauri`, `src/`

- [ ] **Step 1: Add Phase 2 integration coverage for Spec Scenarios #6, #13, #16, #18**
  - Verify `rename_note` + `[[Wiki-links]]` rewrite + `get_backlinks` end-to-end in `src-tauri` tests.
  - Verify `.nyatatignore` + `Local-Only Lock` + `Snapshots` end-to-end.
- [ ] **Step 2: Run full Phase 2 Verification Gate**
  - `cargo test --workspace`
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `pnpm exec tsc --noEmit`
  - `pnpm vitest run`
  - `pnpm run build`
  - `pnpm tauri build --debug`
  Expected: All 6 commands exit `0` with zero errors/warnings.
- [ ] **Step 3: Commit**
  `git add -A && git commit -m "test(phase-2): verify Phase 2 integration scenarios and quality gate"`

---

## Self-Review Checklist
- **Spec coverage:** Every Phase 2 deliverable in Section 9 of `2026-11-30-nyatat-design.md` (`ai.rs` streaming + Keyring + Local-Only Lock, Smart Input Tier 2, Inline `/ai` Diff Preview, `Ask AI` Opt-In + `.nyatatignore`, `Convert to Task`, Local Snapshots `zstd` + Diff Restore, `[[Wiki-links]]` + `BacklinksPanel`) maps directly to Tasks 1–8 (`bm25` `Ctrl+K`, Raw IPC `save_asset`, and `rename_note` rewrite are already complete from Phase 1).
- **Type consistency:** `SnapshotEntry`, `SnapshotDiff`, `AiConfig`, `AiStreamEvent`, `BacklinkItem`, and `ConvertToTaskResult` match across Rust and TypeScript.
- **Review Focus coverage:** All 5 failure modes have dedicated test pins in Tasks 1, 2, 3, and 4.
