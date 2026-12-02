# NYATAT — Spesifikasi Teknis & PRD (v0.1: Core BYOF)

> **Konteks untuk AI Coding Agent:** Dokumen ini adalah *Single Source of Truth* untuk membangun **Nyatat v0.1**. Patuhi seluruh *Architectural Invariants*, skema SQLite, kontrak IPC, dan batasan ruang lingkup (*Out-of-Scope*) di bawah ini. Jangan menambahkan dependensi di luar daftar tanpa alasan teknis yang eksplisit, dan jangan pernah menyimpan file biner indeks di dalam folder *workspace* pengguna.

| Atribut | Nilai |
|---|---|
| **Nama Produk** | **Nyatat** |
| **Versi Target** | `v0.1.0` — Core BYOF (*Bring Your Own Folder*) |
| **Platform Target** | Desktop (Windows 11, Linux, macOS) via **Tauri v2** |
| **Backend Stack** | Rust (1 Crate Tunggal), `rusqlite` (bundled + FTS5 + WAL), `notify`, `tokio`, `serde` |
| **Frontend Stack** | React 19, TypeScript (strict), Vite, Tailwind CSS, Zustand, Tiptap Core (MIT), KaTeX |
| **Prinsip Inti** | *File-over-App*, *Rebuildable Local Index*, *MCP-Ready*, *Zero-Server* |

---

## 1. Visi Produk & Batasan Ruang Lingkup

**Nyatat** adalah ruang kerja catatan *local-first* yang menggabungkan pengalaman *block editor* dan properti visual ala Notion dengan kebebasan file Markdown lokal + `[[Wiki-links]]` ala Obsidian, ditenagai mesin indeks Rust agar berjalan instan, hemat RAM, dan siap menjadi memori eksternal terstruktur bagi AI Agent (MCP).

