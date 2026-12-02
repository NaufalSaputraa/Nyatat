# NYATAT — Dokumen Desain & Spesifikasi Arsitektur Standar Emas

> **Status Dokumen:** Disetujui / Approved (2026-11-30 — Siap Implementasi) *(Supersedes [spesifikasi_teknis_prd_nyatat_v0_1.md](file:///d:/Coding/Nyatat/spesifikasi_teknis_prd_nyatat_v0_1.md))*.  
> **Pendekatan Terpilih:** **Pendekatan A** — Tauri v2 + Tiptap v3 (`@tiptap/markdown`) + `.md`-Native BYOF + SQLite WAL (`FTS5`, `page_tasks`, `reminder_at`) + Local Snapshots + BYOK AI + `nyatat-mcp`.  
> **Aturan Keras (*Hard Gate*):** Jangan menulis kode produk, melakukan *scaffolding* proyek, atau menginstal dependensi sebelum dokumen desain ini disetujui dan dilanjutkan ke tahap *implementation plan*.

---

## 1. Tujuan, Latar Belakang & Ruang Lingkup

### 1.1 Mengapa Nyatat Dibangun (*Intent & Why*)
Nyatat dibangun pertama kali sebagai *daily driver* pribadi untuk fase pengujian nyata, berangkat dari tiga gesekan utama pada aplikasi catatan dan tugas saat ini:
1. **Notion** memiliki UX blok, properti visual, dan tampilan database (*Table / Kanban*) yang intuitif—tetapi paket *Free*-nya terlalu membatasi (paywall AI, riwayat versi 7 hari), dan aplikasi desktop berbasis Electron terasa berat serta kurang *smooth*.
2. **Obsidian** kuat di penyimpanan lokal `.md`, tetapi kurva belajarnya terlalu teknis dan membutuhkan banyak konfigurasi plugin untuk alur kerja tugas harian.
3. **Standar Nyatat:** Satu ruang kerja desktop native yang **terasa ramah & visual seperti Notion/Craft**, **secepat dan setajam Linear/Octarine**, **100% portabel di folder `.md` lokal** dengan **riwayat versi lokal (Snapshots)**, **Smart Input 2-Tier + Notifikasi Desktop**, **BYOK AI + MCP**, dan **keamanan zero-egress tingkat industri**.

### 1.2 Goals, Non-Goals & Anti-Goals
* **Goals:**
  * UX editor blok visual ala Notion (drag handle `⋮⋮`, toggle, slash menu, properti visual, *Find & Replace*, *Smart Paste*, tanpa memaksa pengguna melihat Markdown mentah).
  * Sistem *Task* gabungan: Folder Views (**List / Table / Kanban Board**) + **Global `All Tasks`** (Page Tasks + inline `- [ ]`) + **Daily Note (`Today`)** + **Smart Input 2-Tier & Desktop Reminders**.
  * **Zero Data Loss:** Atomic write tahan Windows, **Local Snapshots (`zstd`)** dengan *Version History & Diff Restore*, serta pemulihan otomatis jika SQLite korup.
  * **1-Click Notion ZIP Importer** agar migrasi dari Notion langsung mulus.
  * AI bawaan **BYOK** (Gemini, OpenAI-compatible, atau Ollama lokal) dengan **Local-Only Lock** & `.nyatatignore`, plus server **`nyatat-mcp`**.
  * Skala hingga **10.000+ file `.md`** tetap 60fps via virtualisasi UI dan background diff indexing.
* **Non-Goals (di luar cakupan rilis awal):**
  * Server *cloud sync* berbayar atau kolaborasi *multiplayer real-time* (CRDT/Yjs).
  * Aplikasi *mobile* (iOS/Android).
  * Formula/Rollup relasional kompleks ala Notion Database penuh.
  * Ekosistem *plugin marketplace* pihak ketiga.
* **Anti-Goals (Kondisi Gagal Meski Secara Teknis Berjalan):**
  * Aplikasi terasa berat, *laggy*, atau boros RAM seperti aplikasi Electron.
  * Memaksa pengguna memahami sintaks Markdown/YAML untuk sekadar mencatat atau memindahkan *task*.
  * **Polusi Frontmatter Diam-Diam:** Menyuntikkan blok YAML `---` secara paksa ke file `.md` polos ketika pengguna hanya mengedit teks biasa.
  * Mematahkan *backlinks* setiap kali file disimpan (`INSERT OR REPLACE`) atau diganti namanya (`rename_note`).
  * Mengirim isi catatan sensitif ke AI cloud secara diam-diam tanpa persetujuan eksplisit pengguna.

---

## 2. Perbandingan Pendekatan Arsitektur

| Pendekatan | Ringkasan Teknis | Trade-off Utama | Keputusan |
|---|---|---|---|
| **A. Tauri v2 + Tiptap v3 (`@tiptap/markdown`) + `.md` Native** | Sumber kebenaran 100% file `.md` lokal (BYOF). Editor Tiptap v3 dengan `@tiptap/markdown` resmi + drag handle + toggle. SQLite WAL mengindeks FTS5, properti, link, dan *inline task*. | *Sweet spot* terbaik: rasa visual ala Notion tetap didapat sambil menjaga file `.md` portabel untuk VS Code, Git, dan MCP. Membutuhkan tes *round-trip idempotency* Markdown yang ketat. | **Dipilih** |
| **B. Tauri v2 + BlockNote + JSON Primer** | Editor BlockNote siap pakai. Dokumen disimpan sebagai JSON internal, `.md` hanya sebagai ekspor/impor *lossy*. | Cepat terasa seperti Notion, tetapi mengorbankan prinsip BYOF `.md` dua arah (edit dari VS Code/Git rusak) dan fitur BlockNote XL (PDF/Typst/multi-column) berlisensi GPL-3.0 / komersial. | Ditolak |
| **C. Tauri v2 + CodeMirror 6 Live Preview** | Editor teks CodeMirror 6 ala Obsidian yang mendekorasi sintaks Markdown secara *inline* tanpa AST terpisah. | 100% *lossless* Markdown dan sangat ringan, tetapi nuansa penggunaannya tetap terasa seperti editor teks teknis ala Obsidian; *drag-and-drop* blok & tabel WYSIWYG sulit senyaman Notion. | Ditolak |

---

## 3. Invarian Arsitektur, Keamanan & Threat Model (*Non-Negotiable Rules*)

### 3.1 Integritas Data & Penyimpanan
1. **Pemisahan Total Data vs Indeks vs Snapshot vs Kredensial:**
   * Folder *workspace* pengguna (BYOF) hanya berisi file teks (`.md`, `.nyatat/workspace.json`, `.nyatatignore`) dan media (`assets/`).
   * Indeks SQLite (`index.db`), **Local Snapshots (`snapshots/`)**, dan **Log terstruktur (`logs/`)** wajib berada di `<OS App Cache Dir>/nyatat/`.
   * **Kredensial AI (API Key) DILARANG disimpan di dalam folder workspace.** API key disimpan via OS Keyring (`keyring` crate) dengan *fallback* terisolasi di `<OS App Config Dir>/nyatat/`.
2. **Path Traversal & Symlink Escape Guard:**
   * Seluruh *command* IPC hanya menerima path relatif POSIX. Backend Rust wajib melakukan kanonisasi path (`dunce::canonicalize` / `std::fs::canonicalize`) dan menolak *symlink* atau Windows *junction* yang keluar dari *canonical root* workspace (`AppError::SymlinkEscape`).
   * Batas ukuran file: maksimal **10 MB** per file `.md` dan **50 MB** per aset biner (`AppError::FileTooLarge`).
3. **Atomic Write Tahan Windows (`tempfile` + Retry Backoff):**
   * Wajib menulis ke `tempfile::NamedTempFile` di direktori yang sama, memanggil `sync_all()`, lalu `persist()`.
   * Dibungkus *retry backoff* singkat (maksimal 5 kali, jeda 20–50 ms) untuk mengatasi lock sesaat dari Windows Defender, Google Drive Desktop, atau Syncthing (`ERROR_SHARING_VIOLATION` / `ACCESS_DENIED`).
4. **Optimistic Concurrency Control, Write Serializer & Normalisasi LF:**
   * Semua file `.md` yang disimpan dinormalisasi ke `\n` (LF) dan UTF-8 tanpa BOM.
   * `save_note` dan `toggle_inline_task` wajib membawa `expected_hash` (SHA-256). Ketidakcocokan mengembalikan `AppError::ConflictDetected { diskHash, diskContent }`.
   * **Per-Note Write Serializer:** `editorStore` mengantrekan seluruh operasi tulis per `relPath` secara sekuensial (`save_note` dan `update_note_properties` melakukan flush tertunda terlebih dahulu dan memperbarui `baseHash` secara sinkron) agar auto-save debounce 800 ms tidak pernah bertabrakan dengan ubah properti dan memicu `CONFLICT_DETECTED` palsu.
5. **Zero Silent Frontmatter Pollution & Raw YAML Preservation:**
   * Jangan pernah menyuntikkan YAML `---` ke file `.md` polos hanya karena user mengedit body teks.
   * `nyatat-core` menyimpan blok `raw_frontmatter` mentah. Jika properti tidak berubah, tulis ulang YAML mentah asli secara *byte-identical*. Jika properti berubah, gunakan **`serde_yaml_ng`** (menggantikan `serde_yaml` yang *deprecated*) sambil mempertahankan seluruh *key* asing (`aliases`, `author`, dll.).
   * **Sanitasi Judul Windows (*Settled Call*):** Judul di atas editor terhubung ke nama file (`.md`). Jika judul mengandung karakter ilegal OS Windows (`: ? / \ * " < > |`), nama file disanitasi otomatis (`Meeting: Review Q4?` → `Meeting - Review Q4.md`) dan **hanya pada kasus ini** judul tampilan lengkap ditulis ke frontmatter `title:`.
6. **True UPSERT SQLite & Pelestarian Backlinks:**
   * **DILARANG `INSERT OR REPLACE INTO pages`** (memicu `DELETE` → `ON DELETE SET NULL` yang menghapus backlinks). Wajib `INSERT INTO pages (...) VALUES (...) ON CONFLICT(id) DO UPDATE SET ...`.
   * Transisi ID deterministik (`sha256(rel_path)`) ke ULID baru dilakukan lewat `UPDATE pages SET id = ?new WHERE id = ?old` dalam transaksi dengan `ON UPDATE CASCADE`.
7. **Safe Rename (`rename_note` & `rename_folder`):**
   * Memindahkan file/folder secara atomik, memperbarui SQLite, dan menulis ulang referensi `[[Nama Lama]]` / `[[path/lama]]` di seluruh file perujuk (mempertahankan `#heading` dan `|alias`).

### 3.2 Keamanan Tauri v2 (*Zero-Egress WebView & Sanitization*)
8. **Custom Asset URI Scheme (`http://nyatat-asset.localhost/` & `nyatat-asset://localhost/`):**
   * DILARANG membuka Tauri `assetProtocol` ke `$HOME/**/*`. Rust mendaftarkan protokol custom `nyatat-asset` yang **hanya** melayani file terverifikasi di dalam `<active_workspace>/assets/` dengan validasi MIME & header `X-Content-Type-Options: nosniff`.
   * **URL Lintas-OS (*Tauri v2 WebView2 Rule*):** `useHttpsScheme` dikunci permanen ke `false` di `tauri.conf.json`. Di Windows WebView2, URL aset menggunakan **`http://nyatat-asset.localhost/<filename>`**; di macOS/Linux menggunakan **`nyatat-asset://localhost/<filename>`** (dibentuk oleh helper platform-aware di Rust).
9. **Zero-Egress WebView CSP:**
   * Konfigurasi `tauri.conf.json`:
     ```text
     default-src 'self'; script-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' nyatat-asset: http://nyatat-asset.localhost blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:
     ```
   * Karena seluruh panggilan BYOK AI berjalan di Rust (`reqwest`), WebView memiliki **nol akses jaringan eksternal**.
10. **Least-Privilege Per-Window Capabilities (`src-tauri/capabilities/`):**
    * `main.json` untuk jendela utama dan `quick-capture.json` untuk jendela *Quick Capture* terpisah. Jendela *Quick Capture* **hanya** diizinkan memanggil `parse_smart_input`, `smart_capture`, `ai_parse_smart_input`, dan `get_workspace_tree` (tidak bisa membaca/menghapus catatan acak atau mengubah pengaturan AI).
11. **Sanitasi Link, HTML & FTS5 Bebas XSS:**
    * Klik tautan eksternal di editor hanya mengizinkan skema `https:`, `http:`, dan `mailto:` (memblokir `javascript:`, `file:`, `cmd:`).
    * HTML mentah dari Markdown/paste disanitasi (menghapus `<script>`, `<iframe>`, `on*=` sambil mempertahankan `<details>/<summary>`).
    * FTS5 `snippet()` menggunakan delimiter kontrol `\u0001` / `\u0002` agar frontend merender `<mark>` sebagai elemen React murni (**nol `dangerouslySetInnerHTML`**).
12. **Raw IPC Aset, Safe Shutdown & Zero Business Logic di React:**
    * `save_asset` mengirim `Uint8Array` via Tauri v2 **Raw IPC** (`tauri::ipc::Request` + header `x-ext`, `x-note-rel-path`) dan menghitung path relatif dinamis sesuai kedalaman folder.
    * Auto-save tertunda (800 ms) di-flush melalui `getCurrentWindow().onCloseRequested` (bukan `beforeunload`).
    * Seluruh parsing, hashing, query SQLite, I/O atomik, dan HTTP streaming AI berjalan di Rust.

---

## 4. Arsitektur Cargo Workspace & Struktur Proyek

```text
nyatat/
├── Cargo.toml                            # Cargo workspace root
├── package.json
├── tsconfig.json
├── tailwind.config.ts
├── vite.config.ts
├── index.html                            # Main window entry
├── quick-capture.html                    # Lazy Smart Input / Quick Capture entry
├── crates/
│   ├── nyatat-core/                      # Library crate bersama (Tauri + MCP)
│   │   ├── Cargo.toml
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── error.rs                  # Unified AppError
│   │       ├── models.rs                 # DTOs (NoteDocument, TaskItem, SmartInputPreview, SnapshotEntry, dll.)
│   │       ├── fs_ops.rs                 # Path & symlink guard, tempfile+retry atomic write, .nyatatignore, trash
│   │       ├── parser.rs                 # Raw YAML split, serde_yaml_ng, [[links]], - [ ] inline tasks, plain_text
│   │       ├── smart_input.rs            # Tier-1 deterministic ID+EN natural language parser
│   │       ├── snapshots.rs              # Zstd compressed pre-save snapshots + diff/restore + LRU pruning
│   │       ├── importer.rs               # 1-Click Notion ZIP Importer (UUID strip, CSV->MD, asset rewrite)
│   │       └── db.rs                     # SQLite WAL, user_version, corrupt auto-recovery, weighted FTS5, tasks
│   └── nyatat-mcp/                       # Binary crate MCP server (stdio JSON-RPC)
│       ├── Cargo.toml
│       └── src/main.rs
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json                   # Strict Zero-Egress CSP + Tray Icon config
│   ├── capabilities/
│   │   ├── main.json                     # Full workspace permissions for main window
│   │   └── quick-capture.json            # Minimal least-privilege permissions for quick-capture window
│   └── src/
│       ├── main.rs
│       ├── lib.rs                        # Plugins (dialog, global-shortcut, notification), nyatat-asset://, Tray
│       ├── state.rs
│       ├── watcher.rs                    # notify-debouncer-mini (300ms) + self-write suppression
│       ├── reminder.rs                   # 30s tokio background ticker -> OS notification
│       ├── ai.rs                         # BYOK AI streaming + Local-Only Lock + Keyring + Tier-2 AI Parse
│       ├── quick_capture.rs              # Global shortcut Ctrl+Alt+N & lazy window lifecycle
│       └── commands/
│           ├── mod.rs
│           ├── workspace.rs              # open_workspace, get_workspace_tree, rebuild_index, daily_note, diagnostics
│           ├── notes.rs                  # read_note, save_note, create_note, rename_note/folder, delete_*, save_asset
│           ├── tasks.rs                  # list_folder_items, list_all_tasks, toggle_inline_task, convert_to_task, smart_capture
│           ├── snapshots.rs              # list_snapshots, diff_snapshot, restore_snapshot, import_notion_zip
│           ├── search.rs                 # search_notes, get_backlinks, resolve_wikilink
│           └── ai.rs                     # ai_stream_inline, ai_ask_workspace, ai_parse_smart_input, ai_config
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── quick-capture.tsx
    ├── i18n/                             # Kamus UI terstruktur (id.ts, en.ts)
    ├── types/ipc.ts
    ├── lib/
    │   ├── tauri.ts
    │   ├── markdown.ts                   # Tiptap v3 @tiptap/markdown + custom tokenizers + URL/HTML sanitizer
    │   └── sanitize.ts                   # XSS-safe FTS5 snippet splitter & external URL whitelist
    ├── stores/
    │   ├── workspaceStore.ts             # Workspace, tree, tabs & history, folderViews, theme, pinned, trayPref
    │   ├── editorStore.ts                # Active note, rawContent, baseHash, isDirty, mode, conflictState
    │   ├── taskStore.ts                  # Sequential per-file queue, filter/sort, bulk selection, undo stack
    │   └── aiStore.ts                    # Provider config, localOnlyLock, opt-in context chips, stream state
    ├── components/
    │   ├── layout/                       # AppShell, Sidebar, TopBar (Tabs + Back/Forward), SidePeekDrawer, ErrorBoundary
    │   ├── sidebar/                      # WorkspaceSwitcher, VirtualFileTree, MiniCalendar, PinnedList, AllTasksNav
    │   ├── editor/                       # TiptapEditor (DragHandle, SlashMenu, Details, Callout, KaTeX, WikiLink, FindReplace), PropertiesPanel, MiniTOC, BacklinksPanel, SnapshotDrawer, RawEditor
    │   ├── views/                        # FolderViewHeader, VirtualTableView, KanbanBoard (@dnd-kit + KeyboardSensor), VirtualAllTasksView, DailyNoteView
    │   ├── capture/                      # SmartInputModal (Live Preview Chips + Tier-2 AI Parse)
    │   ├── ai/                           # InlineAIMenu (Diff Preview), AskAIPanel (Opt-in Context), AISettingsModal
    │   ├── modals/                       # NotionImportModal, DiagnosticsModal, CommandPalette (Ctrl+K)
    │   └── banners/                      # ExternalConflictBanner, IndexProgressBanner
    └── styles/
        ├── globals.css                   # Calm Precision v2 (Warm Editorial Light & Linear Dark, WCAG 2.2 AA)
        └── print.css
```

### Tata Letak Penyimpanan Disk
* **Di dalam Workspace BYOF (aman di-sync Git / Syncthing / Drive):**
  * `.nyatat/workspace.json` (`theme`, `pinnedPaths`, `lastOpenedPath`, `folderViews`, `minimizeToTray`).
  * `.nyatatignore` *(opsional, sintaks `.gitignore` untuk mengecualikan folder/file sensitif)*.
  * `assets/<sha256-16char>.<ext>`, `Daily/YYYY-MM-DD.md`, `Templates/*.md`, serta seluruh `.md` pengguna.
* **Di luar Workspace (`<OS App Cache Dir>/nyatat/`):**
  * `workspaces/<sha256-16char-of-root>/index.db` (+ `-wal`, `-shm`).
  * `snapshots/<sha256-16-of-root>/<sha256-16-rel-path>/<timestamp>.md.zst` (maks 30 versi/file, LRU total 100 MB).
  * `logs/nyatat.YYYY-MM-DD.log` (rotasi harian, maks 5 MB × 3 file, tanpa PII/isi catatan/API key).
* **Di OS Keyring / App Config Dir (`<OS App Config Dir>/nyatat/`):**
  * `app.json` (`lastWorkspace`, preferensi UI, konfigurasi provider AI tanpa key) + API key di OS Keyring.

---

## 5. Skema Database Indeks SQLite (`index.db`) & Pemulihan Mandiri

Pragma wajib pada setiap koneksi (`nyatat-core` dan `nyatat-mcp`):
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA busy_timeout = 5000;
```
* **Versioning & Corrupt Auto-Recovery:** Setiap inisialisasi memeriksa `PRAGMA user_version` (v1) dan menjalankan `PRAGMA quick_check(1)` ringan. Jika terjadi `SQLITE_CORRUPT` atau versi tidak cocok, `index.db` dipindahkan ke `index.db.corrupt.<ts>` dan dibangun ulang otomatis di latar belakang tanpa *crash loop*.

### 5.1 DDL Lengkap
```sql
CREATE TABLE IF NOT EXISTS workspace_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
    id               TEXT PRIMARY KEY,           -- ULID dari frontmatter atau sha256(rel_path)
    rel_path         TEXT NOT NULL UNIQUE,
    folder_path      TEXT NOT NULL DEFAULT '',
    title            TEXT NOT NULL,
    icon             TEXT,
    has_frontmatter  INTEGER NOT NULL DEFAULT 0,
    frontmatter_json TEXT NOT NULL DEFAULT '{}',
    plain_text       TEXT NOT NULL DEFAULT '',
    word_count       INTEGER NOT NULL DEFAULT 0,
    content_hash     TEXT NOT NULL,
    is_pinned        INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT,
    updated_at       TEXT,
    reminder_at      TEXT,                       -- ISO-8601 UTC jadwal notifikasi desktop
    reminder_fired   INTEGER NOT NULL DEFAULT 0,
    file_mtime_ms    INTEGER NOT NULL,
    file_size        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pages_rel_path    ON pages(rel_path);
CREATE INDEX IF NOT EXISTS idx_pages_folder_path ON pages(folder_path);
CREATE INDEX IF NOT EXISTS idx_pages_pinned      ON pages(is_pinned) WHERE is_pinned = 1;
CREATE INDEX IF NOT EXISTS idx_pages_title       ON pages(lower(title));
CREATE INDEX IF NOT EXISTS idx_pages_reminder    ON pages(reminder_at) WHERE reminder_at IS NOT NULL AND reminder_fired = 0;

CREATE TABLE IF NOT EXISTS page_properties (
    page_id    TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    prop_key   TEXT NOT NULL,
    prop_value TEXT NOT NULL,
    prop_type  TEXT NOT NULL DEFAULT 'string',
    PRIMARY KEY (page_id, prop_key, prop_value)
);

CREATE INDEX IF NOT EXISTS idx_props_key_val ON page_properties(prop_key, prop_value);

CREATE TABLE IF NOT EXISTS page_tasks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id        TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    line_index     INTEGER NOT NULL,
    raw_text       TEXT NOT NULL,
    is_done        INTEGER NOT NULL DEFAULT 0,
    due_date       TEXT,
    reminder_at    TEXT,
    reminder_fired INTEGER NOT NULL DEFAULT 0,
    priority       TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_page     ON page_tasks(page_id);
CREATE INDEX IF NOT EXISTS idx_tasks_done     ON page_tasks(is_done, due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_reminder ON page_tasks(reminder_at) WHERE reminder_at IS NOT NULL AND reminder_fired = 0;

CREATE TABLE IF NOT EXISTS page_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    source_page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    target_raw     TEXT NOT NULL,
    target_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL ON UPDATE CASCADE,
    link_type      TEXT NOT NULL DEFAULT 'wikilink',
    heading_anchor TEXT,
    context_line   TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_links_source ON page_links(source_page_id);
CREATE INDEX IF NOT EXISTS idx_links_target ON page_links(target_page_id);
CREATE INDEX IF NOT EXISTS idx_links_raw    ON page_links(lower(target_raw));

CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
    page_id UNINDEXED,
    title,
    tags,
    plain_text,
    tokenize = 'unicode61 remove_diacritics 2'
);
```

### 5.2 Aturan Transaksi `upsert_page` & Weighted FTS5 Ranking
* Jika `existing_id != new_id` pada `rel_path` yang sama, jalankan `UPDATE pages SET id = ?new WHERE id = ?old` terlebih dahulu agar `ON UPDATE CASCADE` menjaga relasi `page_links`, `page_properties`, dan `page_tasks`.
* Gunakan `INSERT INTO pages (...) VALUES (...) ON CONFLICT(id) DO UPDATE SET ...` (mempertahankan `reminder_fired` jika `reminder_at` tidak berubah).
* Query pencarian `Ctrl+K` menggunakan pembobotan FTS5 **`bm25(pages_fts, 0.0, 10.0, 5.0, 1.0)`** (kecocokan judul 10× lebih tinggi dari isi teks, tags 5×) dengan dukungan *prefix search* aman (`term*`).
* **Anti-Spam Notifikasi saat `rebuild_index` / Scan Awal:** Saat membangun ulang indeks atau memindai file baru/lama pertama kali, setiap `reminder_at` yang sudah melewati jendela tenggang 15 menit (`reminder_at < now_utc - 15m`) atau `is_done == 1` langsung diinisialisasi dengan `reminder_fired = 1` (tetap tampil di grup `Overdue`, tanpa memicu spam notifikasi OS).

---

## 6. Kontrak Tauri IPC Lengkap (Errors, DTOs, Commands & Events)

### 6.1 Unified Error Model (`crates/nyatat-core/src/error.rs` & `src/types/ipc.ts`)
```typescript
export type AppError =
  | { code: "WORKSPACE_NOT_OPEN"; message: string }
  | { code: "INVALID_PATH"; message: string }
  | { code: "SYMLINK_ESCAPE"; message: string }
  | { code: "IGNORED_PATH"; message: string }
  | { code: "FILE_TOO_LARGE"; message: string; maxBytes: number }
  | { code: "NOT_FOUND"; message: string }
  | { code: "CONFLICT_DETECTED"; message: string; diskHash: string; diskContent: string }
  | { code: "INVALID_LINE_TASK"; message: string }
  | { code: "IO_ERROR"; message: string }
  | { code: "DB_ERROR"; message: string }
  | { code: "PARSE_ERROR"; message: string }
  | { code: "AI_ERROR"; message: string }
  | { code: "NETWORK_BLOCKED"; message: string };
```

### 6.2 Core DTOs (`src/types/ipc.ts`)
```typescript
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
  icon?: string | null;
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

export interface TaskItem {
  kind: "page" | "inline";
  pageId: string;
  relPath: string;
  pageTitle: string;
  lineIndex?: number;
  title: string;
  status: string;
  isDone: boolean;
  priority: "high" | "medium" | "low" | null;
  dueDate: string | null;
  reminderAt: string | null;
  tags: string[];
  contentHash: string;
}

export interface ToggleTaskResult {
  newContentHash: string;
  isDone: boolean;
}

export interface SmartInputPreview {
  kind: "task" | "reminder" | "note";
  title: string;
  dueDate: string | null;
  reminderAt: string | null;
  priority: "high" | "medium" | "low" | null;
  tags: string[];
  targetFolder: string;
}

export interface SnapshotEntry {
  snapshotId: string;
  createdAt: string;
  reason: "periodic" | "pre_conflict" | "pre_ai" | "pre_delete";
  sizeBytes: number;
}

export interface SearchHit {
  pageId: string;
  relPath: string;
  title: string;
  snippetTokens: Array<{ text: string; highlight: boolean }>;
  score: number;
}

export interface BacklinkItem {
  sourcePageId: string;
  sourceRelPath: string;
  sourceTitle: string;
  contextLine: string;
}

export interface ImportSummary {
  importedPages: number;
  importedDatabases: number;
  importedAssets: number;
  rewrittenLinks: number;
  warnings: string[];
}

export interface HealthDiagnostics {
  totalPages: number;
  totalTasks: number;
  indexSizeBytes: number;
  snapshotSizeBytes: number;
  ftsLatencyMs: number;
  lastErrors: string[];
}
```

### 6.3 Daftar Tauri Commands (Frontend → Rust)

| Kategori | Command | Input | Return | Perilaku Wajib |
|---|---|---|---|---|
| **Workspace** | `open_workspace` | `{ path: string }` | `WorkspaceInfo` | Validasi root, buka `index.db` (< 200 ms, auto-recover jika korup), jalankan background diff scan `(mtime, size)`, mulai watcher & reminder ticker. |
| | `get_workspace_tree` | `—` | `FileTreeNode[]` | Pohon folder/file `.md` (hormati `.nyatatignore`, sembunyikan `.git`, `.nyatat`, `assets`). |
| | `rebuild_index` | `—` | `{ totalPages: number; elapsedMs: number }` | Kosongkan tabel indeks dan pindai ulang seluruh `.md` dalam satu transaksi batch. |
| | `open_daily_note` | `{ date?: string }` | `NoteDocument` | Buka atau buat `Daily/YYYY-MM-DD.md` secara atomik. |
| | `migrate_incomplete_tasks` | `{ fromDate: string; toDate: string }` | `{ movedCount: number }` | Salin `- [ ]` yang belum selesai dari Daily Note sebelumnya ke Daily Note target. |
| **Notes** | `read_note` | `{ relPath: string }` | `NoteDocument` | Baca file (guard traversal + symlink + 10 MB cap), hitung `contentHash`, pisahkan frontmatter & body. |
| | `save_note` | `{ relPath: string; expectedHash: string; bodyMarkdown?: string; rawContent?: string; properties?: Record<string, unknown> }` | `SaveNoteResult` | Validasi `expectedHash`. Mode `Doc` mengirim `bodyMarkdown` sehingga Rust menyambung `raw_frontmatter` asli secara *byte-identical*; mode `Raw` mengirim `rawContent`. Buat snapshot periodik bila perlu; atomic write + true UPSERT. |
| | `create_note` | `{ folderRelPath: string; title: string; templateRelPath?: string }` | `NoteDocument` | Sanitasi nama file Windows, tangani bentrok (`Judul-2.md`), pakai template jika ada, tanpa menyuntik frontmatter tak perlu. |
| | `rename_note` / `rename_folder` | `{ oldRelPath: string; newRelPath: string }` | `{ newRelPath: string; updatedLinks: number }` | Pindah atomik + sanitasi Windows (`title:` fallback jika perlu) + tulis ulang `[[Wiki-links]]` di file perujuk. |
| | `delete_note` / `delete_folder` | `{ relPath: string }` | `void` | Buat snapshot `pre_delete`, pindahkan ke OS Trash (`trash::delete`), hapus dari SQLite. |
| | `save_asset` | *Raw IPC* (`Uint8Array` + `x-ext`, `x-note-rel-path`) | `{ relPath: string; assetUrl: string }` | Cap 50 MB, simpan ke `assets/<hash16>.<ext>`, kembalikan path relatif dinamis & URL `nyatat-asset://`. |
| **Tasks & Smart Input** | `list_folder_items` | `{ folderRelPath: string }` | `TaskItem[]` | Daftar catatan anak langsung di folder (`folder_path = ?`) untuk `List/Table/Kanban`. |
| | `list_all_tasks` | `—` | `TaskItem[]` | Gabungan Page Tasks + `page_tasks` inline checklists. |
| | `toggle_inline_task` | `{ relPath: string; lineIndex: number; expectedHash: string }` | `ToggleTaskResult` | Validasi baris `- [ ]` / `- [x]`, balik secara atomik, kembalikan `newContentHash`. |
| | `update_note_properties` | `{ relPath: string; patch: Record<string, unknown>; expectedHash: string }` | `SaveNoteResult` | Modifikasi properti frontmatter via `serde_yaml_ng` (preservasi key asing). |
| | `convert_to_task` | `{ sourceRelPath: string; lineIndex: number; expectedHash: string }` | `{ taskNote: NoteDocument; updatedSourceHash: string }` | Buat `.md` baru di `Tasks/` (`status: To Do`) dan ganti baris sumber menjadi `[[Nama Task]]`. |
| | `parse_smart_input` | `{ text: string }` | `SmartInputPreview` | Parser Tier-1 deterministik ID+EN (`< 1 ms`). |
| | `smart_capture` | `{ items: SmartInputPreview[] }` | `{ createdPaths: string[] }` | Simpan satu atau banyak item (Task/Reminder/Note) secara atomik. |
| **Snapshots & Import** | `list_snapshots` / `diff_snapshot` / `restore_snapshot` | `{ relPath: string; snapshotId?: string }` | `SnapshotEntry[]` / `{ diff: string }` / `NoteDocument` | Baca & pulihkan riwayat versi lokal terkompresi `zstd`. |
| | `import_notion_zip` | `{ zipPath: string; targetFolder: string }` | `ImportSummary` | Impor ekspor Notion `.zip` (strip UUID, CSV→`.md`, media→`assets/`). |
| **Search & Diagnostics** | `search_notes` | `{ query: string; tag?: string; status?: string; limit?: number }` | `SearchHit[]` | Weighted `bm25` + XSS-safe delimiter tokens. |
| | `get_backlinks` / `resolve_wikilink` | `{ pageId }` / `{ targetRaw }` | `BacklinkItem[]` / `{ relPath: string } \| null` | Resolusi link & panel backlinks. |
| | `get_health_diagnostics` | `—` | `HealthDiagnostics` | Statistik indeks, latensi FTS5, & ekspor bundel diagnostik ter-sanitasi. |
| **AI** | `ai_stream_inline` / `ai_ask_workspace` / `ai_parse_smart_input` | `{ prompt, contextRelPaths?, channel }` | Stream `AiStreamEvent` / `SmartInputPreview[]` | Hormati `.nyatatignore` & `Local-Only Lock` (blokir non-localhost jika aktif). |

### 6.4 Daftar Tauri Events (Rust → Frontend)

| Event Name | Payload | Aksi di Frontend |
|---|---|---|
| `nyatat://file-changed` | `{ relPath: string; newHash: string; source: 'external' \| 'self' }` | Auto-reload jika `!isDirty` & `external`; tampilkan `ExternalConflictBanner` jika `isDirty`. |
| `nyatat://file-deleted` | `{ relPath: string }` | Perbarui tree; tandai *Deleted on Disk* jika sedang dibuka. |
| `nyatat://tree-updated` | `FileTreeNode[]` | Perbarui pohon folder di `workspaceStore`. |
| `nyatat://index-progress` | `{ processed: number; total: number; done: boolean }` | Tampilkan indikator progres tipis saat pemindaian workspace besar (10.000+ file). |
| `nyatat://reminder-due` | `{ title: string; relPath: string; reminderAt: string }` | Tampilkan banner pengingat di dalam aplikasi & tandai badge `Today`. |
| `nyatat://quick-capture-open` | `—` | Fokuskan input *Smart Input* pada jendela *Quick Capture*. |

---

## 7. Desain Produk, Smart Input & Sistem UI/UX (*Calm Precision v2*)

### 7.1 Editor Blok Ramah Pengguna & *Writing Delight*
* **Tiptap v3 + `@tiptap/markdown` resmi (`^3.35.1`):**
  * `@tiptap/extension-drag-handle` (`⋮⋮` drag untuk ubah urutan, klik untuk *Turn Into*, *Duplicate*, *Delete*), `@tiptap/extension-details` (Toggle `<details><summary>`), `@tiptap/extension-mathematics` (KaTeX `$...$` & `$$...$$` lokal offline), TaskList, Table, CodeBlock Lowlight, dan custom tokenizers untuk Callout (`> [!NOTE|TIP|WARNING]`) serta `[[Wiki-links]]`.
  * **Custom Node `NyatatImage` (Portabilitas `.md`):** Menyimpan `markdownSrc` relatif portabel (mis. `../assets/<hash>.png`) untuk `renderMarkdown`, dan hanya menerjemahkannya ke URL platform (`http://nyatat-asset.localhost/...` di Windows, `nyatat-asset://localhost/...` di macOS/Linux) pada layer render `<img>` agar file `.md` tetap 100% portabel.
* **Ergonomi Penulisan Modern:**
  * **In-Note Find & Replace (`Ctrl+F` / `Ctrl+H`):** Berfungsi mulus di mode `Doc` maupun `Raw`.
  * **URL-on-Selection Smart Paste:** Menempelkan URL saat teks tersorot otomatis membentuk `[teks](url)` ala Notion.
  * **Footer Minimal:** Indikator status simpan halus + jumlah kata & estimasi waktu baca.
  * **Split View (Fase 3):** Opsi membuka 2 catatan berdampingan (*dual pane*) untuk referensi sambil menulis.

### 7.2 Sistem Task Gabungan, Daily Notes & Smart Input 2-Tier
* **Kualifikasi Page Task, Status & Inline Grammar (*Settled Calls*):**
  * File `.md` masuk ke `list_all_tasks` sebagai **Page Task** jika dan hanya jika memiliki key `status` di YAML frontmatter (catatan biasa tanpa `status` tidak membanjiri `All Tasks`).
  * Nilai `status` dapat dikustomisasi per folder di `folderViews[folderPath].kanbanColumns` (default: `["To Do", "In Progress", "Done"]`). `isDone = true` jika `status` cocok (*case-insensitive*) dengan `"done"`, `"completed"`, atau `"selesai"`.
  * **Inline Task Metadata Grammar:** Di dalam baris `- [ ] ...`, metadata diserialisasi dengan token ringkas `@due(YYYY-MM-DD)`, `@remind(YYYY-MM-DDTHH:mm)`, dan `!high` / `!medium` / `!low` (diabaikan di dalam blok kode; dijaga utuh oleh `@tiptap/markdown`).
  * **Edit Judul Halaman:** Mengedit judul besar di atas editor memanggil `rename_note` hanya pada event **`blur` atau `Enter`** (bukan per ketukan/debounce 800 ms) agar tidak memicu *filesystem churn*.
* **Folder Views (`List | Table | Kanban`) & Global `All Tasks`:**
  * Di `Table` & `All Tasks`: pintasan 1-tombol ala Linear/Octarine (**hanya aktif saat fokus tidak di dalam editor teks**): `C` (task baru), `J`/`K` (navigasi), `S` (status), `P` (prioritas), `X` (multi-select + bar melayang *Bulk Edit* & `Undo`).
  * `toggle_inline_task` berjalan lewat antrean sekuensial per-file di `taskStore` dengan propagasi `newContentHash` + toast **`Undo` 4 detik**.
  * *Kanban* mendukung **keyboard drag-and-drop** (`@dnd-kit` `KeyboardSensor`) dan kolom **"No Status"** (*collapsible*) bagi file `.md` polos.
* **`Today` Daily Note (`Daily/YYYY-MM-DD.md`) + Mini Calendar + `Templates/`:**
  * Mini Calendar di sidebar (dapat dilipat menjadi strip 1 minggu) dengan titik penanda tanggal bercatatan, *hover preview*, dan tombol 1-klik **"Pindahkan task belum selesai dari kemarin"**.
* **Hybrid 2-Tier Smart Input & Desktop Reminder Engine:**
  * **Target Penyimpanan `smart_capture` (*Settled Call*):** Saat menyimpan item berjenis `task` atau `reminder`, `smart_capture` membuat file `.md` baru di `targetFolder` (default `Tasks/`, atau `@Folder` yang ditentukan) dengan frontmatter `status: To Do`, `due_date`, `reminder_at`, `priority`, dan `tags`. Untuk jenis `note`, file dibuat di `Daily/YYYY-MM-DD.md` (append) atau `Inbox/` sesuai pilihan chip tujuan.
  * **Tier 1 (Rust `smart_input.rs`, `< 1 ms`, ID + EN):** Parsing real-time per ketukan menjadi *Live Preview Chips* yang bisa diklik untuk koreksi (`[🔔 Reminder ▾] [📅 Besok · 09:00] [!!! High] [#keuangan] · Tujuan: Tasks/`).
  * **Tier 2 (`Tab` / `✨ AI Parse`, BYOK AI):** Memecah *brain dump* multi-kalimat menjadi daftar kartu Task/Reminder/Note terstruktur dengan checkbox preview.
  * **Desktop Reminder (`reminder.rs` + `tauri-plugin-notification`):** *Ticker* 30 detik di Rust memicu notifikasi OS native hanya untuk `reminder_at` yang jatuh tempo dalam jendela tenggang 15 menit terakhir (`reminder_fired = 0`).
* **Kontrol Konteks `Ask AI` (*Settled Call*):**
  * Secara default untuk provider cloud, `Ask AI` bersifat **Strict Opt-In**: hanya mengirim catatan/folder yang dipilih eksplisit lewat chip (`+ Catatan Aktif`, `@Catatan`, `@Folder`). Untuk pencarian RAG FTS5 otomatis ke seluruh workspace, pengguna mengaktifkan chip toggle **`🔍 Cari Seluruh Workspace (RAG)`** (default `OFF` di cloud, default `ON` saat memakai Ollama / *Local-Only Lock*).
* **`nyatat-mcp` (Read-Write Shared Core):**
  * Mengekspos tool baca & tulis (`search_notes`, `read_note`, `create_note`, `update_note`, `list_tasks`, `update_task_status`, `toggle_inline_task`) menggunakan pipeline atomic write, `.nyatatignore`, dan SQLite WAL dari `nyatat-core`; menargetkan workspace via `--workspace <path>` → `NYATAT_WORKSPACE` → `lastWorkspace` di `app.json`.
* **System Tray Residency (`tray-icon` + `image-png`):**
  * Default aktif (dapat diubah): menekan tombol `X` mengecilkan aplikasi ke System Tray (membebaskan memori WebView sementara Rust core ~15–25 MB tetap siaga menjalankan *Reminder* & shortcut `Ctrl+Alt+N`). Menu Tray: `Buka Nyatat`, `Smart Input`, `Today`, `Keluar (Quit)`. *(Catatan: event klik mouse pada ikon tray tidak didukung di Linux; gunakan menu klik kanan).*

### 7.3 Sistem Desain UI/UX (*Calm Precision v2 — Warm Editorial meets Linear Precision*)
* **Palet Warna (Kontras WCAG 2.2 AA: teks ≥ `4.5:1`, kontrol ≥ `3:1`):**
  * **Light Mode (utama):** Canvas `#FFFFFF`, Sidebar `#F7F6F3`, Card `#FFFFFF`, Border `rgba(28, 25, 23, 0.08)`, Teks Utama `#1C1917`, Teks Sekunder `#78716C`.
  * **Dark Mode (Linear Obsidian):** Canvas `#0D0E11`, Sidebar `#13151A`, Elevated `#1B1E26`, Border `rgba(255, 255, 255, 0.08)`, Teks Utama `#EDEEF0`, Teks Sekunder `#8A8F98`.
  * **Aksen & Indikator:** Warm Terracotta (`#C2410C` / `#EA580C`) atau Deep Cobalt (`#2563EB`) dipakai hemat; status memakai **cincin status geometris** dan prioritas memakai **3 batang sinyal** ala Linear. Bebas `backdrop-filter: blur()` pada container *scroll*.
* **Tipografi, Layout 3-Panel & Aksesibilitas:**
  * `Inter` / `Plus Jakarta Sans` (`15.5px`, `line-height: 1.68`, kanvas `max-width: 700px`); `JetBrains Mono` (`13px`) dengan `tabular-nums` untuk tanggal & angka tabel.
  * Top Bar memiliki **tab halaman ala browser** + tombol **`Back / Forward` (`Alt+←` / `Alt+→`)**.
  * `:focus-visible` ring jelas pada semua kontrol, dukungan `prefers-reduced-motion: reduce`, dan *Pane-level React Error Boundaries* agar crash di satu panel tidak menghilangkan isi editor.
  * **Onboarding:** Workspace baru otomatis diisi catatan *"Mulai di Sini"* dan contoh 3 kartu Kanban di `Tasks/`.
  * **i18n:** Kamus UI `src/i18n/` (`id` & `en`).

### 7.4 Peta Pintasan Keyboard Bebas Konflik

| Aksi | Windows / Linux | macOS | Catatan Ruang Lingkup |
|---|---|---|---|
| Command Palette | `Ctrl+K` | `Cmd+K` | Global dalam app |
| Smart Input (In-App) | `Ctrl+Shift+Space` | `Cmd+Shift+Space` | Global dalam app |
| Global Quick Capture | `Ctrl+Alt+N` | `Cmd+Opt+N` | OS-wide (configurable) |
| Catatan Baru / Today | `Ctrl+N` / `Ctrl+T` | `Cmd+N` / `Cmd+T` | Global dalam app |
| Cari & Ganti di Catatan | `Ctrl+F` / `Ctrl+H` | `Cmd+F` / `Cmd+H` | Editor (`Doc` & `Raw`) |
| Toggle Sidebar / `Doc \| Raw` | `Ctrl+\` / `Ctrl+E` | `Cmd+\` / `Cmd+E` | Global dalam app |
| Navigasi Riwayat | `Alt+←` / `Alt+→` | `Cmd+[` / `Cmd+]` | Global dalam app |
| Export PDF | `Ctrl+P` | `Cmd+P` | Halaman catatan |
| Aksi Task (`New/Nav/Status/Prio/Select`) | `C`, `J/K`, `S`, `P`, `X` | `C`, `J/K`, `S`, `P`, `X` | **Hanya aktif di Task View (non-editing)** |

---

## 8. Daftar Dependensi Terverifikasi & Target Benchmark

### 8.1 Dependensi Inti
* **Rust (`Cargo.toml` workspace):** `tauri = { version = "2", features = ["tray-icon", "image-png"] }`, `tauri-plugin-dialog = "2"`, `tauri-plugin-global-shortcut = "2"`, `tauri-plugin-notification = "2"`, `tauri-plugin-opener = "2"`, `rusqlite = { version = "0.43", features = ["bundled"] }`, `notify = "9"`, `notify-debouncer-mini = "0.8"` *(perhatikan enum `DebouncedEventBatch::{Events, Rescan}`)*, `serde`, `serde_json`, `serde_yaml_ng = "0.10"` *(diabstraksikan di `parser.rs` agar mudah ditukar ke `serde-saphyr` bila perlu YAML 1.2)*, `dunce = "1"`, `tempfile = "3"`, `ignore = "0.4"`, `zstd = "0.13"`, `zip = "2"`, `csv = "1"`, `reqwest = { version = "0.12", features = ["stream", "json"] }`, `keyring = "4"` *(default mengaktifkan native OS credential store Windows/macOS/Linux)*, `tracing`, `tracing-appender`, `sha2`, `hex`, `ulid`, `trash = "5"`, `thiserror = "2"`, `tokio`, `regex`.
* **Frontend (`package.json`):** `react` (19), `react-dom`, `typescript`, `tailwindcss`, `zustand`, `lucide-react`, `cmdk`, `@dnd-kit/core`, `@tanstack/react-virtual`, `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/markdown` (`^3.35.1`, *perhatikan normalisasi spasi delimiter saat ekspor untuk Uji #13*), `@tiptap/extension-drag-handle`, `@tiptap/extension-details`, `@tiptap/extension-mathematics`, `@tiptap/extension-task-list`, `@tiptap/extension-task-item`, `@tiptap/extension-table*`, `@tiptap/extension-code-block-lowlight`, `lowlight`, `katex`.

### 8.2 Target Benchmark Realistis (Windows 11)
* **Cold Start / TTI:** `< 200 ms` buka UI dari cache `index.db`; `< 1.0 detik` siap edit penuh (500 file `.md`); `< 3.0 detik` background diff scan (10.000 file `.md`).
* **Page Switch & Virtualized Scroll:** `< 16 ms` (60fps mulus pada 2.000+ item).
* **Latensi Pencarian FTS5 (`Ctrl+K`):** `< 15 ms` (korpus 1.000 file `.md`), `< 40 ms` (korpus 10.000 file `.md`).
* **Konsumsi RAM:** `< 200 MB` (jendela utama aktif); `< 30 MB` saat *minimize* ke System Tray.
* **Ukuran Installer Release:** `< 15 MB` (Windows NSIS/MSI).

---

## 9. Roadmap Implementasi Bertahap (*Daily Driver First*)

| Fase | Fokus Deliverable | Kriteria Selesai (*Definition of Done*) |
|---|---|---|
| **Fase 1: Daily Driver Core** | Cargo workspace (`nyatat-core` + `src-tauri`), BYOF path & symlink guard + atomic write (`tempfile` + retry) + sanitasi filename Windows, Zero-Egress CSP + `nyatat-asset://` + per-window capabilities, SQLite WAL (true UPSERT + corrupt auto-recovery + `page_tasks` + `reminder_at`), `@tanstack/react-virtual` pada Tree/Table/AllTasks, Tiptap v3 (`@tiptap/markdown`, Drag Handle, Details, Smart Paste, Find & Replace `Ctrl+F/H`), PropertiesPanel + Icon, Folder Views (`List \| Table \| Kanban` + keyboard DnD + Side Peek), Global `All Tasks` (sequential toggle + `J/K/S/P/C/X` + Bulk Edit + Undo), `Today` Daily Note + Mini Calendar + `Templates/`, **Smart Input Tier 1 + Desktop Reminder + System Tray**, Browser Tabs + `← →`, *Calm Precision v2* (WCAG 2.2 AA + Error Boundaries + `tracing` + `i18n`), `onCloseRequested` flush. | Aplikasi langsung siap jadi *daily driver* yang aman, cepat, dan nyaman: catat harian di `Today`, kelola task via Kanban/All Tasks/Smart Input, dapat notifikasi pengingat meski jendela di-minimize ke Tray, tanpa risiko data hilang. |
| **Fase 2: BYOK AI, Snapshots & Knowledge Graph** | `ai.rs` streaming (Gemini, OpenAI-compatible, Ollama + Keyring + **Local-Only Lock**), **Smart Input Tier 2 (`Tab` AI split)**, **Inline `/ai` Diff Preview**, **`Ask AI` Opt-in Context + `.nyatatignore`**, **`Convert to Task`**, **Local Snapshots (`zstd` Version History & Diff Restore)**, `Ctrl+K` weighted `bm25`, `[[Wiki-links]]` + Backlinks + Safe Rename rewrite, Raw IPC `save_asset`. | Brain-dump multi-task via Smart Input AI, edit aman dengan `/ai` diff preview & Local Snapshots, tanya catatan dengan privasi `.nyatatignore` + Local-Only Lock, dan `[[Wiki-links]]` lengkap. |
| **Fase 3: Power Features, Migration, Watcher & MCP** | `watcher.rs` (300 ms debounce + self-write suppression) + `ExternalConflictBanner`, **1-Click Notion ZIP Importer**, **Split View (dual pane)**, KaTeX Math, Callouts, Mini-TOC, Export PDF (`print.css`), `Doc \| Raw`, Lazy Global Quick Capture (`Ctrl+Alt+N` + Smart Input), **Diagnostics & Health Panel**, dan `nyatat-mcp`. | Migrasi 1-klik dari Notion `.zip` berjalan mulus; edit dari VS Code memicu auto-reload/Conflict Banner; KaTeX & PDF bersih; `Ctrl+Alt+N` aktif 24/7 dari Tray; agent eksternal terhubung lewat `nyatat-mcp`. |

---

## 10. Matriks Pengujian Wajib (20 Skenario Kritis)

1. **Path Traversal Protection:** `relPath: "../../etc/passwd"` atau `"..\\Windows\\win.ini"` ditolak dengan `INVALID_PATH`.
2. **Windows Atomic Write Resilience:** Simulasi lock sementara saat `save_note` → retry `tempfile::persist` berhasil tanpa korupsi.
3. **Backlink Survival on Save:** Catatan `B` menautkan `[[A]]`. Simpan ulang `A` berkali-kali → `page_links.target_page_id` tetap terhubung (tidak pernah `NULL`).
4. **Zero Silent Frontmatter Pollution:** Edit body file `.md` polos tanpa YAML → file di disk tetap tanpa `---`.
5. **Raw YAML & Foreign Key Preservation:** Edit body saja → YAML mentah identik *byte-per-byte*. Ubah `status` via UI → komentar/key asing tetap utuh.
6. **Safe Rename Rewrite:** Rename `A.md` → `A-Baru.md` → `[[A|Alias#Bab1]]` di `B.md` otomatis menjadi `[[A-Baru|Alias#Bab1]]`.
7. **Dynamic Asset Relative Path & `nyatat-asset`:** Paste gambar di berbagai kedalaman folder menghasilkan path relatif portabel (`markdownSrc`) dan dirender aman lewat `http://nyatat-asset.localhost/` (Windows) atau `nyatat-asset://localhost/` (macOS/Linux).
8. **XSS-Safe FTS5 Snippet:** Catatan berisi `<img src=x onerror=alert(1)>` → `Ctrl+K` merender teks aman tanpa eksekusi skrip.
9. **Kanban Drag & Sequential Inline Task Toggle:** Geser kartu Kanban → frontmatter berubah atomik. Klik cepat 2 checklist di file sama → tersimpan berurutan tanpa `CONFLICT_DETECTED` palsu.
10. **External Edit Conflict & Self-Write Suppression:** Edit eksternal saat *dirty* memicu `ExternalConflictBanner`; simpan dari Nyatat menandai `source: 'self'`.
11. **Safe Shutdown & Tray Flush:** Ketik lalu tutup sebelum 800 ms → `onCloseRequested` menyelesaikan `save_note` sebelum hide/exit.
12. **Rebuildable Index & Concurrent MCP:** Hapus `index.db` → seluruh tabel pulih 100%; `nyatat-mcp` akses paralel tanpa `SQLITE_BUSY`.
13. **Markdown Round-Trip Idempotency:** Simpan catatan kompleks (Heading, Details, Callout, Code, Table, TaskList, KaTeX, Wiki-Link) 2× berturut-turut → output simpan ke-2 identik ke-1.
14. **Smart Input ID/EN & Reminder Notification:** `"ingatkan bayar kos besok jam 09:00 !!! #keuangan"` → parse deterministik + ticker 30s memicu notifikasi OS saat jatuh tempo.
15. **Windows Illegal Filename Sanitization:** Judul `"Meeting: Review Q4?"` → tersimpan sebagai `Meeting - Review Q4.md` dengan `title: "Meeting: Review Q4?"` di frontmatter.
16. **`.nyatatignore` & Local-Only Lock:** File di folder ter-ignore tidak masuk FTS5/RAG/MCP; saat Local-Only Lock aktif, request ke endpoint non-localhost ditolak `NETWORK_BLOCKED`.
17. **Symlink Escape, HTML/URL Sanitization & Zero-Egress CSP:** Symlink keluar workspace ditolak `SYMLINK_ESCAPE`; link `javascript:alert(1)` & `<script>` dibersihkan; WebView CSP memblokir koneksi eksternal.
18. **Local Snapshots (`zstd`) & Diff Restore:** Snapshot otomatis terbuat sebelum *conflict overwrite* / `/ai` / hapus → pengguna bisa melihat diff dan memulihkan versi sebelumnya.
19. **1-Click Notion ZIP Importer:** Impor ZIP ekspor Notion → UUID 32-char terhapus rapi, database CSV menjadi folder `.md` ber-frontmatter, gambar masuk `assets/`, dan link internal menjadi `[[Wiki-links]]`.
20. **Corrupt SQLite Auto-Recovery & 10.000-Note Scale:** Rusak paksa header `index.db` → startup mengkarantina DB rusak dan membangun ulang tanpa crash; daftar 2.000+ baris di `All Tasks` scroll 60fps via virtualisasi.

---

## 11. Keputusan yang Diserahkan ke Implementer (*What's Left to the Builder*)

* Pemilihan library UI primitif (Radix UI / komponen Tailwind custom) selama mematuhi palet & kontras WCAG 2.2 AA *Calm Precision v2*.
* Struktur internal prompt sistem untuk Inline `/ai`, `Ask AI`, dan Smart Input Tier 2 (output Tier 2 wajib skema JSON tervalidasi sebelum preview).
* Detail animasi transisi CSS (`transform`/`opacity` `120–160ms`, hormati `prefers-reduced-motion`) dan susunan *unit/integration test* Rust (`cargo test`) + frontend (`vitest`).
