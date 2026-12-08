import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { useEditorStore } from "../editorStore";
import { useTaskStore } from "../taskStore";
import * as tauri from "../../lib/tauri";
import type { NoteDocument, SaveNoteResult, TaskItem, ToggleTaskResult } from "../../types/ipc";

vi.mock("../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../lib/tauri")>("../../lib/tauri");
  return {
    ...actual,
    readNote: vi.fn(),
    saveNote: vi.fn(),
    updateNoteProperties: vi.fn(),
    toggleInlineTask: vi.fn(),
    listAllTasks: vi.fn(),
    listFolderItems: vi.fn(),
  };
});

function makeNoteDoc(relPath: string, hash: string, body = "Initial body"): NoteDocument {
  return {
    id: "note-1",
    relPath,
    title: "Sprint",
    icon: null,
    hasFrontmatter: true,
    frontmatter: { status: "To Do" },
    bodyMarkdown: body,
    rawContent: `---\nstatus: To Do\n---\n${body}`,
    contentHash: hash,
    updatedAt: "2026-12-07T00:00:00Z",
  };
}

describe("editorStore per-note write serializer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useEditorStore.getState().reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("test_per_note_write_serializer_prevents_property_race", async () => {
    const relPath = "Projects/Sprint.md";
    const callOrder: string[] = [];
    const expectedHashesObserved: { op: string; expectedHash: string }[] = [];

    let resolveSave!: (value: SaveNoteResult) => void;
    vi.mocked(tauri.saveNote).mockImplementation((_rel, expectedHash) => {
      callOrder.push("saveNote:start");
      expectedHashesObserved.push({ op: "saveNote", expectedHash });
      return new Promise<SaveNoteResult>((resolve) => {
        resolveSave = resolve;
      });
    });

    vi.mocked(tauri.updateNoteProperties).mockImplementation(async (_rel, _patch, expectedHash) => {
      callOrder.push("updateNoteProperties");
      expectedHashesObserved.push({ op: "updateProperties", expectedHash });
      return {
        contentHash: "H3",
        updatedAt: "2026-12-07T00:01:00Z",
        id: "note-1",
      };
    });

    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1"));

    // Trigger debounced saveNote (800ms) and immediately call updateProperties on the same relPath
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "Updated body" });
    const propPromise = useEditorStore.getState().updateProperties(relPath, { status: "In Progress" });

    // Flushing pending debounce should immediately dispatch saveNote before updateNoteProperties runs
    await vi.runAllTicks();
    expect(tauri.saveNote).toHaveBeenCalledTimes(1);
    expect(tauri.updateNoteProperties).not.toHaveBeenCalled();

    // Resolve saveNote with H2
    resolveSave({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:00:30Z",
      id: "note-1",
    });

    await propPromise;

    expect(callOrder).toEqual(["saveNote:start", "updateNoteProperties"]);
    expect(expectedHashesObserved).toEqual([
      { op: "saveNote", expectedHash: "H1" },
      { op: "updateProperties", expectedHash: "H2" },
    ]);

    // baseHash must be synchronously updated to H3 after updateProperties completes
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H3");
    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(false);
  });

  it("flushes pending debounced save cleanly via flushPendingSave without losing baseHash sync", async () => {
    const relPath = "Notes/Quick.md";
    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:00:10Z",
      id: "note-2",
    });

    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Old"));
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "New text" });

    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(true);
    await useEditorStore.getState().flushPendingSave(relPath);

    expect(tauri.saveNote).toHaveBeenCalledTimes(1);
    expect(tauri.saveNote).toHaveBeenCalledWith(relPath, "H1", { bodyMarkdown: "New text" });
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H2");
    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(false);
  });

  it("preserves pending payload on save failure and aborts updateProperties instead of using stale hash", async () => {
    const relPath = "Notes/Retry.md";
    const ioError = { code: "IO_ERROR", message: "Transient disk lock" };

    vi.mocked(tauri.saveNote)
      .mockRejectedValueOnce(ioError)
      .mockResolvedValueOnce({
        contentHash: "H2",
        updatedAt: "2026-12-07T00:02:00Z",
        id: "note-3",
      });

    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Before"));
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "Unsaved edit" });

    // Triggering updateProperties when the flushed saveNote rejects must abort updateProperties
    await expect(
      useEditorStore.getState().updateProperties(relPath, { status: "Done" })
    ).rejects.toEqual(ioError);

    expect(tauri.saveNote).toHaveBeenCalledTimes(1);
    expect(tauri.updateNoteProperties).not.toHaveBeenCalled();
    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(true);
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H1");

    // Subsequent flushPendingSave retry must still have the preserved payload and succeed
    await useEditorStore.getState().flushPendingSave(relPath);
    expect(tauri.saveNote).toHaveBeenCalledTimes(2);
    expect(tauri.saveNote).toHaveBeenLastCalledWith(relPath, "H1", {
      bodyMarkdown: "Unsaved edit",
    });
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H2");
    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(false);
  });

  it("reloadNoteFromDisk discards dirty edits after CONFLICT_DETECTED without clobbering disk", async () => {
    const relPath = "Notes/Conflict.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Original"));
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "Stale local edit" });

    vi.mocked(tauri.saveNote).mockRejectedValueOnce({
      code: "CONFLICT_DETECTED",
      message: "Modified externally",
      diskHash: "H2",
      diskContent: "---\nstatus: To Do\n---\nExternal disk edit",
    });

    await expect(useEditorStore.getState().flushPendingSave(relPath)).rejects.toMatchObject({
      code: "CONFLICT_DETECTED",
    });

    expect(useEditorStore.getState().documentsByPath[relPath]?.conflict).toEqual({
      diskHash: "H2",
      diskContent: "---\nstatus: To Do\n---\nExternal disk edit",
    });
    expect(useEditorStore.getState().documentsByPath[relPath]?.isDirty).toBe(true);
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H1");

    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeNoteDoc(relPath, "H2", "External disk edit")
    );
    await useEditorStore.getState().reloadNoteFromDisk(relPath);

    const reloaded = useEditorStore.getState().documentsByPath[relPath];
    expect(reloaded?.isDirty).toBe(false);
    expect(reloaded?.pendingBodyMarkdown).toBeUndefined();
    expect(reloaded?.pendingRawContent).toBeUndefined();
    expect(reloaded?.conflict).toBeNull();
    expect(reloaded?.baseHash).toBe("H2");
    expect(reloaded?.document.bodyMarkdown).toBe("External disk edit");
    expect(reloaded?.revision).toBe(1);

    // Flushing afterwards must be a no-op so stale edits cannot overwrite disk
    vi.mocked(tauri.saveNote).mockClear();
    await useEditorStore.getState().flushPendingSave(relPath);
    expect(tauri.saveNote).not.toHaveBeenCalled();
  });

  it("detects external disk conflict instead of rebasing baseHash when reactivating a dirty tab", () => {
    const relPath = "Notes/DirtyTab.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Original"));
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "Unsaved local edit" });

    // Switch back to dirty tab when disk file has changed to H2
    useEditorStore
      .getState()
      .setActiveDocument(makeNoteDoc(relPath, "H2", "External disk edit"));

    const session = useEditorStore.getState().documentsByPath[relPath];
    expect(session?.baseHash).toBe("H1");
    expect(session?.isDirty).toBe(true);
    expect(session?.pendingBodyMarkdown).toBe("Unsaved local edit");
    expect(session?.conflict).toEqual({
      diskHash: "H2",
      diskContent: "---\nstatus: To Do\n---\nExternal disk edit",
    });
  });

  it("does not resurrect stale v1 payload over newer v2 when overlapping S1 fails", async () => {
    const relPath = "Notes/Overlap.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "v0"));

    let rejectS1!: (err: unknown) => void;
    vi.mocked(tauri.saveNote)
      .mockImplementationOnce(
        () =>
          new Promise<SaveNoteResult>((_resolve, reject) => {
            rejectS1 = reject;
          })
      )
      .mockResolvedValueOnce({
        contentHash: "H2",
        updatedAt: "2026-12-07T00:05:00Z",
        id: "note-1",
      });

    // S1 (v1) starts flushing
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "v1" });
    const s1Promise = useEditorStore.getState().flushPendingSave(relPath);

    // S2 (v2) is scheduled and queued behind S1 before S1 fails
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "v2" });
    const s2Promise = useEditorStore.getState().flushPendingSave(relPath);

    await vi.runAllTicks();
    rejectS1({ code: "IO_ERROR", message: "Transient S1 failure" });

    await expect(s1Promise).rejects.toMatchObject({ code: "IO_ERROR" });
    await s2Promise;

    expect(tauri.saveNote).toHaveBeenCalledTimes(2);
    expect(tauri.saveNote).toHaveBeenNthCalledWith(1, relPath, "H1", { bodyMarkdown: "v1" });
    expect(tauri.saveNote).toHaveBeenNthCalledWith(2, relPath, "H1", { bodyMarkdown: "v2" });

    const session = useEditorStore.getState().documentsByPath[relPath];
    expect(session?.baseHash).toBe("H2");
    expect(session?.isDirty).toBe(false);

    // Subsequent flush must NOT resurrect stale v1
    await useEditorStore.getState().flushPendingSave(relPath);
    expect(tauri.saveNote).toHaveBeenCalledTimes(2);
  });

  it("does not carry snapshotReason from a failed saveNowWithReason onto retries or later autosaves", async () => {
    const relPath = "Notes/PreAiRetry.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Before AI"));

    vi.mocked(tauri.saveNote)
      .mockRejectedValueOnce({ code: "IO_ERROR", message: "Disk busy" })
      .mockResolvedValueOnce({
        contentHash: "H2",
        updatedAt: "2026-12-07T00:06:00Z",
        id: "note-1",
      })
      .mockRejectedValueOnce({ code: "IO_ERROR", message: "Disk busy again" })
      .mockResolvedValueOnce({
        contentHash: "H3",
        updatedAt: "2026-12-07T00:07:00Z",
        id: "note-1",
      });

    // 1. Explicit saveNowWithReason fails -> retry via flushPendingSave must NOT send snapshotReason
    await expect(
      useEditorStore.getState().saveNowWithReason(relPath, {
        bodyMarkdown: "AI edit 1",
        snapshotReason: "pre_ai",
      })
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    expect(tauri.saveNote).toHaveBeenNthCalledWith(1, relPath, "H1", {
      bodyMarkdown: "AI edit 1",
      snapshotReason: "pre_ai",
    });

    await useEditorStore.getState().flushPendingSave(relPath);
    expect(tauri.saveNote).toHaveBeenNthCalledWith(2, relPath, "H1", {
      bodyMarkdown: "AI edit 1",
    });

    // 2. Explicit saveNowWithReason fails -> subsequent normal scheduleSaveNote autosave must NOT send snapshotReason
    await expect(
      useEditorStore.getState().saveNowWithReason(relPath, {
        bodyMarkdown: "AI edit 2",
        snapshotReason: "pre_ai",
      })
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    expect(tauri.saveNote).toHaveBeenNthCalledWith(3, relPath, "H2", {
      bodyMarkdown: "AI edit 2",
      snapshotReason: "pre_ai",
    });

    useEditorStore
      .getState()
      .scheduleSaveNote(relPath, { bodyMarkdown: "Normal manual edit" });
    await vi.advanceTimersByTimeAsync(800);

    expect(tauri.saveNote).toHaveBeenNthCalledWith(4, relPath, "H2", {
      bodyMarkdown: "Normal manual edit",
    });
  });

  it("keeps baseHash unchanged when resolveConflictKeepMine fails with IO_ERROR", async () => {
    const relPath = "Notes/KeepMineFail.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "Original"));
    useEditorStore.getState().scheduleSaveNote(relPath, { bodyMarkdown: "Local edit" });

    // Trigger conflict so diskHash = "H2" while session.baseHash remains "H1"
    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeNoteDoc(relPath, "H2", "External disk edit")
    );
    await useEditorStore.getState().handleExternalFileChanged(relPath, "H2");

    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H1");
    expect(useEditorStore.getState().documentsByPath[relPath]?.conflict?.diskHash).toBe("H2");

    const ioError = { code: "IO_ERROR", message: "Disk write failed" };
    vi.mocked(tauri.saveNote)
      .mockRejectedValueOnce(ioError)
      .mockResolvedValueOnce({
        contentHash: "H3",
        updatedAt: "2026-12-08T01:00:00Z",
        id: "note-1",
      });

    await expect(
      useEditorStore.getState().resolveConflictKeepMine(relPath)
    ).rejects.toEqual(ioError);

    expect(tauri.saveNote).toHaveBeenNthCalledWith(1, relPath, "H2", {
      bodyMarkdown: "Local edit",
      snapshotReason: "pre_conflict",
    });

    const afterFail = useEditorStore.getState().documentsByPath[relPath];
    expect(afterFail?.baseHash).toBe("H1");
    expect(afterFail?.isDirty).toBe(true);
    expect(afterFail?.conflict?.diskHash).toBe("H2");

    // Retrying Keep Mine succeeds using H2 and only then advances baseHash to H3
    await useEditorStore.getState().resolveConflictKeepMine(relPath);
    expect(tauri.saveNote).toHaveBeenNthCalledWith(2, relPath, "H2", {
      bodyMarkdown: "Local edit",
      snapshotReason: "pre_conflict",
    });

    const afterSuccess = useEditorStore.getState().documentsByPath[relPath];
    expect(afterSuccess?.baseHash).toBe("H3");
    expect(afterSuccess?.isDirty).toBe(false);
    expect(afterSuccess?.conflict).toBeNull();
  });
});