### 1.1 Ruang Lingkup v0.1 (*In-Scope*)
1. **Workspace BYOF:** Memilih folder lokal mana saja sebagai *workspace*, menampilkan pohon folder/file `.md`, *workspace switcher*, dan daftar *Pinned*.
2. **Block Editor & Dual Mode:** Editor berbasis **Tiptap Core (MIT)** dengan *slash command* (`/`), Heading (`H1`–`H3`), Checklist, Callout (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`), Code Block (*syntax highlighting*), tabel Markdown standar, rumus matematika **KaTeX** (`$inline$` dan `$$block$$`), *smart paste* Markdown, serta tombol *toggle* `Doc | Raw`.
3. **Visual Frontmatter Properties:** Merender YAML Frontmatter di atas file `.md` sebagai panel properti interaktif (`status`, `tags`, `pinned`, dll.) di bawah judul halaman dengan **jaminan preservasi *key* asing**.
4. **Wiki-Links & Backlinks:** Sintaks `[[Nama Halaman]]` dengan *autocomplete*, navigasi klik (otomatis membuat file jika belum ada), *hover preview popover*, dan panel *Backlinks* otomatis di bagian bawah halaman.
5. **Pencarian Instan (`Ctrl+K`):** *Command Palette* global berbasis **SQLite FTS5** (`bm25` ranking + *snippet highlight*) untuk mencari isi catatan, lompat halaman, dan membuat catatan baru tanpa mouse.
6. **Live File Watcher & Proteksi Konflik:** Memantau perubahan eksternal (VS Code, Syncthing, Google Drive Desktop, AI Agent) dengan *atomic write*, *self-write suppression*, dan *External Conflict Banner* jika editor sedang *dirty*.
7. **Global Quick Capture (`Alt+Shift+N`):** Jendela input mengambang tingkat OS untuk mencatat cepat langsung ke `Inbox.md` tanpa membuka jendela utama.
8. **Navigasi & Ekspor Dasar:** *Hoverable Mini-TOC* di tepi kanan kanvas dan ekspor PDF cepat melalui CSS `@media print`.

### 1.2 Di Luar Ruang Lingkup v0.1 (*Out-of-Scope — Jangan Diimplementasikan di v0.1*)
* **v0.2:** Sinkronisasi GitHub Private Repo (*Device Flow*, *3-Way Hash Conflict Copy*, *Version History Diff*), Local/Global Graph View, Table/Kanban View, dan *binary* `nyatat-mcp`.
* **v0.3+:** Infinite Canvas (`.canvas` + React Flow), sinkronisasi Google Drive (`drive.file`), ekspor PDF akademis via Typst, enkripsi E2EE, BYOK AI, dan target Mobile.

---

## 2. Invarian Arsitektur (*Non-Negotiable Rules*)

AI Agent maupun pengembang **wajib** menjaga 6 aturan berikut di seluruh basis kode:

1. **Pemisahan Total Data vs Indeks:** Folder *workspace* pengguna hanya berisi file teks (`.md`, `.nyatat/workspace.json`) dan media (`assets/`). File `index.db` (SQLite) **wajib** diletakkan di direktori *cache* OS dan harus dapat dihapus serta dibangun ulang 100% dari file `.md` tanpa kehilangan data.
2. **Path Traversal Guard:** Seluruh *command* IPC hanya menerima path relatif POSIX (contoh: `Kuliah/Kriptografi.md`). Backend Rust wajib menormalisasi dan memverifikasi bahwa path hasil resolusi berada di dalam *canonical root* workspace sebelum melakukan operasi I/O apa pun.
3. **Atomic Write Wajib:** Tidak boleh menggunakan `std::fs::write` langsung ke file `.md` target. Wajib menulis ke file sementara di direktori yang sama, memanggil `sync_all()`, lalu mengganti target dengan `std::fs::rename()`.
4. **Optimistic Concurrency Control:** Setiap operasi `save_note` wajib menyertakan `expected_hash` (SHA-256). Jika hash file di disk saat ini berbeda dengan `expected_hash`, backend wajib menolak penyimpanan dan mengembalikan `AppError::ConflictDetected`.
5. **Normalisasi Line-Ending:** Semua file `.md` yang disimpan oleh Nyatat dinormalisasi menggunakan `\n` (LF) dan encoding UTF-8 tanpa BOM agar hash SHA-256 konsisten lintas OS (Windows/Linux/macOS).
6. **Zero Business Logic di Komponen React:** Komponen UI hanya mengelola *view state* dan memanggil *typed wrapper* di `src/lib/tauri.ts`. Parsing YAML, ekstraksi `[[links]]`, hashing, dan query FTS5 seluruhnya dikerjakan di Rust.

---

## 3. Arsitektur Direktori & Struktur Monorepo

### 3.1 Tata Letak Penyimpanan Disk
```text
<User Workspace Folder>/                  # BYOF — Source of Truth (Aman di-sync)
├── .nyatat/
│   └── workspace.json                    # Preferensi lokal workspace (pinned paths, last opened)
├── assets/
│   └── <sha256-16char>.<ext>             # Media content-addressed (anti-duplikat)
├── Inbox.md                              # Target default Global Quick Capture
├── Kuliah/
│   └── Arsitektur-Local-First.md
└── Proyek/
    └── Roadmap-v0.1.md

<OS App Cache Dir>/nyatat/                # Di luar BYOF (TIDAK PERNAH di-sync)
└── workspaces/
    └── <sha256-16char-of-root-path>/
        ├── index.db                      # SQLite utama (WAL mode)
        ├── index.db-wal
        └── index.db-shm
```

### 3.2 Struktur Proyek Monorepo (1 Crate Rust Tunggal)
```text
nyatat/
├── package.json
├── tsconfig.json
├── tailwind.config.ts
├── vite.config.ts
├── index.html                            # Entry jendela utama
├── quick-capture.html                    # Entry jendela Global Quick Capture
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs                        # Setup Tauri plugins, managed AppState, invoke_handler
│       ├── state.rs                      # AppState (Mutex<Option<WorkspaceRuntime>>)
│       ├── error.rs                      # Unified AppError (thiserror + serde::Serialize)
│       ├── fs_ops.rs                     # Path guard, atomic write, SHA-256, tree scanner, trash
│       ├── parser.rs                     # Split YAML Frontmatter, plain text extractor, [[links]] parser
│       ├── db.rs                         # SQLite WAL init, migrasi, upsert/delete, FTS5, backlinks
│       ├── watcher.rs                    # notify-debouncer-mini (300ms) + self-write suppression cache
│       ├── quick_capture.rs              # Global shortcut Alt+Shift+N & window toggle
│       └── commands/
│           ├── mod.rs
│           ├── workspace.rs              # open_workspace, get_workspace_tree, rebuild_index
│           ├── notes.rs                  # read_note, save_note, create_note, rename_note, delete_note, save_asset
│           └── search.rs                 # search_notes, get_backlinks, resolve_wikilink, quick_capture_append
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── quick-capture.tsx
    ├── types/
    │   └── ipc.ts                        # Interface TypeScript yang 1:1 dengan Rust structs
    ├── lib/
    │   ├── tauri.ts                      # Typed invoke() & listen() wrappers
    │   └── markdown.ts                   # Konverter Tiptap <-> Markdown + Frontmatter serializer
    ├── stores/
    │   ├── workspaceStore.ts             # Active workspace, file tree, pinned, sync status
    │   └── editorStore.ts                # Active note, rawContent, baseHash, isDirty, mode ('doc'|'raw'), conflictState
    ├── components/
    │   ├── layout/                       # AppShell, Sidebar, TopBar
    │   ├── sidebar/                      # WorkspaceSwitcher, FileTree, PinnedList, StatusPill
    │   ├── editor/                       # TiptapEditor, RawEditor, PropertiesPanel, SlashMenu, WikiLinkPopup, MiniTOC, BacklinksPanel
    │   ├── command-palette/              # CommandPalette (Ctrl+K)
    │   └── banners/                      # ExternalConflictBanner
    └── styles/
        ├── globals.css                   # Design tokens Calm Precision
        └── print.css                     # Aturan @media print untuk Export PDF
```

---

## 4. Format Baku Markdown, Frontmatter & Sintaks

### 4.1 Contoh File Kanonis
```markdown
---
id: 01JDP9X8K2M4N6P8Q0R2S4T6V8
title: Arsitektur Local-First
status: In Progress
tags:
  - rust
  - tauri
  - markdown
pinned: false
created_at: 2026-11-26T07:00:00Z
updated_at: 2026-11-26T07:15:00Z
---

# Arsitektur Local-First

Prinsip *File-over-App* memastikan catatan tetap terbaca di editor teks apa pun.
Lihat rencana rilis di [[Roadmap v0.1]].

> [!NOTE]
> Semua perubahan langsung tersimpan otomatis ke file Markdown lokal.

$$
H(X) = -\sum_{i=1}^{n} P(x_i) \log_2 P(x_i)
$$
```

### 4.2 Aturan Parsing & *Round-Trip Preservation*
1. **Deteksi Frontmatter:** Hanya valid jika file diawali tepat oleh `---\n` pada baris pertama dan ditutup oleh `\n---\n` (atau `\n---` di akhir file).
2. **Preservasi Properti Asing:** `parser.rs` mem-parsing YAML ke `serde_yaml::Mapping` (atau `serde_json::Map`). Saat pengguna mengubah properti di UI (misalnya `status` atau `tags`), frontend hanya memodifikasi *key* terkait di objek frontmatter lalu menserialisasikan ulang seluruh map. *Key* kustom dari Obsidian atau AI Agent (`aliases`, `author`, `agent_memory_id`, dll.) **tidak boleh hilang**.
3. **File Tanpa Frontmatter:** Tetap valid untuk dibaca dan diindeks. `id` sementara diturunkan secara deterministik dari `sha256(rel_path)` hingga file pertama kali disimpan dari Nyatat (saat itu ULID baru disematkan). `title` diambil dari *Heading 1* pertama, atau nama file tanpa `.md` jika tidak ada `H1`.
4. **Ekstraksi `[[Wiki-links]]`:** Regex/parser di Rust mengekstrak pola:
   * `[[Target]]` → `link_type = 'wikilink'`, `target_raw = 'Target'`, `heading_anchor = None`
   * `[[Target#Subjudul]]` → `link_type = 'wikilink'`, `target_raw = 'Target'`, `heading_anchor = Some("Subjudul")`
   * `[[Target|Alias Tampilan]]` → `target_raw = 'Target'` (abaikan alias untuk resolusi link)
   * `![[Target#Subjudul]]` → `link_type = 'embed'`
   * Abaikan pola `[[...]]` yang berada di dalam *fenced code block* (```` ```...``` ````) atau *inline code* (`` `...` ``).
5. **Media & Aset:** Gambar yang di-*paste* atau *drag-and-drop* disimpan di `<workspace>/assets/<sha256_16>.<ext>` dan disisipkan sebagai path relatif Markdown standar `![alt](../assets/<hash>.png)`.

---

## 5. Skema Database Indeks SQLite (`index.db`)

Setiap koneksi SQLite wajib mengeksekusi pragma berikut saat dibuka agar aman terhadap akses baca paralel (termasuk oleh `nyatat-mcp` di v0.2):

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA busy_timeout = 5000;
```

### 5.1 DDL Lengkap
```sql
CREATE TABLE IF NOT EXISTS workspace_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
    id               TEXT PRIMARY KEY,          -- ULID dari frontmatter atau hash deterministik
    rel_path         TEXT NOT NULL UNIQUE,      -- POSIX relative path, mis: "Kuliah/Kriptografi.md"
    title            TEXT NOT NULL,
    frontmatter_json TEXT NOT NULL DEFAULT '{}',-- Full YAML frontmatter dalam JSON
    plain_text       TEXT NOT NULL DEFAULT '',  -- Teks bersih tanpa sintaks Markdown
    word_count       INTEGER NOT NULL DEFAULT 0,
    content_hash     TEXT NOT NULL,             -- SHA-256 hex (64 char) dari isi file LF
    is_pinned        INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT,                      -- ISO-8601 UTC
    updated_at       TEXT,                      -- ISO-8601 UTC
    file_mtime_ms    INTEGER NOT NULL           -- OS mtime untuk incremental scan
);

CREATE INDEX IF NOT EXISTS idx_pages_rel_path ON pages(rel_path);
CREATE INDEX IF NOT EXISTS idx_pages_pinned   ON pages(is_pinned) WHERE is_pinned = 1;
CREATE INDEX IF NOT EXISTS idx_pages_title    ON pages(lower(title));

CREATE TABLE IF NOT EXISTS page_properties (
    page_id    TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    prop_key   TEXT NOT NULL,                   -- mis: "status", "tags", "priority"
    prop_value TEXT NOT NULL,                   -- 1 baris per nilai (array dipecah jadi multi-row)
    prop_type  TEXT NOT NULL DEFAULT 'string',  -- 'string' | 'number' | 'boolean' | 'date' | 'tag'
    PRIMARY KEY (page_id, prop_key, prop_value)
);

CREATE INDEX IF NOT EXISTS idx_props_key_val ON page_properties(prop_key, prop_value);

CREATE TABLE IF NOT EXISTS page_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    source_page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    target_raw     TEXT NOT NULL,               -- Teks mentah target sebelum '|' dan '#'
    target_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
    link_type      TEXT NOT NULL DEFAULT 'wikilink', -- 'wikilink' | 'embed'
    heading_anchor TEXT,
    context_line   TEXT NOT NULL DEFAULT ''     -- Cuplikan 1 baris tempat link muncul (untuk Backlinks)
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

### 5.2 Algoritma Transaksi `upsert_page` & *Auto-Heal Links*
Semua pembaruan indeks satu file berjalan dalam **satu transaksi SQLite**:
1. `INSERT OR REPLACE INTO pages (...) VALUES (...)`.
2. `DELETE FROM page_properties WHERE page_id = ?1;` → masukkan ulang seluruh properti dari `frontmatter_json`.
3. `DELETE FROM pages_fts WHERE page_id = ?1;` → `INSERT INTO pages_fts (page_id, title, tags, plain_text) VALUES (...)`.
4. `DELETE FROM page_links WHERE source_page_id = ?1;` → untuk setiap tautan yang diekstrak, cari `target_page_id` dengan prioritas:
   * Prioritas 1: `lower(rel_path) = lower(target_raw || '.md')`
   * Prioritas 2: nama file (*stem*) unik cocok dengan `lower(target_raw)`
   * Prioritas 3: `lower(title) = lower(target_raw)`
5. **Auto-Heal Unresolved Links:** Jalankan `UPDATE page_links SET target_page_id = ?1 WHERE target_page_id IS NULL AND (lower(target_raw) = lower(?2) OR lower(target_raw) = lower(?3))` (dengan `?2 = title`, `?3 = file_stem`).

---

## 6. Kontrak Tauri IPC (Types, Commands & Events)

### 6.1 Unified Error Model (`src-tauri/src/error.rs` & `src/types/ipc.ts`)
```typescript
export type AppError =
  | { code: "WORKSPACE_NOT_OPEN"; message: string }
  | { code: "INVALID_PATH"; message: string }
  | { code: "NOT_FOUND"; message: string }
  | { code: "CONFLICT_DETECTED"; message: string; diskHash: string; diskContent: string }
  | { code: "IO_ERROR"; message: string }
  | { code: "DB_ERROR"; message: string }
  | { code: "PARSE_ERROR"; message: string };
```

### 6.2 Core DTOs (`src/types/ipc.ts`)
```typescript
export interface WorkspaceInfo {
  rootPath: string;
  name: string;
  totalPages: number;
  indexedMs: number;
}

export interface FileTreeNode {
  name: string;
  relPath: string;
  isDir: boolean;
  isPinned?: boolean;
  children?: FileTreeNode[];
}

export interface NoteDocument {
  id: string;
  relPath: string;
  title: string;
  frontmatter: Record<string, unknown>;
  bodyMarkdown: string;
  rawContent: string;
  contentHash: string;
  updatedAt: string | null;
}

export interface SaveNoteResult {
  contentHash: string;
  updatedAt: string;
}

export interface SearchHit {
  pageId: string;
  relPath: string;
  title: string;
  snippet: string; // HTML aman dengan tag <mark>...</mark> dari FTS5
  score: number;
}

export interface BacklinkItem {
  sourcePageId: string;
  sourceRelPath: string;
  sourceTitle: string;
  contextLine: string;
}
```

### 6.3 Daftar Tauri Commands (Frontend → Rust)

| Command | Input | Return | Perilaku Wajib |
|---|---|---|---|
| `open_workspace` | `{ path: string }` | `WorkspaceInfo` | Validasi direktori, buka/migrasi `index.db`, jalankan incremental scan (skip file jika `file_mtime_ms` sama), mulai `notify` watcher. |
| `get_workspace_tree` | `—` | `FileTreeNode[]` | Pohon folder/file `.md` terurut (folder dulu, lalu alfabetis). Abaikan `.git`, `.nyatat`, `node_modules`, `assets`, dan file tersembunyi berawalan `.`. |
| `rebuild_index` | `—` | `{ totalPages: number; elapsedMs: number }` | Kosongkan tabel indeks dan pindai ulang seluruh `.md` dari awal dalam satu transaksi batch. |
| `read_note` | `{ relPath: string }` | `NoteDocument` | Baca file dari disk, hitung `contentHash`, pisahkan frontmatter dan body. |
| `save_note` | `{ relPath: string; rawContent: string; expectedHash: string }` | `SaveNoteResult` | Validasi `expectedHash` vs disk. Jika beda, kembalikan `CONFLICT_DETECTED`. Jika cocok, catat ke *self-write cache*, lakukan **Atomic Write**, dan `upsert_page` ke SQLite. |
| `create_note` | `{ folderRelPath: string; title: string }` | `NoteDocument` | Sanitasi nama file, tangani bentrok nama (`Judul-2.md`), tulis frontmatter default + ULID, update SQLite. |
| `rename_note` | `{ oldRelPath: string; newRelPath: string }` | `{ newRelPath: string }` | Pindahkan file secara atomik, perbarui `rel_path` di SQLite, dan jalankan resolusi ulang `page_links`. |
| `delete_note` | `{ relPath: string }` | `void` | Pindahkan ke OS Trash (`trash::delete`), lalu hapus dari `pages` (otomatis cascade ke `page_properties`, `page_links`, dan hapus dari `pages_fts`). |
| `save_asset` | `{ bytes: number[]; ext: string }` | `{ relPath: string }` | Hitung SHA-256, simpan ke `assets/<hash16>.<ext>` jika belum ada, kembalikan path relatif. |
| `search_notes` | `{ query: string; tag?: string; status?: string; limit?: number }` | `SearchHit[]` | Sanitasi input FTS5 (escape tanda kutip/operator), query `pages_fts` dengan `bm25()` + `snippet()`, filter opsional via `JOIN page_properties`. |
| `get_backlinks` | `{ pageId: string }` | `BacklinkItem[]` | Query `page_links JOIN pages` di mana `target_page_id = ?1`. |
| `resolve_wikilink` | `{ targetRaw: string }` | `{ relPath: string } \| null` | Cari halaman target berdasarkan aturan prioritas resolusi; jika `null`, frontend dapat memanggil `create_note`. |
| `quick_capture_append` | `{ text: string; targetRelPath?: string }` | `void` | Tambahkan `- [HH:mm] <text>\n` secara atomik ke `Inbox.md` (buat file jika belum ada) dan perbarui indeks. |

### 6.4 Daftar Tauri Events (Rust → Frontend)

| Event Name | Payload | Aksi di Frontend |
|---|---|---|
| `nyatat://file-changed` | `{ relPath: string; newHash: string; source: 'external' \| 'self' }` | Jika `source === 'external'` dan `relPath === activeNote.relPath`: reload otomatis jika `!isDirty`; tampilkan **ExternalConflictBanner** jika `isDirty`. |
| `nyatat://file-deleted` | `{ relPath: string }` | Perbarui *sidebar tree*; jika file sedang dibuka, tandai status *Deleted on Disk* dengan opsi simpan ulang. |
| `nyatat://tree-updated` | `FileTreeNode[]` | Ganti *state* pohon folder di `workspaceStore`. |
| `nyatat://quick-capture-open` | `—` | Fokuskan `<textarea>` pada jendela *Global Quick Capture*. |

---

## 7. Protokol Integritas, Konkurensi & File Watcher

1. **Self-Write Suppression:** Sebelum `save_note` menulis ke disk, backend menyimpan `(rel_path, new_hash, Instant::now())` ke `HashMap` *in-memory* (TTL 1.500 ms). Saat `notify` melaporkan perubahan file, Rust membaca hash baru; jika cocok dengan entri valid di cache, event dipancarkan dengan `source: 'self'` (sehingga editor tidak melakukan *re-render* yang membuat kursor melompat).
2. **Debounce Batching:** `notify-debouncer-mini` dikonfigurasi dengan jendela **300 ms**. Jika 50 file berubah serentak (misalnya saat `git pull` atau Syncthing), seluruh file yang berubah diproses dalam satu transaksi SQLite tunggal.
3. **Auto-Save Frontend:** Debounce **800 ms** setelah ketukan terakhir. Paksa simpan (*flush*) saat pengguna berpindah halaman, beralih mode `Doc | Raw`, atau menutup aplikasi (`beforeunload`).
4. **Resolusi Konflik di UI (*ExternalConflictBanner*):** Ketika `CONFLICT_DETECTED` terjadi, UI tidak boleh menimpa data secara sepihak. Tampilkan banner kuning lembut di atas editor dengan 2 tombol tegas:
   * **Muat Versi Disk:** Membuang perubahan *dirty* lokal dan memuat isi terbaru dari disk.
   * **Timpa dengan Versi Saya:** Memanggil `save_note` ulang menggunakan `diskHash` terbaru.

---

## 8. Sistem Desain UI/UX (*Calm Precision*)

### 8.1 Design Tokens (`src/styles/globals.css`)
```css
:root {
  --bg-canvas: #070B19;
  --bg-surface: #0E1426;
  --bg-elevated: #151D36;
  --border-subtle: rgba(148, 163, 184, 0.12);
  --text-primary: #E2E8F0;
  --text-secondary: #94A3B8;
  --accent-primary: #6366F1;
  --status-ok: #10B981;
  --status-warn: #F59E0B;
  --status-err: #EF4444;
}
```

### 8.2 Layout, Tipografi & Pintasan Keyboard
* **Zona Layar:** Sidebar kiri tetap (`240px`, dapat dilipat penuh dengan `Ctrl+\`), Top Bar tipis (`44px`, berisi *breadcrumbs* + *toggle* `Doc | Raw` + tombol Export PDF), dan Kanvas Editor terpusat (`max-width: 720px`, `padding: 48px 32px`).
* **Tipografi:** `Inter` (`15.5px`, `line-height: 1.7`) untuk UI dan teks utama; `JetBrains Mono` (`13.5px`) untuk *code block* dan mode `Raw`.
* **Performa WebView:** Dilarang menggunakan `backdrop-filter: blur()` pada container *scroll* utama. Gunakan warna solid + `1px solid var(--border-subtle)`.
* **Pintasan Wajib:**
  * `Ctrl+K` / `Cmd+K`: Buka *Command Palette* (FTS5 search & quick actions).
  * `Ctrl+N` / `Cmd+N`: Buat catatan baru di folder aktif.
  * `Ctrl+E` / `Cmd+E`: Toggle `Doc | Raw`.
  * `Ctrl+\` / `Cmd+\`: Toggle Sidebar (*Zen Mode*).
  * `Ctrl+P` / `Cmd+P`: Export PDF (`window.print()` dengan `print.css`).
  * `Alt+Shift+N`: Buka/tutup jendela **Global Quick Capture** (tingkat OS).

### 8.3 Aturan Export PDF (`src/styles/print.css`)
* Sembunyikan `.sidebar`, `.topbar`, `.mini-toc`, `.backlinks-panel`, dan `.conflict-banner` dengan `display: none !important;`.
* Paksa warna kertas putih (`#FFFFFF`) dan teks gelap (`#0F172A`), lebarkan kanvas ke `100%`.
* Terapkan `break-inside: avoid` pada `pre`, `.callout`, `table`, dan `.katex-display` agar blok kode dan rumus tidak terpotong antar halaman.

---

## 9. Daftar Dependensi Inti

### Rust (`src-tauri/Cargo.toml`)
* `tauri = { version = "2", features = [] }`
* `tauri-plugin-dialog = "2"` (folder picker BYOF)
* `tauri-plugin-global-shortcut = "2"` (Global Quick Capture)
* `rusqlite = { version = "0.32", features = ["bundled", "modern_sqlite"] }`
* `notify = "6"` & `notify-debouncer-mini = "0.4"`
* `serde = { version = "1", features = ["derive"] }`, `serde_json = "1"`, `serde_yaml = "0.9"`
* `sha2 = "0.10"`, `hex = "0.4"`, `ulid = "1"`
* `trash = "5"`, `thiserror = "2"`, `tokio = { version = "1", features = ["full"] }`, `regex = "1"`

### Frontend (`package.json`)
* `react`, `react-dom`, `typescript`, `tailwindcss`, `zustand`, `lucide-react`, `cmdk`
* `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-task-list`, `@tiptap/extension-task-item`, `@tiptap/extension-table`, `@tiptap/extension-table-row`, `@tiptap/extension-table-cell`, `@tiptap/extension-table-header`, `@tiptap/extension-code-block-lowlight`, `lowlight`, `tiptap-markdown`
* `katex` (plus CSS KaTeX lokal agar 100% *offline*)

---

## 10. Milestone Implementasi & Kriteria Selesai (*Definition of Done*)

| Milestone | Fokus Deliverable | Kriteria Selesai (*Definition of Done*) |
|---|---|---|
| **M1: Vertical Slice BYOF** | Setup Tauri v2, `error.rs`, `fs_ops.rs` (path guard + atomic write), `open_workspace`, `get_workspace_tree`, `read_note`, `save_note`, Sidebar Tree, dan Tiptap dasar. | Pengguna dapat memilih folder lokal, membuka file `.md`, mengetik, dan perubahan tersimpan secara atomik ke disk dengan auto-save 800 ms. |
| **M2: Parser, SQLite FTS5 & `Ctrl+K`** | `parser.rs`, `db.rs` (WAL + migrasi + `upsert_page` + `search_notes`), `rebuild_index`, dan UI `CommandPalette` (`Ctrl+K`). | Pencarian kata kunci di ratusan file `.md` mengembalikan *snippet* `<mark>` instan; menghapus `index.db` lalu membuka ulang aplikasi membangun indeks 100% tanpa error. |
| **M3: Notion & Obsidian UX** | `PropertiesPanel` (round-trip YAML), *toggle* `Doc \| Raw`, Slash Menu (`/`), Callout, KaTeX Math, `[[Wiki-links]]` + `BacklinksPanel`, `save_asset`, dan `MiniTOC`. | Mengubah `status`/`tags` di UI tidak menghapus *key* YAML kustom; `[[Link]]` mengarah ke halaman target atau membuatnya; Backlinks dan rumus KaTeX tampil akurat. |
| **M4: Watcher, Quick Capture & Print PDF** | `watcher.rs` (300 ms debounce + self-write suppression), `ExternalConflictBanner`, jendela `Global Quick Capture` (`Alt+Shift+N`), dan `print.css`. | Edit file dari VS Code memicu auto-reload (jika bersih) atau *Conflict Banner* (jika *dirty*); `Alt+Shift+N` menambah catatan ke `Inbox.md`; `Ctrl+P` menghasilkan PDF bersih. |

---

## 11. Matriks Pengujian Wajib & Target Benchmark

### 11.1 Skenario Uji Kritis (Unit & Integration Test)
1. **Path Traversal Protection:** Kirim `relPath: "../../etc/passwd"` atau `"..\\Windows\\win.ini"` ke `read_note` / `save_note` → wajib ditolak dengan `INVALID_PATH`.
2. **External Edit Conflict:** Buka `Catatan.md`, ubah isi di editor tanpa flush, ubah file yang sama dari luar → `save_note` wajib mengembalikan `CONFLICT_DETECTED` dan UI menampilkan *Conflict Banner*.
3. **YAML Round-Trip Preservation:** File memiliki `custom_agent_id: 99` dan `aliases: [abc]`. Ubah `status` lewat UI → pastikan `custom_agent_id` dan `aliases` tetap utuh di disk.
4. **Rebuildable Index:** Tutup aplikasi, hapus `index.db`, buka kembali → seluruh `pages`, `page_properties`, `page_links`, dan `pages_fts` pulih 100%.
5. **Auto-Heal Wiki-Link:** Tulis `[[Topik Baru]]` sebelum file ada, lalu buat `Topik Baru.md` → `page_links.target_page_id` terisi otomatis dan *Backlink* langsung muncul.
6. **Self-Write Suppression:** Simpan catatan dari Nyatat → pastikan `watcher.rs` menandai event sebagai `source: 'self'` dan tidak memicu *reload* atau *cursor jump*.

### 11.2 Target Benchmark Empiris (Diisi Pasca-Build M4 untuk Dokumentasi ADR/Portofolio)
* **Cold Start Time:** `< 1.0 detik` hingga editor siap diketik *(korpus 500 file `.md`)*.
* **Konsumsi RAM Idle:** `< 120 MB` *(total proses Rust + WebView2 di Windows 11)*.
* **Latensi Pencarian FTS5 (`Ctrl+K`):** `< 15 ms` *(korpus 1.000 file `.md`)*.
* **Ukuran Installer Release:** `< 15 MB` *(Windows NSIS/MSI)*.