import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as dialog from "@tauri-apps/plugin-dialog";
import * as tauri from "../../../lib/tauri";
import { useEditorStore } from "../../../stores/editorStore";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type {
  FileChangedEvent,
  FileDeletedEvent,
  HealthDiagnostics,
  ImportSummary,
  NoteDocument,
} from "../../../types/ipc";
import { ExternalConflictBanner } from "../../banners/ExternalConflictBanner";
import { AppShell } from "../../layout/AppShell";
import { DiagnosticsModal } from "../DiagnosticsModal";
import { NotionImportModal } from "../NotionImportModal";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    getAppConfig: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
    listAllTasks: vi.fn().mockResolvedValue([]),
    readNote: vi.fn(),
    saveNote: vi.fn(),
    createNote: vi.fn(),
    importNotionZip: vi.fn(),
    getHealthDiagnostics: vi.fn(),
    exportDiagnosticsBundle: vi.fn(),
    onIndexProgress: vi.fn().mockResolvedValue(() => {}),
    onTreeUpdated: vi.fn().mockResolvedValue(() => {}),
    onOpenToday: vi.fn().mockResolvedValue(() => {}),
    onReminderDue: vi.fn().mockResolvedValue(() => {}),
    onFileChanged: vi.fn().mockResolvedValue(() => {}),
    onFileDeleted: vi.fn().mockResolvedValue(() => {}),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-1",
    relPath: "Notes/Alpha.md",
    title: "Alpha",
    icon: null,
    hasFrontmatter: true,
    frontmatter: { status: "To Do" },
    bodyMarkdown: "Initial body",
    rawContent: "---\nstatus: To Do\n---\nInitial body",
    contentHash: "H1",
    updatedAt: "2026-12-08T00:00:00Z",
    ...overrides,
  };
}

