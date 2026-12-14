import { create } from "zustand";
import {
  createFolder,
  createNote,
  deleteFolder,
  deleteNote,
  formatAppError,
  getAppConfig,
  getWorkspaceTree,
  isTauriRuntime,
  openDailyNote,
  openWorkspace,
  renameFolder,
  renameNote,
  saveNote,
  saveWorkspaceConfig,
} from "../lib/tauri";
import type {
  FileTreeNode,
  FolderViewConfig,
  NoteDocument,
  Priority,
  SavedViewConfig,
  WorkspaceConfig,
  WorkspaceInfo,
} from "../types/ipc";
import { useEditorStore } from "./editorStore";
import { useTaskStore } from "./taskStore";

export type ThemeMode = "light" | "dark" | "system";
export type LanguageCode = "id" | "en";

export type TabKind = "note" | "folder" | "all-tasks" | "today" | "graph";

export interface WorkspaceTab {
  id: string;
  kind: TabKind;
  title: string;
  relPath?: string;
  date?: string;
}

export interface NavHistoryEntry {
  kind: TabKind;
  title: string;
  relPath?: string;
  date?: string;
}

export interface TaskFilterPreset {
  query: string;
  priority: Priority | "all";
  tag: string | null;
}

interface WorkspaceState {
  workspaceInfo: WorkspaceInfo | null;
  tree: FileTreeNode[];
  pinnedPaths: string[];
  folderViews: Record<string, FolderViewConfig>;
  savedViews: SavedViewConfig[];
  pendingTaskFilter: TaskFilterPreset | null;
  minimizeToTray: boolean;
  theme: ThemeMode;
  language: LanguageCode;
  isIndexing: boolean;
  indexProgress: { processed: number; total: number } | null;
  sidebarCollapsed: boolean;
  expandedFolders: Record<string, boolean>;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  history: NavHistoryEntry[];
  historyIndex: number;
  sidePeekRelPath: string | null;
  splitPanePath: string | null;
  error: string | null;

  initializeApp: () => Promise<void>;
  openWorkspaceAt: (path: string) => Promise<WorkspaceInfo>;
  refreshTree: () => Promise<FileTreeNode[]>;
  handleIndexProgress: (processed: number, total: number, done: boolean) => Promise<void>;
  setTree: (tree: FileTreeNode[]) => void;

