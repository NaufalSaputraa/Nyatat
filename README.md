<div align="center">

# Nyatat

**Local-first Markdown workspace that feels like Notion, moves like Linear, and stays 100% yours on disk.**

[![Rust](https://img.shields.io/badge/Rust-1.97%2B-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8D8?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Tiptap](https://img.shields.io/badge/Tiptap-v3%20%40tiptap%2Fmarkdown-111827)](https://tiptap.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Phase](https://img.shields.io/badge/Status-Phase%201%2C%202%20%26%203%20Complete-15803D)](#-roadmap)

</div>

---

## Why Nyatat?

- **Visual ergonomics without cloud lock-in:** Rich block editing (`⋮⋮` drag handles, slash menu, toggles, tables, inline properties) backed directly by plain `.md` files in your own folder (**BYOF** — Bring Your Own Folder).
- **Speed-first task & daily workflow:** Virtualized views (`List | Table | Kanban`), single-key Linear-style task shortcuts, `Today` daily notes, and a deterministic bilingual (**ID + EN**) Smart Input parser with desktop reminders.
- **Zero-egress security & private BYOK AI:** WebView has zero external network access. All BYOK AI calls (Gemini, OpenAI-compatible, or local Ollama) run strictly in Rust with OS Keyring secret storage, `.nyatatignore` filtering, and a **Local-Only Lock**.

---

## Shipped Features (Phase 1, Phase 2 & Phase 3)

### Visual Block Editor & Writing Ergonomics
- **Tiptap v3 + `@tiptap/markdown`:** Seamless WYSIWYG block editing with verified **2× Markdown round-trip idempotency**.
- **Notion-grade blocks:** `⋮⋮` Drag Handle (`Turn Into`, `Duplicate`, `Delete`), Toggle `<details><summary>`, Task Lists, Tables, Syntax-highlighted Code Blocks (`lowlight`), and `/` Slash Menu.
- **Portable Assets (`NyatatImage`):** Stores portable relative paths in `.md` (e.g. `../assets/<hash>.png`) while rendering securely via the custom `nyatat-asset` URI protocol.
- **Writing tools:** In-note Find & Replace (`Ctrl+F` / `Ctrl+H`), URL-on-selection Smart Paste (`[text](url)`), `Doc | Raw` toggle (`Ctrl+E`), `blur`/`Enter` title rename with Windows filename sanitization, and compact `PropertiesPanel`.
- **Calm Precision v2 UI:** WCAG 2.2 AA Light & Dark themes, browser-style closable tabs with `Alt+←` / `Alt+→` history, bilingual UI (`EN` / `ID`), and pane-level React `ErrorBoundary` isolation.

### Combined Task System, Daily Notes & Reminders
- **Folder Views (`List | Table | Kanban`):** Persisted per folder in `.nyatat/workspace.json`, featuring `@tanstack/react-virtual` tables and `@dnd-kit` Kanban with `KeyboardSensor` and a collapsible `No Status` column.
- **Global `All Tasks`:** Unifies frontmatter Page Tasks (`status` key) and inline `- [ ]` checklists (`@due(...)`, `@remind(...)`, `!high`/`!medium`/`!low`), grouped into `Overdue`, `Today`, `Upcoming`, `No Date`, and `Completed`.
- **Keyboard-first task actions:** Single-key shortcuts (`C`, `J`/`K`, `S`, `P`, `X` — automatically disabled when typing inside inputs/editors), floating Bulk Edit bar, sequential per-file hash-safe toggles, and a 4-second **Undo** toast.
- **`Today` Daily Notes & Mini Calendar:** One-click `Daily/YYYY-MM-DD.md` access, collapsible 1-week/month Mini Calendar, `Templates/` picker, one-click rollover of incomplete tasks from yesterday, and **`Convert to Task`** (`- [ ]` → dedicated `Tasks/*.md` + `[[Wiki-link]]`).
- **Hybrid 2-Tier Smart Input & Tray Reminders:**
  - **Tier 1 (Rust, `< 1 ms`, ID + EN):** Real-time parsing of phrases like `"ingatkan bayar kos besok jam 09:00 !!! #keuangan"` into clickable preview chips.
  - **Tier 2 (`Tab` / `✨ AI Parse`):** Splits multi-sentence brain dumps into structured preview cards with checkboxes.
  - **30s Desktop Reminder Engine + System Tray:** Fires native OS notifications within a 15-minute grace window even when minimized to the System Tray.

### Zero-Data-Loss Storage, Snapshots & Knowledge Graph
- **Local Snapshots (`zstd`):** Automatic `periodic`, `pre_conflict`, `pre_ai`, and `pre_delete` compressed snapshots stored outside your workspace (`<OS Cache>/nyatat/snapshots/`), capped at **30 versions/file** and **100 MB LRU**, with an XSS-safe diff viewer (`SnapshotDrawer`) and conflict-checked Restore.
- **`[[Wiki-links]]` & `BacklinksPanel`:** `[[` autocomplete popup, `#heading` + `|alias` preservation, automatic backlink tracking (`ON UPDATE CASCADE`), and safe `rename_note` / `rename_folder` link rewriting.
- **Instant Search (`Ctrl+K`):** SQLite FTS5 with weighted `bm25` ranking (title `10×`, tags `5×`, body `1×`) and XSS-safe token highlighting.

### BYOK AI with Privacy Guardrails
- **3 Providers in Rust:** **Gemini**, **OpenAI-compatible**, and **Ollama** streaming over Tauri `Channel`s.
- **OS Keyring + Local-Only Lock:** API keys live in your OS credential store (`keyring`, never in workspace files or logs). Enabling **Local-Only Lock** blocks any non-loopback endpoint (`localhost`, `127.0.0.1`, `::1`) with `NETWORK_BLOCKED` before network I/O.
- **Strict Opt-In `Ask AI` & Inline `/ai`:** Cloud providers default workspace RAG to `OFF` (opt-in via `+ Active Note`, `@Note`, `@Folder` chips), respect `.nyatatignore` (`IGNORED_PATH`), and `/ai` streams into a **Diff Preview** with an automatic `pre_ai` snapshot before applying.

### Power Features, Live Watcher, Migration & MCP (Phase 3)
- **Live 300 ms FS Watcher & `ExternalConflictBanner`:** Hash-aware self-write suppression auto-reloads clean notes when edited externally and prompts a `Reload` / `Keep Mine` / `Save As Copy` banner (with automatic `pre_conflict` snapshot) when dirty.
- **1-Click Notion ZIP Importer:** Converts Notion Markdown & CSV exports inside `nyatat-core` (`importer.rs`) with 32-hex UUID stripping, CSV-to-Markdown table conversion, content-addressed `assets/<hash16>.<ext>`, `[[Wiki-links]]` rewriting, and zip-slip / size-cap guards.
- **Read-Write `nyatat-mcp` Server (`crates/nyatat-mcp/`):** Stdio JSON-RPC 2.0 MCP server sharing `nyatat-core` with 7 tools, `.nyatatignore` + symlink guards, and `TransactionBehavior::Immediate` concurrent SQLite WAL access.
- **Lazy Global Quick Capture (`Ctrl+Alt+N` / `Cmd+Opt+N`):** Isolated `quick-capture.html` window locked down via runtime `AppManifest` + window-label ACLs to 4 IPC commands.
- **Offline KaTeX Math, Callouts, `MiniTOC`, Split View & Print PDF:** Bundled offline KaTeX (`@tiptap/extension-mathematics`) with prose-`$` safety, `NyatatCallout` (`> [!NOTE|TIP|WARNING|IMPORTANT|CAUTION]`), floating `MiniTOC`, dual-pane Split View, clean `print.css` PDF export (`Ctrl+P`), and `DiagnosticsModal` health/bundle export.

---

## Architecture & Security Invariants

```mermaid
flowchart LR
    UI["React 19 + Tiptap v3 WebView\n(Zero-Egress CSP, Zustand Write Serializer)"]
    IPC["Tauri v2 Typed IPC + Raw Binary\n(Per-Window Capabilities, nyatat-asset://)"]
    CORE["nyatat-core (Rust)\nPath/Symlink Guard · Atomic Write · YAML Parser\nSQLite WAL + FTS5 · zstd Snapshots · Smart Input"]
    AI["Rust BYOK AI Client\n(OS Keyring · Local-Only Lock · .nyatatignore)"]
    DISK[("BYOF Workspace (.md, assets/)\n+ OS Cache (index.db, snapshots/, logs/)")]

    UI <--> IPC
    IPC <--> CORE
    IPC <--> AI
    CORE <--> DISK
```

- **Strict Data Separation:** Your workspace holds only `.md`, `assets/`, `.nyatat/workspace.json`, and optional `.nyatatignore`. `index.db`, `snapshots/`, and daily `logs/` stay in `<OS App Cache Dir>/nyatat/`.
- **Zero Silent Frontmatter Pollution:** Editing a plain `.md` note never injects `---` YAML blocks; existing YAML frontmatter is preserved byte-for-byte on body edits and patched via `serde_yaml_ng` preserving foreign keys.
- **Windows-Resilient Atomic Writes & Path Guards:** `dunce` canonicalization blocks `..` traversal and symlink escapes (`SYMLINK_ESCAPE`), LF normalization handles external CRLF/BOM files, and `tempfile` + `sync_all()` + retry backoff protects against Windows file locks.
- **Self-Healing SQLite WAL:** True `ON CONFLICT(id) DO UPDATE` preserves backlinks across saves, and `PRAGMA quick_check(1)` auto-quarantines and rebuilds corrupt `index.db` files on startup.

---

## Keyboard Shortcuts

| Action | Windows / Linux | macOS | Scope |
|---|---|---|---|
| Command Palette (Search) | `Ctrl+K` | `Cmd+K` | Global in app |
| Smart Input Modal | `Ctrl+Shift+Space` | `Cmd+Shift+Space` | Global in app |
| New Note / `Today` Daily Note | `Ctrl+N` / `Ctrl+T` | `Cmd+N` / `Cmd+T` | Global in app |
| Find / Replace in Note | `Ctrl+F` / `Ctrl+H` | `Cmd+F` / `Cmd+H` | Editor (`Doc` & `Raw`) |
| Toggle Sidebar / `Doc \| Raw` | `Ctrl+\` / `Ctrl+E` | `Cmd+\` / `Cmd+E` | Global in app |
| Tab History Back / Forward | `Alt+←` / `Alt+→` | `Cmd+[` / `Cmd+]` | Global in app |
| Global Quick Capture (OS-wide) | `Ctrl+Alt+N` | `Cmd+Opt+N` | OS-wide |
| Export PDF (Print) | `Ctrl+P` | `Cmd+P` | Global in app |
| Task Actions (`New/Nav/Status/Prio/Select`) | `C`, `J`/`K`, `S`, `P`, `X` | `C`, `J`/`K`, `S`, `P`, `X` | `All Tasks` (non-editing) |

---

## Project Structure

```text
Nyatat/
├── crates/
│   ├── nyatat-core/       # Shared Rust core (fs_ops, parser, smart_input, snapshots, db, importer)
│   └── nyatat-mcp/        # Read-write stdio JSON-RPC 2.0 MCP server sharing nyatat-core
├── src-tauri/             # Tauri v2 shell, IPC commands, nyatat-asset protocol, AI, watcher, quick capture, tray
├── src/                   # React 19 + TypeScript + Tailwind v4 + Zustand + Tiptap v3 UI
└── docs/superpowers/      # Architecture design spec & phased implementation plans
```

---

## Getting Started

### Prerequisites
- **Rust** `1.97+` (with MSVC build tools on Windows)
- **Node.js** `24+` and **pnpm** `12+`
- Tauri v2 OS prerequisites ([Windows WebView2 / macOS Xcode CLT / Linux WebKitGTK](https://v2.tauri.app/start/prerequisites/))

### Run & Build Locally

```bash
git clone https://github.com/NaufalSaputraa/Nyatat.git
cd Nyatat
pnpm install

# Start desktop app in development mode
pnpm tauri dev

# Build debug desktop bundle (.exe / .msi / .app / .AppImage)
pnpm tauri build --debug
```

### Verification Suite

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
pnpm exec tsc --noEmit
pnpm test
pnpm run build
```

Current baseline on `main`: **91 Rust unit & integration tests** + **94 Vitest frontend tests** passing with **0 Clippy warnings** and **0 TypeScript errors**.

---

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| **Phase 1: Daily Driver Core** | Cargo workspace, BYOF guards, Zero-Egress CSP, `nyatat-asset`, SQLite WAL + FTS5, Tiptap v3 block editor, Folder Views (`List \| Table \| Kanban`), `All Tasks`, `Today` Daily Notes, Smart Input Tier 1, 30s Reminders, System Tray | ✅ Complete |
| **Phase 2: BYOK AI, Snapshots & Graph** | `zstd` Local Snapshots + Diff Restore, `[[Wiki-links]]` + `BacklinksPanel`, `Convert to Task`, BYOK AI streaming (Gemini / OpenAI / Ollama) + OS Keyring + Local-Only Lock, Smart Input Tier 2, Inline `/ai` Diff Preview, Strict Opt-In `Ask AI` + `.nyatatignore` | ✅ Complete |
| **Phase 3: Power Features, Migration & MCP** | Live 300 ms FS Watcher + `ExternalConflictBanner`, 1-Click Notion ZIP Importer, `nyatat-mcp` stdio server, offline KaTeX + Callouts, `MiniTOC`, Split View, Print PDF, Global Quick Capture (`Ctrl+Alt+N`), Diagnostics Panel | ✅ Complete |

See [2026-11-30-nyatat-design.md](docs/superpowers/specs/2026-11-30-nyatat-design.md) for the full architecture specification.