describe("Phase 3 Task 5: ExternalConflictBanner, NotionImportModal & DiagnosticsModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({
      language: "en",
      workspaceInfo: {
        rootPath: "D:\\Notes",
        name: "Notes",
        totalPages: 2,
        isIndexing: false,
        indexedMs: 5,
      },
    });
    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
  });

  it("test_external_file_change_auto_reloads_clean_and_banners_dirty", async () => {
    let fileChangedCb: ((payload: FileChangedEvent) => void) | undefined;
    let fileDeletedCb: ((payload: FileDeletedEvent) => void) | undefined;

    vi.mocked(tauri.onFileChanged).mockImplementation(async (cb) => {
      fileChangedCb = cb;
      return () => {};
    });
    vi.mocked(tauri.onFileDeleted).mockImplementation(async (cb) => {
      fileDeletedCb = cb;
      return () => {};
    });

    const cleanDoc = makeDoc({
      relPath: "Notes/Clean.md",
      title: "Clean",
      bodyMarkdown: "Original clean body",
      rawContent: "---\nstatus: To Do\n---\nOriginal clean body",
      contentHash: "H_CLEAN_1",
    });
    const dirtyDoc = makeDoc({
      relPath: "Notes/Dirty.md",
      title: "Dirty",
      bodyMarkdown: "Original dirty body",
      rawContent: "---\nstatus: To Do\n---\nOriginal dirty body",
      contentHash: "H_DIRTY_1",
    });

    useEditorStore.getState().setActiveDocument(cleanDoc);
    useEditorStore.getState().setActiveDocument(dirtyDoc);
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "note:Notes/Dirty.md",
          kind: "note",
          title: "Dirty",
          relPath: "Notes/Dirty.md",
        },
      ],
      activeTabId: "note:Notes/Dirty.md",
    });

    render(<AppShell />);
    await waitFor(() => {
      expect(tauri.onFileChanged).toHaveBeenCalledTimes(1);
      expect(tauri.onFileDeleted).toHaveBeenCalledTimes(1);
    });

    // 1. Self-write events must be ignored
    await act(async () => {
      fileChangedCb?.({
        relPath: "Notes/Clean.md",
        newHash: "H_SELF",
        source: "self",
      });
    });
    expect(tauri.readNote).not.toHaveBeenCalled();

    // 2. External change on a CLEAN session auto-reloads via reloadNoteFromDisk
    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({
        relPath: "Notes/Clean.md",
        title: "Clean",
        bodyMarkdown: "Externally updated clean body",
        rawContent: "---\nstatus: To Do\n---\nExternally updated clean body",
        contentHash: "H_CLEAN_2",
      })
    );

    await act(async () => {
      fileChangedCb?.({
        relPath: "Notes/Clean.md",
        newHash: "H_CLEAN_2",
        source: "external",
      });
    });

    await waitFor(() => {
      const reloaded = useEditorStore.getState().documentsByPath["Notes/Clean.md"];
      expect(reloaded?.baseHash).toBe("H_CLEAN_2");
      expect(reloaded?.document.bodyMarkdown).toBe("Externally updated clean body");
      expect(reloaded?.conflict).toBeNull();
    });

    // 3. External change on a DIRTY session surfaces ExternalConflictBanner without clobbering edits
    act(() => {
      useEditorStore.getState().scheduleSaveNote("Notes/Dirty.md", {
        bodyMarkdown: "Unsaved local edits",
      });
    });

    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({
        relPath: "Notes/Dirty.md",
        title: "Dirty",
        bodyMarkdown: "Disk edit from external app",
        rawContent: "---\nstatus: To Do\n---\nDisk edit from external app",
        contentHash: "H_DIRTY_2",
      })
    );

    await act(async () => {
      fileChangedCb?.({
        relPath: "Notes/Dirty.md",
        newHash: "H_DIRTY_2",
        source: "external",
      });
    });

    await waitFor(() => {
      const dirtySession =
        useEditorStore.getState().documentsByPath["Notes/Dirty.md"];
      expect(dirtySession?.isDirty).toBe(true);
      expect(dirtySession?.pendingBodyMarkdown).toBe("Unsaved local edits");
      expect(dirtySession?.conflict).toEqual({
        diskHash: "H_DIRTY_2",
        diskContent: "---\nstatus: To Do\n---\nDisk edit from external app",
      });
    });

    expect(screen.getByTestId("external-conflict-banner")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /reload from disk/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /keep mine/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /save as copy/i })
    ).toBeInTheDocument();

    // 4. Keep Mine saves local edits with pre_conflict snapshot against diskHash
    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H_DIRTY_3",
      updatedAt: "2026-12-08T01:00:00Z",
      id: "note-1",
    });
    fireEvent.click(screen.getByRole("button", { name: /keep mine/i }));
    await waitFor(() => {
      expect(tauri.saveNote).toHaveBeenCalledWith("Notes/Dirty.md", "H_DIRTY_2", {
        bodyMarkdown: "Unsaved local edits",
        snapshotReason: "pre_conflict",
      });
      expect(
        useEditorStore.getState().documentsByPath["Notes/Dirty.md"]?.conflict
      ).toBeNull();
    });

    // 5. External delete sets deletedOnDisk and renders restore/close banner
    await act(async () => {
      fileDeletedCb?.({ relPath: "Notes/Dirty.md" });
    });

    await waitFor(() => {
      expect(
        useEditorStore.getState().documentsByPath["Notes/Dirty.md"]?.deletedOnDisk
      ).toBe(true);
      const deletedBanner = screen.getByTestId("external-deleted-banner");
      expect(deletedBanner).toBeInTheDocument();
      expect(
        within(deletedBanner).getByRole("button", { name: /restore/i })
      ).toBeInTheDocument();
      expect(
        within(deletedBanner).getByRole("button", { name: /^close tab$/i })
      ).toBeInTheDocument();
    });

    // 5b. Restore / Recreate on Disk restores the note with local content
    const recreatedDoc = makeDoc({
      relPath: "Notes/Dirty.md",
      title: "Dirty",
      bodyMarkdown: "",
      rawContent: "",
      contentHash: "H_RECREATED_1",
    });
    vi.mocked(tauri.createNote).mockResolvedValueOnce(recreatedDoc);
    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H_RECREATED_2",
      updatedAt: "2026-12-08T01:02:00Z",
      id: "note-1",
    });
    vi.mocked(tauri.readNote).mockResolvedValueOnce({
      ...recreatedDoc,
      bodyMarkdown: "Unsaved local edits",
      contentHash: "H_RECREATED_2",
    });

    fireEvent.click(
      within(screen.getByTestId("external-deleted-banner")).getByRole(
        "button",
        { name: /restore/i }
      )
    );
    await waitFor(() => {
      expect(tauri.createNote).toHaveBeenCalledWith("Notes", "Dirty");
      expect(
        useEditorStore.getState().documentsByPath["Notes/Dirty.md"]?.deletedOnDisk
      ).toBe(false);
    });

    // 6. Save as Copy creates "<Title> (Conflict Copy).md"
    act(() => {
      useEditorStore.getState().setActiveDocument(dirtyDoc);
      useEditorStore.getState().scheduleSaveNote("Notes/Dirty.md", {
        bodyMarkdown: "My copy body",
      });
    });
    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({
        relPath: "Notes/Dirty.md",
        title: "Dirty",
        bodyMarkdown: "Disk edit",
        rawContent: "Disk edit",
        contentHash: "H_DIRTY_4",
      })
    );
    await act(async () => {
      await useEditorStore
        .getState()
        .handleExternalFileChanged("Notes/Dirty.md", "H_DIRTY_4");
    });

    const copyCreatedDoc = makeDoc({
      id: "note-copy",
      relPath: "Notes/Dirty (Conflict Copy).md",
      title: "Dirty (Conflict Copy)",
      bodyMarkdown: "",
      rawContent: "",
      contentHash: "H_COPY_1",
    });
    vi.mocked(tauri.createNote).mockResolvedValueOnce(copyCreatedDoc);
    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H_COPY_2",
      updatedAt: "2026-12-08T01:05:00Z",
      id: "note-copy",
    });
    vi.mocked(tauri.readNote)
      .mockResolvedValueOnce(
        makeDoc({
          relPath: "Notes/Dirty.md",
          title: "Dirty",
          bodyMarkdown: "Disk edit",
          rawContent: "Disk edit",
          contentHash: "H_DIRTY_4",
        })
      )
      .mockResolvedValueOnce({
        ...copyCreatedDoc,
        bodyMarkdown: "My copy body",
        contentHash: "H_COPY_2",
      });

    const { unmount } = render(<ExternalConflictBanner relPath="Notes/Dirty.md" />);
    const copyButtons = screen.getAllByRole("button", { name: /save as copy/i });
    fireEvent.click(copyButtons[0]);

    await waitFor(() => {
      expect(tauri.createNote).toHaveBeenCalledWith(
        "Notes",
        "Dirty (Conflict Copy)"
      );
      expect(tauri.saveNote).toHaveBeenCalledWith(
        "Notes/Dirty (Conflict Copy).md",
        "H_COPY_1",
        expect.objectContaining({ bodyMarkdown: "My copy body" })
      );
    });
    unmount();
  });

  it("test_notion_import_modal_runs_import_and_renders_summary", async () => {
    const summary: ImportSummary = {
      importedPages: 12,
      importedDatabases: 2,
      importedAssets: 5,
      rewrittenLinks: 19,
      warnings: ["Skipped empty file Empty.md"],
    };
    vi.mocked(dialog.open).mockResolvedValueOnce("D:\\Exports\\notion.zip");
    vi.mocked(tauri.importNotionZip).mockResolvedValueOnce(summary);
    vi.mocked(tauri.getWorkspaceTree).mockResolvedValueOnce([
      { name: "Imported", relPath: "Imported", isDir: true, children: [] },
    ]);
    vi.mocked(tauri.listAllTasks).mockResolvedValueOnce([]);

    const onClose = vi.fn();
    render(<NotionImportModal isOpen={true} onClose={onClose} />);

    // Pick .zip via dialog.open
    fireEvent.click(screen.getByRole("button", { name: /choose.*\.zip|browse/i }));
    const zipInput = screen.getByLabelText(/notion.*\.zip|zip file/i) as HTMLInputElement;
    await waitFor(() => {
      expect(dialog.open).toHaveBeenCalledTimes(1);
      expect(zipInput.value).toBe("D:\\Exports\\notion.zip");
    });

    const folderInput = screen.getByLabelText(/target folder/i) as HTMLInputElement;
    expect(folderInput.value).toBe("Imported/Notion");
    fireEvent.change(folderInput, { target: { value: "Imports/Work" } });

    fireEvent.click(screen.getByRole("button", { name: /import notion/i }));

    await waitFor(() => {
      expect(tauri.importNotionZip).toHaveBeenCalledWith(
        "D:\\Exports\\notion.zip",
        "Imports/Work"
      );
      expect(tauri.getWorkspaceTree).toHaveBeenCalled();
      expect(tauri.listAllTasks).toHaveBeenCalled();
    });

    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("19")).toBeInTheDocument();
    expect(
      screen.getByText("Skipped empty file Empty.md")
    ).toBeInTheDocument();
  });

  it("test_diagnostics_modal_displays_health_metrics", async () => {
    const metrics: HealthDiagnostics = {
      totalPages: 42,
      totalTasks: 17,
      indexSizeBytes: 262144,
      snapshotSizeBytes: 65536,
      ftsLatencyMs: 8,
      lastErrors: [
        "2026-12-08T01:00:00Z WARN watcher skipped <WORKSPACE>/<REDACTED_PATH>",
      ],
    };
    vi.mocked(tauri.getHealthDiagnostics).mockResolvedValueOnce(metrics);
    vi.mocked(dialog.save).mockResolvedValueOnce("D:\\diag-bundle.json");
    vi.mocked(tauri.exportDiagnosticsBundle).mockResolvedValueOnce(undefined);

    const onClose = vi.fn();
    render(<DiagnosticsModal isOpen={true} onClose={onClose} />);

    await waitFor(() => {
      expect(tauri.getHealthDiagnostics).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("17")).toBeInTheDocument();
    expect(screen.getByText(/8\s*ms/i)).toBeInTheDocument();
    expect(screen.getByText(/256(\.0)?\s*KB/i)).toBeInTheDocument();
    expect(screen.getByText(/64(\.0)?\s*KB/i)).toBeInTheDocument();
    expect(
      screen.getByText(/watcher skipped <WORKSPACE>\/<REDACTED_PATH>/i)
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /export sanitized bundle/i })
    );

    await waitFor(() => {
      expect(dialog.save).toHaveBeenCalledTimes(1);
      expect(tauri.exportDiagnosticsBundle).toHaveBeenCalledWith(
        "D:\\diag-bundle.json"
      );
    });
  });

  it("wires NotionImportModal and DiagnosticsModal triggers in AppShell TopBar", async () => {
    vi.mocked(tauri.getHealthDiagnostics).mockResolvedValueOnce({
      totalPages: 5,
      totalTasks: 1,
      indexSizeBytes: 1024,
      snapshotSizeBytes: 512,
      ftsLatencyMs: 2,
      lastErrors: [],
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("topbar-notion-import-button"));
    expect(screen.getByTestId("notion-import-modal")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("topbar-diagnostics-button"));
    await waitFor(() => {
      expect(screen.getByTestId("diagnostics-modal")).toBeInTheDocument();
      expect(tauri.getHealthDiagnostics).toHaveBeenCalledTimes(1);
    });
  });
});