  openNoteTab: (relPath: string, title?: string) => Promise<NoteDocument>;
  openFolderTab: (folderRelPath: string, title?: string) => void;
  openAllTasksTab: () => void;
  openGraphTab: () => void;
  openTodayTab: (date?: string) => Promise<NoteDocument>;
  activateTab: (tabId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;

  goBack: () => Promise<void>;
  goForward: () => Promise<void>;

  openSidePeek: (relPath: string) => void;
  closeSidePeek: () => void;
  openInSplitPane: (relPath: string) => Promise<void>;
  closeSplitPane: () => void;

  toggleSidebar: () => void;
  toggleFolderExpanded: (relPath: string) => void;
  togglePinPath: (relPath: string) => Promise<void>;
  setFolderView: (folderRelPath: string, config: FolderViewConfig) => Promise<void>;
  saveFilterView: (name: string, filter: TaskFilterPreset) => Promise<void>;
  deleteSavedView: (id: string) => Promise<void>;
  openFilteredTasksView: (filter: TaskFilterPreset) => void;
  clearPendingTaskFilter: () => void;
  setTheme: (theme: ThemeMode) => Promise<void>;
  cycleTheme: () => Promise<void>;
  setLanguage: (lang: LanguageCode) => void;
  createAndOpenNote: (folderRelPath: string, title: string, templateRelPath?: string | null) => Promise<NoteDocument>;
  createFolderAndRefresh: (parentRelPath: string, folderName: string) => Promise<string>;
  deleteNoteAndCleanup: (relPath: string) => Promise<void>;
  renameFolderAndRefresh: (oldRelPath: string, newRelPath: string) => Promise<void>;
  moveTreeNode: (oldRelPath: string, targetFolderRelPath: string, isDir: boolean) => Promise<void>;
  deleteFolderAndCleanup: (relPath: string) => Promise<void>;
  handleNoteRenamed: (oldRelPath: string, newRelPath: string, newTitle?: string) => void;
  reset: () => void;
}

type BufferedIndexProgress = {
  processed: number;
  total: number;
  done: boolean;
} | null;

const seededWorkspaces = new Set<string>();
let activeOpenSeq = 0;
let inFlightOpenSeq: number | null = null;
let bufferedIndexProgress: BufferedIndexProgress = null;

function consumeBufferedIndexProgress(): BufferedIndexProgress {
  const current = bufferedIndexProgress;
  bufferedIndexProgress = null;
  return current;
}

function resolveSystemTheme(): "light" | "dark" {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

const THEME_STORAGE_KEY = "nyatat:theme";
const LANG_STORAGE_KEY = "nyatat:lang";
let themeTransitionTimer: number | null = null;

function readPersistedTheme(): ThemeMode | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
  return null;
}

function persistPreference(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function applyThemeToDocument(theme: ThemeMode, animate = false): void {
  if (typeof document === "undefined") {
    return;
  }
  const resolved = theme === "system" ? resolveSystemTheme() : theme;
  if (animate) {
    document.documentElement.classList.add("nyatat-theme-transitioning");
    if (themeTransitionTimer !== null) {
      window.clearTimeout(themeTransitionTimer);
    }
    themeTransitionTimer = window.setTimeout(() => {
      document.documentElement.classList.remove("nyatat-theme-transitioning");
      themeTransitionTimer = null;
    }, 220);
  }
  document.documentElement.dataset.theme = resolved;
  if (isTauriRuntime()) {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(resolved))
      .catch(() => undefined);
  }
}

function makeTabId(entry: NavHistoryEntry): string {
  switch (entry.kind) {
    case "note":
      return `note:${entry.relPath ?? ""}`;
    case "folder":
      return `folder:${entry.relPath ?? ""}`;
    case "today":
      return `today:${entry.date ?? "today"}`;
    case "all-tasks":
      return "all-tasks";
    case "graph":
      return "graph";
  }
}

function isSameNavEntry(a: NavHistoryEntry, b: NavHistoryEntry): boolean {
  return (
    a.kind === b.kind &&
    (a.relPath ?? "") === (b.relPath ?? "") &&
    (a.date ?? "") === (b.date ?? "")
  );
}

function countTreeFiles(nodes: FileTreeNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        count += countTreeFiles(node.children);
      }
    } else {
      count += 1;
    }
  }
  return count;
}

function todayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function deriveNoteTitle(relPath: string): string {
  const leaf = relPath.split("/").pop() ?? relPath;
  return leaf.replace(/\.md$/i, "") || relPath;
}

async function seedStarterWorkspaceIfEmpty(rootPath: string): Promise<boolean> {
  if (seededWorkspaces.has(rootPath)) {
    return false;
  }
  seededWorkspaces.add(rootPath);

  const welcomeDoc = await createNote("", "Mulai di Sini");
  const welcomeBody = [
    "# Selamat datang di Nyatat",
    "",
    "Workspace ini menyimpan seluruh catatan Anda sebagai berkas `.md` biasa.",
    "",
    "## Mulai cepat",
    "- [ ] Coba klik **Hari Ini** di sidebar untuk membuka catatan harian",
    "- [ ] Buka folder **Tasks** untuk melihat tampilan List, Table, dan Kanban",
    "- [ ] Tekan `Ctrl+Shift+Space` untuk mencatat cepat dengan **Smart Input**",
    "",
    "Catatan terkait: [[Tasks/Rencanakan minggu ini]]",
    "",
  ].join("\n");
  await saveNote(welcomeDoc.relPath, welcomeDoc.contentHash, {
    rawContent: welcomeBody,
  });

  const starterCards: Array<{
    title: string;
    status: string;
    priority: "high" | "medium" | "low";
    tags: string[];
    body: string;
  }> = [
    {
      title: "Rencanakan minggu ini",
      status: "To Do",
      priority: "high",
      tags: ["planning"],
      body: "Tentukan 3 prioritas utama untuk minggu ini.\n\n- [ ] Pilih 3 fokus utama\n- [ ] Jadwalkan waktu kerja mendalam\n",
    },
    {
      title: "Catat ide cepat dengan Smart Input",
      status: "In Progress",
      priority: "medium",
      tags: ["tips"],
      body: "Gunakan Smart Input untuk membuat task atau pengingat dengan cepat, misal: `ingatkan bayar tagihan besok jam 09:00 !!!`.\n",
    },
    {
      title: "Review catatan harian",
      status: "Done",
      priority: "low",
      tags: ["daily"],
      body: "Semua task yang belum selesai di hari sebelumnya bisa dipindahkan ke hari ini dengan 1 klik.\n",
    },
  ];

  for (const card of starterCards) {
    const doc = await createNote("Tasks", card.title);
    await saveNote(doc.relPath, doc.contentHash, {
      bodyMarkdown: card.body,
      properties: {
        status: card.status,
        priority: card.priority,
        tags: card.tags,
      },
    });
  }

  return true;
}

