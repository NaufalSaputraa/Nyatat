<div align="center">

# Nyatat

**Local-First Markdown Workspace, Task Manager & Knowledge Graph**

Built with **Tauri 2**, **Rust**, **React 19**, **TypeScript**, and **SQLite FTS5** — fast, private, and 100% yours on disk.

[![CI](https://github.com/NaufalSaputraa/Nyatat/actions/workflows/ci.yml/badge.svg)](https://github.com/NaufalSaputraa/Nyatat/actions/workflows/ci.yml)
![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-Workspace-CE422B?style=flat-square&logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-FTS5%20%2B%20WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-nyatat--mcp-F97316?style=flat-square)

</div>

---

## Visual Tour

### Rich Markdown Editor, Properties & Recurrence
WYSIWYG **Tiptap** editor with **Doc / Raw** mode, collapsible **Properties** (`Status`, `Priority`, `Due date`, `Reminder`, `Repeat`, `Tags`, custom fields), live **Table of Contents**, and **Backlinks** — all synced directly to plain `.md` files with YAML frontmatter.

![Nyatat Editor Dark Mode](docs/screenshots/editor-dark.jpg)

### Folder Views: Kanban, Sortable Table & Filter Bar
Switch any folder between **List**, **Table** (sortable by Title, Status, Priority, and Due Date), and **Kanban** with custom columns (`+ Add column`, rename, reorder, delete), drag-and-drop status updates, and instant search/priority/tag filtering.

![Nyatat Kanban Board](docs/screenshots/kanban-board.jpg)

### Interactive Knowledge Graph
Explore how your notes connect via `[[Wiki-links]]` and shared `#tags` (`Ctrl+G`). Search-highlight nodes, toggle unlinked notes or tag edges, pan/zoom/drag nodes, single-click to preview in **Side Peek**, or double-click to open.

![Nyatat Knowledge Graph](docs/screenshots/knowledge-graph.jpg)

### All Tasks Calendar & Recurring Rollover
Toggle **All Tasks** between a virtualized **List** (Overdue / Today / Upcoming / No Date / Completed) and a **Monthly Calendar** with overdue highlights, `+` quick-add per day, and `↻` recurring tasks (`daily`, `weekdays`, `weekly`, `monthly`) that automatically roll over to their next occurrence on completion.

![Nyatat Task Calendar](docs/screenshots/task-calendar.jpg)

### Natural-Language Smart Input
Capture tasks, reminders, or notes from anywhere (`Ctrl+Shift+Space` or `Smart Input`) with bilingual (**ID / EN**) parsing for dates, times, `!` priorities, `#tags`, `@Folder`, and recurrence rules (`every week`, `setiap hari`, `weekdays`, `bulanan`).

![Nyatat Smart Input](docs/screenshots/smart-input.jpg)

---

## Key Features

### Local-First Vault & Safe Sync
- **Plain `.md` files on disk** — zero vendor lock-in; raw YAML frontmatter and unknown keys are preserved byte-for-byte.
- **SQLite FTS5 + WAL** — sub-millisecond full-text search, backlink resolution, and graph indexing in `.nyatat/index.db`.
- **Self-write-aware file watcher** — auto-reloads clean notes on external edits and surfaces a non-destructive conflict banner (`Reload`, `Keep Mine`, `Save as Copy`) when dirty.
- **Sidebar Drag & Drop & Git Auto-Sync** — drag notes or folders to reorganize (`[[Wiki-links]]` auto-updated) and sync your vault to any Git remote with one click (`Git Sync` modal with `.nyatat/` auto-gitignore).

### Structured Knowledge & Tasks
- **Editor Power Tools**: Slash commands (`/`), `[[Wiki-link]]` autocomplete, **Obsidian-style Callouts** (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), KaTeX math (`$...$` / `$$...$$`), syntax-highlighted code blocks, Find & Replace, **Split View**, **Local Graph** per note, and **Export PDF** (`Ctrl+P`).
- **Task Views, Tag Explorer & Saved Views**: Virtualized **All Tasks** (`C`, `J/K`, `S`, `P`, `X` keyboard shortcuts), **Folder Views** (List / Sortable Table / Custom Kanban), **Daily Notes** with incomplete-task migration, **Monthly Task Calendar**, sidebar `#tag` explorer, and **Saved Filter Views**.
- **Recurring Tasks**: `daily`, `weekdays`, `weekly`, and `monthly` rules via Smart Input, Properties Panel, or Task rollover with undoable toast notifications.

### Local-First AI, Snapshots & MCP
- **Ask AI & Inline AI**: Streaming Q&A (`@Note`, `@Folder`, `+ Active Note`) and inline diff-preview edits via **Ollama** (local), **OpenAI**, or **Anthropic** with a **Local-Only Lock** and `.nyatatignore` enforcement.
- **Zstd Snapshots**: Periodic, pre-AI, and pre-delete compressed snapshots with side-by-side line diff and safe restore.
- **Notion `.zip` Importer**: Converts Notion Markdown + CSV exports, strips UUID suffixes, and rewrites internal links.
- **`nyatat-mcp` Server**: Stdio Model Context Protocol server exposing 7 vault tools (`search_notes`, `read_note`, `create_note`, `update_note`, `list_tasks`, `get_backlinks`, `list_tree`) to external AI agents.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` | Command Palette / Full-Text Search |
| `Ctrl+T` | Open Today's Daily Note |
| `Ctrl+G` | Open Knowledge Graph |
| `Ctrl+Shift+Space` | Global Quick Capture (OS-wide) |
| `Ctrl+\` | Toggle Sidebar |
| `Ctrl+P` | Export Note to PDF / Print |
| `Alt+Left` / `Alt+Right` | Navigate Back / Forward |
| `C` / `J` / `K` / `S` / `P` / `X` | All Tasks: New / Move / Status / Priority / Select |

---

## Architecture

```text
Nyatat/
├── crates/
│   ├── nyatat-core/        # Pure Rust vault engine (parser, SQLite FTS5/graph, Zstd snapshots, Notion importer, smart input)
│   └── nyatat-mcp/         # Standalone stdio MCP server (7 tools, respects .nyatatignore & symlink guards)
├── src-tauri/              # Tauri 2 shell, IPC commands, notify watcher, OS tray, reminders & AI streaming
├── src/                    # React 19 + TypeScript + Zustand + Tiptap + Tailwind CSS v4 frontend
└── docs/screenshots/       # Showcase screenshots
```

---

## Getting Started

### Prerequisites
- **Node.js** 20+ & **pnpm**
- **Rust** toolchain (`rustup`, `cargo`)
- **Tauri 2** system dependencies ([Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Development
```bash
pnpm install
pnpm tauri dev
```

### Build Production Installer & `nyatat-mcp`
```bash
pnpm tauri build
cargo build --release -p nyatat-mcp
```

### Connect `nyatat-mcp` to an MCP Client
```json
{
  "mcpServers": {
    "nyatat": {
      "command": "/path/to/nyatat-mcp",
      "args": ["--workspace", "/path/to/your/notes"]
    }
  }
}
```

### Verification Suite
All automated checks pass across Rust and TypeScript (**201 automated tests**):
- **Frontend (`vitest run`)**: 17 test files, **105 tests passed** (`tsc --noEmit`: 0 errors)
- **Rust (`cargo test --workspace`)**: **96 tests passed** (`nyatat_core`: 38, `nyatat`: 48, `phase2_integration`: 3, `phase3_integration`: 3, `nyatat_mcp`: 4; `cargo clippy --all-targets -- -D warnings`: 0 warnings)

---

## Roadmap

- [x] **Phase 1**: Local-first `.md` storage, SQLite FTS5 index, Tiptap WYSIWYG + Raw Mode, Wikilinks & Backlinks
- [x] **Phase 2**: Folder Views (List / Table / Kanban), All Tasks, Daily Notes, Smart Input & Local-First AI
- [x] **Phase 3**: Split View, Zstd Snapshots, Conflict Banner, Notion `.zip` Importer, `nyatat-mcp` & Health Diagnostics
- [x] **Phase 4**: Filter & Sort, Custom Kanban Columns, Sidebar Drag & Drop, Knowledge Graph, Task Calendar & Recurring Tasks
- [x] **Phase 5**: Git Auto-Sync, Saved Filter Views, Tag Explorer, Local Graph, Obsidian Callouts & GitHub Actions CI/CD

---

## License

MIT
