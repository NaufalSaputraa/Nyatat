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
});