function buildWorkspaceConfigSnapshot(state: WorkspaceState): WorkspaceConfig {
  return {
    theme: state.theme,
    pinnedPaths: state.pinnedPaths,
    lastOpenedPath: state.tabs.find((t) => t.id === state.activeTabId)?.relPath ?? null,
    folderViews: state.folderViews,
    minimizeToTray: state.minimizeToTray,
    savedViews: state.savedViews,
  };
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const pushOrActivateEntry = (
    entry: NavHistoryEntry,
    pushHistory: boolean
  ) => {
    const id = makeTabId(entry);
    set((state) => {
      const existingIdx = state.tabs.findIndex((t) => t.id === id);
      const nextTabs =
        existingIdx >= 0
          ? state.tabs.map((t, idx) =>
              idx === existingIdx ? { ...t, title: entry.title } : t
            )
          : [...state.tabs, { id, ...entry }];

      if (!pushHistory) {
        return { tabs: nextTabs, activeTabId: id };
      }

      const sliced = state.history.slice(0, state.historyIndex + 1);
      const last = sliced[sliced.length - 1];
      if (last && isSameNavEntry(last, entry)) {
        return { tabs: nextTabs, activeTabId: id };
      }
      const nextHistory = [...sliced, entry];
      return {
        tabs: nextTabs,
        activeTabId: id,
        history: nextHistory,
        historyIndex: nextHistory.length - 1,
      };
    });
  };

  return {
    workspaceInfo: null,
    tree: [],
    pinnedPaths: [],
    folderViews: {},
    savedViews: [],
    pendingTaskFilter: null,
    minimizeToTray: true,
    theme: "light",
    language: "id",
    isIndexing: false,
    indexProgress: null,
    sidebarCollapsed: false,
    expandedFolders: { Tasks: true, Daily: true },
    tabs: [],
    activeTabId: null,
    history: [],
    historyIndex: -1,
    sidePeekRelPath: null,
    splitPanePath: null,
    error: null,

    initializeApp: async () => {
      try {
        const cfg = await getAppConfig();
        const lang: LanguageCode = cfg.language === "en" ? "en" : "id";
        const globalTheme = readPersistedTheme();
        const themeRaw = globalTheme ?? cfg.workspaceConfig?.theme;
        const theme: ThemeMode =
          themeRaw === "dark" || themeRaw === "system" ? themeRaw : "light";
        applyThemeToDocument(theme);
        persistPreference(THEME_STORAGE_KEY, theme);
        persistPreference(LANG_STORAGE_KEY, lang);
        set({
          language: lang,
          theme,
          minimizeToTray: cfg.minimizeToTray,
          pinnedPaths: cfg.workspaceConfig?.pinnedPaths ?? [],
          folderViews: cfg.workspaceConfig?.folderViews ?? {},
        });
        if (cfg.lastWorkspace) {
          await get().openWorkspaceAt(cfg.lastWorkspace);
        }
      } catch (err) {
        set({ error: formatAppError(err) });
      }
    },

    openWorkspaceAt: async (path) => {
      const myOpenSeq = ++activeOpenSeq;
      inFlightOpenSeq = myOpenSeq;
      bufferedIndexProgress = null;
      set({ error: null, isIndexing: false, indexProgress: null });
      useEditorStore.getState().reset();
      useTaskStore.getState().reset();
      try {
        const info = await openWorkspace(path);
        if (activeOpenSeq !== myOpenSeq) {
          return info;
        }
        const cfg = await getAppConfig();
        if (activeOpenSeq !== myOpenSeq) {
          return info;
        }
        const wsCfg = cfg.workspaceConfig;
        const globalTheme = readPersistedTheme();
        const themeRaw = globalTheme ?? wsCfg?.theme;
        const theme: ThemeMode =
          themeRaw === "dark" || themeRaw === "system"
            ? themeRaw
            : "light";
        applyThemeToDocument(theme);
        persistPreference(THEME_STORAGE_KEY, theme);

        const tree = await getWorkspaceTree();
        if (activeOpenSeq !== myOpenSeq) {
          return info;
        }

        const pendingProgress = consumeBufferedIndexProgress();
        inFlightOpenSeq = null;

        const scanAlreadyDone = pendingProgress?.done === true;
        const effectiveIsIndexing = scanAlreadyDone ? false : info.isIndexing;
        const effectiveTotalPages = scanAlreadyDone
          ? pendingProgress.total
          : info.totalPages;
        const resolvedInfo: WorkspaceInfo = {
          ...info,
          totalPages: effectiveTotalPages,
          isIndexing: effectiveIsIndexing,
        };

        set({
          workspaceInfo: resolvedInfo,
          tree,
          pinnedPaths: wsCfg?.pinnedPaths ?? [],
          folderViews: wsCfg?.folderViews ?? {},
          savedViews: wsCfg?.savedViews ?? [],
          pendingTaskFilter: null,
          minimizeToTray: wsCfg?.minimizeToTray ?? cfg.minimizeToTray,
          theme,
          isIndexing: effectiveIsIndexing,
          indexProgress:
            pendingProgress && !pendingProgress.done
              ? {
                  processed: pendingProgress.processed,
                  total: pendingProgress.total,
                }
              : null,
          tabs: [],
          activeTabId: null,
          history: [],
          historyIndex: -1,
          sidePeekRelPath: null,
          splitPanePath: null,
        });

        if (
          !effectiveIsIndexing &&
          effectiveTotalPages === 0 &&
          countTreeFiles(tree) === 0
        ) {
          const seeded = await seedStarterWorkspaceIfEmpty(resolvedInfo.rootPath);
          if (seeded) {
            const refreshedTree = await getWorkspaceTree();
            set({ tree: refreshedTree });
            await get().openNoteTab("Mulai di Sini.md", "Mulai di Sini");
            return resolvedInfo;
          }
        }

        if (wsCfg?.lastOpenedPath) {
          try {
            await get().openNoteTab(wsCfg.lastOpenedPath);
          } catch {
            // Last opened note may have been moved/deleted externally
          }
        }

        return resolvedInfo;
      } catch (err) {
        if (inFlightOpenSeq === myOpenSeq) {
          inFlightOpenSeq = null;
          bufferedIndexProgress = null;
        }
        set({
          error: formatAppError(err),
          isIndexing: false,
          indexProgress: null,
        });
        throw err;
      }
    },

    refreshTree: async () => {
      const tree = await getWorkspaceTree();
      set({ tree });
      return tree;
    },

    handleIndexProgress: async (processed, total, done) => {
      if (inFlightOpenSeq !== null) {
        if (!(bufferedIndexProgress?.done && !done)) {
          bufferedIndexProgress = { processed, total, done };
        }
        set({
          isIndexing: !done,
          indexProgress: done ? null : { processed, total },
        });
        return;
      }

      set({
        isIndexing: !done,
        indexProgress: done ? null : { processed, total },
      });
      if (!done) {
        return;
      }
      const info = get().workspaceInfo;
      if (!info) {
        return;
      }
      const tree = await getWorkspaceTree();
      set((state) => ({
        tree,
        isIndexing: false,
        workspaceInfo: state.workspaceInfo
          ? { ...state.workspaceInfo, totalPages: total, isIndexing: false }
          : null,
      }));

      if (total === 0 && countTreeFiles(tree) === 0) {
        const seeded = await seedStarterWorkspaceIfEmpty(info.rootPath);
        if (seeded) {
          const refreshedTree = await getWorkspaceTree();
          set({ tree: refreshedTree });
          await get().openNoteTab("Mulai di Sini.md", "Mulai di Sini");
        }
      }
    },

    setTree: (tree) => {
      set({ tree });
    },

    openNoteTab: async (relPath, title) => {
      const doc = await useEditorStore.getState().openNote(relPath);
      pushOrActivateEntry(
        {
          kind: "note",
          relPath: doc.relPath,
          title: title ?? (doc.title || deriveNoteTitle(doc.relPath)),
        },
        true
      );
      return doc;
    },

    openFolderTab: (folderRelPath, title) => {
      const folderName =
        title ?? (folderRelPath.split("/").pop() || get().workspaceInfo?.name || "Folder");
      pushOrActivateEntry(
        {
          kind: "folder",
          relPath: folderRelPath,
          title: folderName,
        },
        true
      );
    },

    openAllTasksTab: () => {
      pushOrActivateEntry(
        {
          kind: "all-tasks",
          title: get().language === "id" ? "Semua Task" : "All Tasks",
        },
        true
      );
    },

    openGraphTab: () => {
      pushOrActivateEntry(
        {
          kind: "graph",
          title: get().language === "id" ? "Grafik" : "Graph",
        },
        true
      );
    },

    openTodayTab: async (date) => {
      const targetDate = date ?? todayIsoDate();
      const doc = await openDailyNote(targetDate);
      useEditorStore.getState().setActiveDocument(doc);
      pushOrActivateEntry(
        {
          kind: "today",
          relPath: doc.relPath,
          date: targetDate,
          title: targetDate,
        },
        true
      );
      await get().refreshTree().catch(() => undefined);
      return doc;
    },

    activateTab: async (tabId) => {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab) return;

      if (tab.kind === "note" && tab.relPath) {
        await useEditorStore.getState().openNote(tab.relPath);
      } else if (tab.kind === "today") {
        const doc = await openDailyNote(tab.date);
        useEditorStore.getState().setActiveDocument(doc);
      }

      pushOrActivateEntry(
        {
          kind: tab.kind,
          title: tab.title,
          relPath: tab.relPath,
          date: tab.date,
        },
        true
      );
    },

    closeTab: async (tabId) => {
      const { tabs, activeTabId } = get();
      const idx = tabs.findIndex((t) => t.id === tabId);
      if (idx < 0) return;

      const closingTab = tabs[idx];
      if (closingTab.relPath) {
        await useEditorStore
          .getState()
          .flushPendingSave(closingTab.relPath)
          .catch(() => undefined);
      }

      const nextTabs = tabs.filter((t) => t.id !== tabId);
      let nextActiveId = activeTabId;
      if (activeTabId === tabId) {
        if (nextTabs.length === 0) {
          nextActiveId = null;
        } else {
          const fallbackIdx = Math.min(idx, nextTabs.length - 1);
          nextActiveId = nextTabs[fallbackIdx].id;
          const nextTab = nextTabs[fallbackIdx];
          if (nextTab.relPath && (nextTab.kind === "note" || nextTab.kind === "today")) {
            await useEditorStore
              .getState()
              .openNote(nextTab.relPath)
              .catch(() => undefined);
          }
        }
      }

      set({
        tabs: nextTabs,
        activeTabId: nextActiveId,
      });
    },

    goBack: async () => {
      const { history, historyIndex } = get();
      if (historyIndex <= 0) return;
      const targetIdx = historyIndex - 1;
      const entry = history[targetIdx];
      set({ historyIndex: targetIdx });

      if (entry.kind === "note" && entry.relPath) {
        await useEditorStore.getState().openNote(entry.relPath);
      } else if (entry.kind === "today") {
        const doc = await openDailyNote(entry.date);
        useEditorStore.getState().setActiveDocument(doc);
      }
      pushOrActivateEntry(entry, false);
    },

    goForward: async () => {
      const { history, historyIndex } = get();
      if (historyIndex < 0 || historyIndex >= history.length - 1) return;
      const targetIdx = historyIndex + 1;
      const entry = history[targetIdx];
      set({ historyIndex: targetIdx });

      if (entry.kind === "note" && entry.relPath) {
        await useEditorStore.getState().openNote(entry.relPath);
      } else if (entry.kind === "today") {
        const doc = await openDailyNote(entry.date);
        useEditorStore.getState().setActiveDocument(doc);
      }
      pushOrActivateEntry(entry, false);
    },

    openSidePeek: (relPath) => {
      set({ sidePeekRelPath: relPath });
      void useEditorStore.getState().openNote(relPath).catch(() => undefined);
    },

    closeSidePeek: () => {
      set({ sidePeekRelPath: null });
    },

    openInSplitPane: async (relPath) => {
      set({ splitPanePath: relPath });
      if (!useEditorStore.getState().documentsByPath[relPath]) {
        await useEditorStore
          .getState()
          .loadNoteInBackground(relPath)
          .catch(() => undefined);
      }
    },

    closeSplitPane: () => {
      set({ splitPanePath: null });
    },

    toggleSidebar: () => {
      set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
    },

    toggleFolderExpanded: (relPath) => {
      set((state) => ({
        expandedFolders: {
          ...state.expandedFolders,
          [relPath]: !state.expandedFolders[relPath],
        },
      }));
    },

    togglePinPath: async (relPath) => {
      const exists = get().pinnedPaths.includes(relPath);
      const nextPinned = exists
        ? get().pinnedPaths.filter((p) => p !== relPath)
        : [...get().pinnedPaths, relPath];
      set({ pinnedPaths: nextPinned });
      if (get().workspaceInfo) {
        await saveWorkspaceConfig(buildWorkspaceConfigSnapshot(get())).catch(
          () => undefined
        );
        await get().refreshTree().catch(() => undefined);
      }
    },

    setFolderView: async (folderRelPath, config) => {
      set((state) => ({
        folderViews: {
          ...state.folderViews,
          [folderRelPath]: config,
        },
      }));
      if (get().workspaceInfo) {
        await saveWorkspaceConfig(buildWorkspaceConfigSnapshot(get())).catch(
          () => undefined
        );
      }
    },

    setTheme: async (theme) => {
      applyThemeToDocument(theme, true);
      persistPreference(THEME_STORAGE_KEY, theme);
      set({ theme });
      if (get().workspaceInfo) {
        await saveWorkspaceConfig(buildWorkspaceConfigSnapshot(get())).catch(
          () => undefined
        );
      }
    },

    cycleTheme: async () => {
      const order: ThemeMode[] = ["light", "dark", "system"];
      const current = get().theme;
      const next = order[(order.indexOf(current) + 1) % order.length];
      await get().setTheme(next);
    },

    setLanguage: (lang) => {
      persistPreference(LANG_STORAGE_KEY, lang);
      set({ language: lang });
    },

    saveFilterView: async (name, filter) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const nextItem: SavedViewConfig = {
        id: `view-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmed,
        query: filter.query,
        priority: filter.priority,
        tag: filter.tag,
      };
      set((state) => ({ savedViews: [...state.savedViews, nextItem] }));
      if (isTauriRuntime()) {
        await saveWorkspaceConfig(buildWorkspaceConfigSnapshot(get())).catch(
          () => undefined
        );
      }
    },

    deleteSavedView: async (id) => {
      set((state) => ({
        savedViews: state.savedViews.filter((v) => v.id !== id),
      }));
      if (isTauriRuntime()) {
        await saveWorkspaceConfig(buildWorkspaceConfigSnapshot(get())).catch(
          () => undefined
        );
      }
    },

    openFilteredTasksView: (filter) => {
      set({ pendingTaskFilter: filter });
      get().openAllTasksTab();
    },

    clearPendingTaskFilter: () => {
      set({ pendingTaskFilter: null });
    },

    createAndOpenNote: async (folderRelPath, title, templateRelPath) => {
      const doc = await createNote(folderRelPath, title, templateRelPath);
      await get().refreshTree().catch(() => undefined);
      if (folderRelPath) {
        set((state) => ({
          expandedFolders: { ...state.expandedFolders, [folderRelPath]: true },
        }));
      }
      useEditorStore.getState().setActiveDocument(doc);
      pushOrActivateEntry(
        {
          kind: "note",
          relPath: doc.relPath,
          title: doc.title || deriveNoteTitle(doc.relPath),
        },
        true
      );
      return doc;
    },

    createFolderAndRefresh: async (parentRelPath, folderName) => {
      const createdRelPath = await createFolder(parentRelPath, folderName);
      set((state) => ({
        expandedFolders: {
          ...state.expandedFolders,
          ...(parentRelPath ? { [parentRelPath]: true } : {}),
          [createdRelPath]: true,
        },
      }));
      await get().refreshTree().catch(() => undefined);
      return createdRelPath;
    },

    deleteNoteAndCleanup: async (relPath) => {
      await deleteNote(relPath);
      useEditorStore.getState().handleExternalFileDeleted(relPath);
      set((state) => {
        const nextTabs = state.tabs.filter((t) => t.relPath !== relPath);
        const nextActive =
          state.activeTabId && !nextTabs.some((t) => t.id === state.activeTabId)
            ? (nextTabs[nextTabs.length - 1]?.id ?? null)
            : state.activeTabId;
        return {
          tabs: nextTabs,
          activeTabId: nextActive,
          pinnedPaths: state.pinnedPaths.filter((p) => p !== relPath),
          sidePeekRelPath: state.sidePeekRelPath === relPath ? null : state.sidePeekRelPath,
          splitPanePath: state.splitPanePath === relPath ? null : state.splitPanePath,
        };
      });
      await get().refreshTree().catch(() => undefined);
      void useTaskStore.getState().loadAllTasks().catch(() => undefined);
    },

    moveTreeNode: async (oldRelPath, targetFolderRelPath, isDir) => {
      const cleanOld = oldRelPath.trim().replace(/^\/+|\/+$/g, "");
      const cleanTargetFolder = targetFolderRelPath.trim().replace(/^\/+|\/+$/g, "");
      if (!cleanOld) return;

      const leafName = cleanOld.split("/").pop() ?? cleanOld;
      const newRelPath = cleanTargetFolder
        ? `${cleanTargetFolder}/${leafName}`
        : leafName;

      if (newRelPath === cleanOld) return;
      if (isDir) {
        if (
          cleanTargetFolder === cleanOld ||
          cleanTargetFolder.startsWith(`${cleanOld}/`)
        ) {
          return;
        }
        await get().renameFolderAndRefresh(cleanOld, newRelPath);
        return;
      }

      const editorStore = useEditorStore.getState();
      await editorStore.flushPendingSave(cleanOld).catch(() => undefined);
      const res = await renameNote(cleanOld, newRelPath);
      editorStore.renameDocumentPath(cleanOld, res.newRelPath);
      get().handleNoteRenamed(cleanOld, res.newRelPath);
      await get().refreshTree().catch(() => undefined);
      void useTaskStore.getState().loadAllTasks().catch(() => undefined);
    },

    renameFolderAndRefresh: async (oldRelPath, newRelPath) => {
      const res = await renameFolder(oldRelPath, newRelPath);
      const updatedRel = res.newRelPath;
      const oldPrefix = `${oldRelPath}/`;
      set((state) => ({
        tabs: state.tabs.map((tab) => {
          if (tab.kind === "folder" && tab.relPath === oldRelPath) {
            return {
              ...tab,
              id: `folder:${updatedRel}`,
              relPath: updatedRel,
              title: updatedRel.split("/").pop() || updatedRel,
            };
          }
          if (tab.relPath && tab.relPath.startsWith(oldPrefix)) {
            const nextRel = `${updatedRel}/${tab.relPath.slice(oldPrefix.length)}`;
            return {
              ...tab,
              id: tab.kind === "note" ? `note:${nextRel}` : tab.id,
              relPath: nextRel,
            };
          }
          return tab;
        }),
        expandedFolders: {
          ...state.expandedFolders,
          [updatedRel]: true,
        },
      }));
      await get().refreshTree().catch(() => undefined);
      void useTaskStore.getState().loadAllTasks().catch(() => undefined);
    },

    deleteFolderAndCleanup: async (relPath) => {
      await deleteFolder(relPath);
      const prefix = `${relPath}/`;
      set((state) => {
        const nextTabs = state.tabs.filter(
          (t) => t.relPath !== relPath && !t.relPath?.startsWith(prefix)
        );
        const nextActive =
          state.activeTabId && !nextTabs.some((t) => t.id === state.activeTabId)
            ? (nextTabs[nextTabs.length - 1]?.id ?? null)
            : state.activeTabId;
        return {
          tabs: nextTabs,
          activeTabId: nextActive,
          pinnedPaths: state.pinnedPaths.filter((p) => !p.startsWith(prefix)),
          sidePeekRelPath: state.sidePeekRelPath?.startsWith(prefix)
            ? null
            : state.sidePeekRelPath,
          splitPanePath: state.splitPanePath?.startsWith(prefix)
            ? null
            : state.splitPanePath,
        };
      });
      await get().refreshTree().catch(() => undefined);
      void useTaskStore.getState().loadAllTasks().catch(() => undefined);
    },

    handleNoteRenamed: (oldRelPath, newRelPath, newTitle) => {
      const resolvedTitle = newTitle?.trim() || deriveNoteTitle(newRelPath);
      const oldTabId = `note:${oldRelPath}`;
      const newTabId = `note:${newRelPath}`;
      set((state) => {
        const nextTabs = state.tabs.map((tab) => {
          if (tab.relPath !== oldRelPath) {
            return tab;
          }
          return {
            ...tab,
            id: tab.kind === "note" ? newTabId : tab.id,
            relPath: newRelPath,
            title: resolvedTitle,
          };
        });
        const nextActiveTabId =
          state.activeTabId === oldTabId ? newTabId : state.activeTabId;
        const nextHistory = state.history.map((entry) =>
          entry.relPath === oldRelPath
            ? { ...entry, relPath: newRelPath, title: resolvedTitle }
            : entry
        );
        const nextPinned = state.pinnedPaths.map((p) =>
          p === oldRelPath ? newRelPath : p
        );
        return {
          tabs: nextTabs,
          activeTabId: nextActiveTabId,
          history: nextHistory,
          pinnedPaths: nextPinned,
          sidePeekRelPath:
            state.sidePeekRelPath === oldRelPath
              ? newRelPath
              : state.sidePeekRelPath,
          splitPanePath:
            state.splitPanePath === oldRelPath
              ? newRelPath
              : state.splitPanePath,
        };
      });
      void get().refreshTree().catch(() => undefined);
    },

    reset: () => {
      activeOpenSeq += 1;
      inFlightOpenSeq = null;
      bufferedIndexProgress = null;
      seededWorkspaces.clear();
      set({
        workspaceInfo: null,
        tree: [],
        pinnedPaths: [],
        folderViews: {},
        savedViews: [],
        pendingTaskFilter: null,
        minimizeToTray: true,
        theme: "light",
        language: "id",
        isIndexing: false,
        indexProgress: null,
        sidebarCollapsed: false,
        expandedFolders: { Tasks: true, Daily: true },
        tabs: [],
        activeTabId: null,
        history: [],
        historyIndex: -1,
        sidePeekRelPath: null,
        splitPanePath: null,
        error: null,
      });
    },
  };
});
