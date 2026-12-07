import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceStore } from "../workspaceStore";
import { useEditorStore } from "../editorStore";
import * as tauri from "../../lib/tauri";
import type { NoteDocument } from "../../types/ipc";

vi.mock("../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../lib/tauri")>("../../lib/tauri");
  return {
    ...actual,
    openWorkspace: vi.fn(),
    getAppConfig: vi.fn(),
    getWorkspaceTree: vi.fn(),
    createNote: vi.fn(),
    saveNote: vi.fn(),
    readNote: vi.fn(),
    openDailyNote: vi.fn(),
    saveWorkspaceConfig: vi.fn(),
  };
});

function makeDoc(relPath: string, title: string, hash = "h1"): NoteDocument {
  return {
    id: `id-${relPath}`,
    relPath,
    title,
    icon: null,
    hasFrontmatter: false,
    frontmatter: {},
    bodyMarkdown: `# ${title}`,
    rawContent: `# ${title}`,
    contentHash: hash,
    updatedAt: "2026-12-07T00:00:00Z",
  };
}

describe("workspaceStore onboarding seeding & navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useWorkspaceStore.getState().reset();
    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "id",
      workspaceConfig: null,
    });
    vi.mocked(tauri.saveWorkspaceConfig).mockResolvedValue(undefined);
  });

  it("seeds starter notes only when workspace has zero pages and empty tree", async () => {
    const emptyVault = "D:\\Vaults\\BrandNewEmpty";
    vi.mocked(tauri.openWorkspace).mockResolvedValueOnce({
      rootPath: emptyVault,
      name: "BrandNewEmpty",
      totalPages: 0,
      isIndexing: true,
      indexedMs: 2,
    });
    vi.mocked(tauri.getWorkspaceTree)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { name: "Mulai di Sini.md", relPath: "Mulai di Sini.md", isDir: false },
      ]);

    vi.mocked(tauri.createNote).mockImplementation(async (folder, title) => {
      const rel = folder ? `${folder}/${title}.md` : `${title}.md`;
      return makeDoc(rel, title);
    });
    vi.mocked(tauri.saveNote).mockResolvedValue({
      contentHash: "h2",
      updatedAt: "2026-12-07T00:00:01Z",
      id: "id-new",
    });
    vi.mocked(tauri.readNote).mockResolvedValue(
      makeDoc("Mulai di Sini.md", "Mulai di Sini", "h2")
    );

    await useWorkspaceStore.getState().openWorkspaceAt(emptyVault);
    expect(tauri.createNote).not.toHaveBeenCalled();

    await useWorkspaceStore.getState().handleIndexProgress(0, 0, true);

    expect(tauri.createNote).toHaveBeenCalledTimes(4);
    expect(tauri.createNote).toHaveBeenNthCalledWith(1, "", "Mulai di Sini");
    expect(tauri.createNote).toHaveBeenNthCalledWith(
      2,
      "Tasks",
      "Rencanakan minggu ini"
    );
    expect(tauri.createNote).toHaveBeenNthCalledWith(
      3,
      "Tasks",
      "Catat ide cepat dengan Smart Input"
    );
    expect(tauri.createNote).toHaveBeenNthCalledWith(
      4,
      "Tasks",
      "Review catatan harian"
    );
    expect(useWorkspaceStore.getState().activeTabId).toBe("note:Mulai di Sini.md");
  });

  it("never seeds starter notes into a non-empty existing workspace", async () => {
    const existingVault = "D:\\Vaults\\Existing";
    vi.mocked(tauri.openWorkspace).mockResolvedValueOnce({
      rootPath: existingVault,
      name: "Existing",
      totalPages: 2,
      isIndexing: true,
      indexedMs: 4,
    });
    vi.mocked(tauri.getWorkspaceTree).mockResolvedValue([
      { name: "Journal.md", relPath: "Journal.md", isDir: false },
    ]);

    await useWorkspaceStore.getState().openWorkspaceAt(existingVault);
    await useWorkspaceStore.getState().handleIndexProgress(2, 2, true);

    expect(tauri.createNote).not.toHaveBeenCalled();
  });

  it("supports browser tabs and Back/Forward history stack", async () => {
    vi.mocked(tauri.readNote)
      .mockResolvedValueOnce(makeDoc("A.md", "Alpha"))
      .mockResolvedValueOnce(makeDoc("B.md", "Beta"))
      .mockResolvedValueOnce(makeDoc("A.md", "Alpha"))
      .mockResolvedValueOnce(makeDoc("B.md", "Beta"));

    await useWorkspaceStore.getState().openNoteTab("A.md");
    await useWorkspaceStore.getState().openNoteTab("B.md");

    expect(useWorkspaceStore.getState().tabs).toHaveLength(2);
    expect(useWorkspaceStore.getState().activeTabId).toBe("note:B.md");

    await useWorkspaceStore.getState().goBack();
    expect(useWorkspaceStore.getState().activeTabId).toBe("note:A.md");

    await useWorkspaceStore.getState().goForward();
    expect(useWorkspaceStore.getState().activeTabId).toBe("note:B.md");

    await useWorkspaceStore.getState().closeTab("note:B.md");
    expect(useWorkspaceStore.getState().tabs).toHaveLength(1);
    expect(useWorkspaceStore.getState().activeTabId).toBe("note:A.md");
  });
});