describe("taskStore sequential inline task queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useTaskStore.getState().reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("test_sequential_inline_task_hash_propagation", async () => {
    const relPath = "Daily/2026-12-07.md";
    const taskA: TaskItem = {
      kind: "inline",
      pageId: "p1",
      relPath,
      pageTitle: "2026-12-07",
      lineIndex: 3,
      title: "First item",
      status: "To Do",
      isDone: false,
      priority: null,
      dueDate: null,
      reminderAt: null,
      tags: [],
      contentHash: "H1",
    };
    const taskB: TaskItem = {
      ...taskA,
      lineIndex: 4,
      title: "Second item",
    };

    useTaskStore.setState({ tasks: [taskA, taskB] });

    const observedHashes: string[] = [];
    let resolveFirst!: (res: ToggleTaskResult) => void;

    vi.mocked(tauri.toggleInlineTask)
      .mockImplementationOnce((_rel, _line, expectedHash) => {
        observedHashes.push(expectedHash);
        return new Promise<ToggleTaskResult>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce(async (_rel, _line, expectedHash) => {
        observedHashes.push(expectedHash);
        return { newContentHash: "H3", isDone: true };
      });

    // Rapid-click two inline tasks in the same relPath
    const p1 = useTaskStore.getState().toggleInlineTask(relPath, 3);
    const p2 = useTaskStore.getState().toggleInlineTask(relPath, 4);

    await vi.runAllTicks();
    expect(tauri.toggleInlineTask).toHaveBeenCalledTimes(1);

    resolveFirst({ newContentHash: "H2", isDone: true });
    await Promise.all([p1, p2]);

    expect(observedHashes).toEqual(["H1", "H2"]);
    const updatedTasks = useTaskStore.getState().tasks;
    expect(updatedTasks[0].contentHash).toBe("H3");
    expect(updatedTasks[0].isDone).toBe(true);
    expect(updatedTasks[1].contentHash).toBe("H3");
    expect(updatedTasks[1].isDone).toBe(true);
    expect(useTaskStore.getState().activeToast).not.toBeNull();

    // 4-second Undo toast auto-dismisses
    vi.advanceTimersByTime(4000);
    expect(useTaskStore.getState().activeToast).toBeNull();
  });

  it("syncs open clean editorStore document after toggleInlineTask and updateTaskProperties", async () => {
    const relPath = "Daily/2026-12-07.md";
    const otherOpenPath = "Notes/Other.md";
    useEditorStore.getState().setActiveDocument(makeNoteDoc(relPath, "H1", "- [ ] Buy milk"));
    useEditorStore
      .getState()
      .setActiveDocument(makeNoteDoc(otherOpenPath, "HO1", "Keep me active"));

    const taskItem: TaskItem = {
      kind: "inline",
      pageId: "p1",
      relPath,
      pageTitle: "2026-12-07",
      lineIndex: 0,
      title: "Buy milk",
      status: "To Do",
      isDone: false,
      priority: null,
      dueDate: null,
      reminderAt: null,
      tags: [],
      contentHash: "H1",
    };
    const pageItem: TaskItem = {
      kind: "page",
      pageId: "p1",
      relPath,
      pageTitle: "2026-12-07",
      title: "2026-12-07",
      status: "To Do",
      isDone: false,
      priority: null,
      dueDate: null,
      reminderAt: null,
      tags: [],
      contentHash: "H2",
    };

    useTaskStore.setState({ tasks: [taskItem, pageItem] });

    vi.mocked(tauri.toggleInlineTask).mockResolvedValueOnce({
      newContentHash: "H2",
      isDone: true,
    });
    vi.mocked(tauri.readNote)
      .mockResolvedValueOnce(makeNoteDoc(relPath, "H2", "- [x] Buy milk"))
      .mockResolvedValueOnce({
        ...makeNoteDoc(relPath, "H3", "- [x] Buy milk"),
        frontmatter: { status: "Done" },
      });
    vi.mocked(tauri.updateNoteProperties).mockResolvedValueOnce({
      contentHash: "H3",
      updatedAt: "2026-12-07T01:00:00Z",
      id: "p1",
    });

    await useTaskStore.getState().toggleInlineTask(relPath, 0);
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H2");
    expect(useEditorStore.getState().documentsByPath[relPath]?.document.bodyMarkdown).toBe(
      "- [x] Buy milk"
    );
    expect(useEditorStore.getState().activeRelPath).toBe(otherOpenPath);

    await useTaskStore.getState().updateTaskProperties(relPath, { status: "Done" });
    expect(useEditorStore.getState().documentsByPath[relPath]?.baseHash).toBe("H3");
    expect(useEditorStore.getState().documentsByPath[relPath]?.document.frontmatter.status).toBe(
      "Done"
    );
    expect(useEditorStore.getState().activeRelPath).toBe(otherOpenPath);
  });
});
