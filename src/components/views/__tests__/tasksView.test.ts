import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as tauri from "../../../lib/tauri";
import { isTaskStatusDone } from "../../../lib/taskUtils";
import { useEditorStore } from "../../../stores/editorStore";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { NoteDocument, TaskItem } from "../../../types/ipc";
import { DailyNoteView } from "../DailyNoteView";
import { FolderViewContainer } from "../FolderViewContainer";
import { KanbanBoard } from "../KanbanBoard";
import { VirtualAllTasksView } from "../VirtualAllTasksView";

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    listAllTasks: vi.fn(),
    listFolderItems: vi.fn(),
    toggleInlineTask: vi.fn(),
    updateNoteProperties: vi.fn(),
    saveWorkspaceConfig: vi.fn(),
    openDailyNote: vi.fn(),
    saveNote: vi.fn(),
    migrateIncompleteTasks: vi.fn(),
    listTemplates: vi.fn(),
    createNote: vi.fn(),
    convertToTask: vi.fn(),
    readNote: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
  };
});

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    kind: "page",
    pageId: "page-1",
    relPath: "Tasks/First.md",
    pageTitle: "First",
    title: "First Task",
    status: "To Do",
    isDone: false,
    priority: "medium",
    dueDate: "2026-12-07",
    reminderAt: null,
    tags: ["work"],
    contentHash: "H1",
    ...overrides,
  };
}

function makeDailyDoc(date = "2026-12-07"): NoteDocument {
  return {
    id: `daily-${date}`,
    relPath: `Daily/${date}.md`,
    title: date,
    icon: "📅",
    hasFrontmatter: false,
    frontmatter: {},
    bodyMarkdown: "- [ ] Today task",
    rawContent: "- [ ] Today task",
    contentHash: "DH1",
    updatedAt: "2026-12-07T08:00:00Z",
  };
}

describe("Task 8 Views: FolderView, KanbanBoard, VirtualAllTasksView, DailyNoteView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    vi.mocked(tauri.saveNote).mockResolvedValue({
      contentHash: "SAVED-H",
      updatedAt: "2026-12-07T08:05:00Z",
      id: "note-1",
    });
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
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("test_single_key_shortcuts_disabled_when_typing_in_input", async () => {
    const task1 = makeTask({
      pageId: "p1",
      relPath: "Tasks/One.md",
      title: "Alpha Task",
      status: "To Do",
      contentHash: "H1",
    });
    const task2 = makeTask({
      pageId: "p2",
      relPath: "Tasks/Two.md",
      title: "Beta Task",
      status: "To Do",
      contentHash: "H2",
    });

    useTaskStore.setState({ tasks: [task1, task2] });
    vi.mocked(tauri.updateNoteProperties).mockResolvedValue({
      contentHash: "H-NEXT",
      updatedAt: "2026-12-07T09:00:00Z",
      id: "p1",
    });

    render(
      React.createElement(
        "div",
        null,
        React.createElement("input", {
          "aria-label": "Search notes",
          type: "text",
        }),
        React.createElement("div", {
          "aria-label": "Rich editor",
          contentEditable: "true",
          tabIndex: 0,
        }),
        React.createElement(VirtualAllTasksView)
      )
    );

    const input = screen.getByLabelText("Search notes");
    act(() => {
      input.focus();
    });

    fireEvent.keyDown(input, { key: "j" });
    fireEvent.keyDown(input, { key: "k" });
    fireEvent.keyDown(input, { key: "s" });
    fireEvent.keyDown(input, { key: "p" });
    fireEvent.keyDown(input, { key: "x" });
    fireEvent.keyDown(input, { key: "c" });

    expect(tauri.updateNoteProperties).not.toHaveBeenCalled();
    expect(screen.queryByTestId("bulk-edit-bar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("new-task-input")).not.toBeInTheDocument();

    const editable = screen.getByLabelText("Rich editor");
    act(() => {
      editable.focus();
    });

    fireEvent.keyDown(editable, { key: "j" });
    fireEvent.keyDown(editable, { key: "k" });
    fireEvent.keyDown(editable, { key: "s" });
    fireEvent.keyDown(editable, { key: "c" });

    expect(tauri.updateNoteProperties).not.toHaveBeenCalled();
    expect(screen.queryByTestId("new-task-input")).not.toBeInTheDocument();

    act(() => {
      editable.blur();
      (document.body as HTMLElement).focus();
    });

    fireEvent.keyDown(document.body, { key: "s" });
    await waitFor(() => {
      expect(tauri.updateNoteProperties).toHaveBeenCalledTimes(1);
    });
  });

  it("test_kanban_groups_unassigned_notes_into_no_status", async () => {
    const unassigned = makeTask({
      pageId: "p-none",
      relPath: "Tasks/Unassigned.md",
      pageTitle: "Unassigned",
      title: "Unassigned Note",
      status: "",
      contentHash: "HU1",
    });
    const todoTask = makeTask({
      pageId: "p-todo",
      relPath: "Tasks/Todo.md",
      pageTitle: "Todo",
      title: "Todo Note",
      status: "To Do",
      contentHash: "HT1",
    });

    useTaskStore.setState({
      folderItemsByPath: { Tasks: [unassigned, todoTask] },
    });
    vi.mocked(tauri.updateNoteProperties).mockResolvedValue({
      contentHash: "HU2",
      updatedAt: "2026-12-07T09:00:00Z",
      id: "p-none",
    });

    const { container } = render(
      React.createElement(KanbanBoard, {
        items: [unassigned, todoTask],
        columns: ["To Do", "In Progress", "Done"],
      })
    );

    const noStatusCol = screen.getByTestId("kanban-column-no-status");
    expect(noStatusCol).toBeInTheDocument();
    expect(noStatusCol).toHaveTextContent("No Status");
    expect(noStatusCol).toHaveTextContent("Unassigned Note");

    const inProgressCol = screen.getByTestId("kanban-column-In Progress");
    const todoCol = screen.getByTestId("kanban-column-To Do");
    const doneCol = screen.getByTestId("kanban-column-Done");

    vi.spyOn(todoCol, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 200,
      bottom: 500,
      width: 200,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(inProgressCol, "getBoundingClientRect").mockReturnValue({
      left: 220,
      top: 0,
      right: 420,
      bottom: 500,
      width: 200,
      height: 500,
      x: 220,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(doneCol, "getBoundingClientRect").mockReturnValue({
      left: 440,
      top: 0,
      right: 640,
      bottom: 500,
      width: 200,
      height: 500,
      x: 440,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(noStatusCol, "getBoundingClientRect").mockReturnValue({
      left: 660,
      top: 0,
      right: 860,
      bottom: 500,
      width: 200,
      height: 500,
      x: 660,
      y: 0,
      toJSON: () => ({}),
    });

    const cardEl = noStatusCol.querySelector(
      '[data-testid="kanban-card"]'
    ) as HTMLElement;
    expect(cardEl).not.toBeNull();
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue({
      left: 670,
      top: 40,
      right: 850,
      bottom: 120,
      width: 180,
      height: 80,
      x: 670,
      y: 40,
      toJSON: () => ({}),
    });

    const makePointerEvt = (
      type: string,
      clientX: number,
      clientY: number
    ) => {
      const evt = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
        clientY,
      });
      Object.defineProperty(evt, "isPrimary", { value: true });
      Object.defineProperty(evt, "pointerId", { value: 1 });
      return evt;
    };

    await act(async () => {
      cardEl.dispatchEvent(makePointerEvt("pointerdown", 700, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointermove", 720, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointermove", 300, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointerup", 300, 60));
    });

    await waitFor(() => {
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Tasks/Unassigned.md",
        { status: "In Progress" },
        "HU1"
      );
    });

    // Verify "No Status" column is collapsible
    const toggleBtn = screen.getByRole("button", {
      name: /no status/i,
    });
    await new Promise((r) => setTimeout(r, 60));
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(container).toBeTruthy();
  });

  it("test_bulk_select_and_undo_restores_previous_state", async () => {
    const task1 = makeTask({
      pageId: "p1",
      relPath: "Tasks/One.md",
      pageTitle: "One",
      title: "First Task",
      status: "To Do",
      isDone: false,
      dueDate: null,
      contentHash: "H1",
    });
    const task2 = makeTask({
      pageId: "p2",
      relPath: "Tasks/Two.md",
      pageTitle: "Two",
      title: "Second Task",
      status: "In Progress",
      isDone: false,
      dueDate: null,
      contentHash: "H2",
    });

    useTaskStore.setState({ tasks: [task1, task2] });

    let hashSeq = 10;
    vi.mocked(tauri.updateNoteProperties).mockImplementation(async (relPath) => ({
      contentHash: `H${hashSeq++}`,
      updatedAt: "2026-12-07T09:05:00Z",
      id: relPath,
    }));

    render(React.createElement(VirtualAllTasksView));

    expect(screen.getByText("First Task")).toBeInTheDocument();
    expect(screen.getByText("Second Task")).toBeInTheDocument();

    // Select task 1 with X, move down with J, select task 2 with X
    fireEvent.keyDown(window, { key: "x" });
    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "x" });

    const bulkBar = await screen.findByTestId("bulk-edit-bar");
    expect(bulkBar).toHaveTextContent("2");

    const markDoneBtn = screen.getByRole("button", { name: /mark done/i });
    fireEvent.click(markDoneBtn);

    await waitFor(() => {
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Tasks/One.md",
        { status: "Done" },
        "H1"
      );
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Tasks/Two.md",
        { status: "Done" },
        "H2"
      );
    });

    const undoBtn = await screen.findByRole("button", { name: /undo/i });
    fireEvent.click(undoBtn);

    await waitFor(() => {
      const updated = useTaskStore.getState().tasks;
      const t1 = updated.find((t) => t.relPath === "Tasks/One.md");
      const t2 = updated.find((t) => t.relPath === "Tasks/Two.md");
      expect(t1?.status).toBe("To Do");
      expect(t1?.isDone).toBe(false);
      expect(t2?.status).toBe("In Progress");
      expect(t2?.isDone).toBe(false);
    });
  });

  it("FolderViewContainer switches List | Table | Kanban and persists via saveWorkspaceConfig", async () => {
    const item = makeTask({
      relPath: "Tasks/Alpha.md",
      title: "Alpha Item",
      status: "To Do",
    });
    vi.mocked(tauri.listFolderItems).mockResolvedValue([item]);
    vi.mocked(tauri.saveWorkspaceConfig).mockResolvedValue(undefined);

    render(
      React.createElement(FolderViewContainer, {
        folderRelPath: "Tasks",
        title: "Tasks",
      })
    );

    await waitFor(() => {
      expect(screen.getByText("Alpha Item")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /table/i }));
    await waitFor(() => {
      expect(tauri.saveWorkspaceConfig).toHaveBeenCalled();
      expect(useWorkspaceStore.getState().folderViews.Tasks?.view).toBe("table");
    });

    fireEvent.click(screen.getByRole("button", { name: /kanban/i }));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().folderViews.Tasks?.view).toBe("kanban");
      expect(screen.getByTestId("kanban-column-To Do")).toBeInTheDocument();
    });
  });

  it("DailyNoteView migrates yesterday tasks and opens Templates/ picker on + New", async () => {
    const doc = makeDailyDoc("2026-12-07");
    vi.mocked(tauri.openDailyNote).mockResolvedValue(doc);
    vi.mocked(tauri.migrateIncompleteTasks).mockResolvedValue({ movedCount: 2 });
    vi.mocked(tauri.listTemplates).mockResolvedValue([
      { name: "Meeting Notes", relPath: "Templates/Meeting Notes.md" },
    ]);
    vi.mocked(tauri.createNote).mockResolvedValue({
      ...doc,
      relPath: "Meeting Notes.md",
      title: "Standup",
    });

    render(React.createElement(DailyNoteView, { date: "2026-12-07" }));

    const migrateBtn = await screen.findByRole("button", {
      name: /move incomplete tasks from yesterday/i,
    });
    fireEvent.click(migrateBtn);

    await waitFor(() => {
      expect(tauri.migrateIncompleteTasks).toHaveBeenCalledWith(
        "2026-12-06",
        "2026-12-07"
      );
    });

    const newBtn = screen.getByRole("button", { name: /\+ new/i });
    fireEvent.click(newBtn);

    await waitFor(() => {
      expect(tauri.listTemplates).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Meeting Notes")).toBeInTheDocument();
    });
  });

  it("clears Kanban optimisticStatus after drop so Undo moves the card back to No Status", async () => {
    const unassigned = makeTask({
      pageId: "p-none",
      relPath: "Tasks/Unassigned.md",
      pageTitle: "Unassigned",
      title: "Unassigned Note",
      status: "",
      contentHash: "HU1",
    });

    useWorkspaceStore.setState({
      folderViews: {
        Tasks: { view: "kanban", kanbanColumns: ["To Do", "In Progress", "Done"] },
      },
    });
    vi.mocked(tauri.listFolderItems).mockResolvedValue([unassigned]);
    let hashCounter = 2;
    vi.mocked(tauri.updateNoteProperties).mockImplementation(async (relPath) => ({
      contentHash: `HU${hashCounter++}`,
      updatedAt: "2026-12-07T09:10:00Z",
      id: relPath,
    }));

    render(
      React.createElement(FolderViewContainer, {
        folderRelPath: "Tasks",
        title: "Tasks",
      })
    );

    const noStatusCol = await screen.findByTestId("kanban-column-no-status");
    const inProgressCol = screen.getByTestId("kanban-column-In Progress");
    expect(noStatusCol).toHaveTextContent("Unassigned Note");

    vi.spyOn(inProgressCol, "getBoundingClientRect").mockReturnValue({
      left: 220,
      top: 0,
      right: 420,
      bottom: 500,
      width: 200,
      height: 500,
      x: 220,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(noStatusCol, "getBoundingClientRect").mockReturnValue({
      left: 660,
      top: 0,
      right: 860,
      bottom: 500,
      width: 200,
      height: 500,
      x: 660,
      y: 0,
      toJSON: () => ({}),
    });

    const cardEl = noStatusCol.querySelector(
      '[data-testid="kanban-card"]'
    ) as HTMLElement;
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue({
      left: 670,
      top: 40,
      right: 850,
      bottom: 120,
      width: 180,
      height: 80,
      x: 670,
      y: 40,
      toJSON: () => ({}),
    });

    const makePointerEvt = (type: string, clientX: number, clientY: number) => {
      const evt = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
        clientY,
      });
      Object.defineProperty(evt, "isPrimary", { value: true });
      Object.defineProperty(evt, "pointerId", { value: 1 });
      return evt;
    };

    await act(async () => {
      cardEl.dispatchEvent(makePointerEvt("pointerdown", 700, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointermove", 720, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointermove", 300, 60));
    });
    await act(async () => {
      document.dispatchEvent(makePointerEvt("pointerup", 300, 60));
    });

    await waitFor(() => {
      expect(inProgressCol).toHaveTextContent("Unassigned Note");
      expect(noStatusCol).not.toHaveTextContent("Unassigned Note");
    });

    await act(async () => {
      await useTaskStore.getState().undoLastAction();
    });

    await waitFor(() => {
      expect(noStatusCol).toHaveTextContent("Unassigned Note");
      expect(inProgressCol).not.toHaveTextContent("Unassigned Note");
    });
  });

  it("J/K shortcuts scroll the virtualized All Tasks list to keep off-screen focused rows in view", () => {
    const manyTasks = Array.from({ length: 30 }, (_, idx) =>
      makeTask({
        pageId: `p-${idx}`,
        relPath: `Tasks/Task-${idx}.md`,
        pageTitle: `Task ${idx}`,
        title: `Virtual Task ${idx}`,
        status: "To Do",
        dueDate: null,
        contentHash: `H-${idx}`,
      })
    );

    useTaskStore.setState({ tasks: manyTasks });
    render(React.createElement(VirtualAllTasksView));

    const scrollContainer = screen.getByTestId("all-tasks-scroll");
    const scrollToSpy = vi.fn();
    Object.defineProperty(scrollContainer, "clientHeight", {
      value: 600,
      configurable: true,
    });
    Object.defineProperty(scrollContainer, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(scrollContainer, "scrollTo", {
      value: scrollToSpy,
      configurable: true,
    });

    for (let i = 0; i < 15; i += 1) {
      fireEvent.keyDown(window, { key: "j" });
    }

    expect(scrollToSpy).toHaveBeenCalled();
    const lastDownCall = scrollToSpy.mock.calls.at(-1)?.[0] as
      | { top?: number }
      | undefined;
    expect(typeof lastDownCall?.top).toBe("number");
    expect(lastDownCall?.top ?? 0).toBeGreaterThan(0);

    scrollToSpy.mockClear();
    fireEvent.keyDown(window, { key: "k" });
    expect(scrollToSpy).toHaveBeenCalled();
  });

  it("DailyNoteView flushes pending debounced editor save before calling migrateIncompleteTasks", async () => {
    const doc = makeDailyDoc("2026-12-07");
    const callOrder: string[] = [];

    vi.mocked(tauri.openDailyNote).mockResolvedValue(doc);
    vi.mocked(tauri.saveNote).mockImplementation(async () => {
      callOrder.push("saveNote");
      return {
        contentHash: "DH2",
        updatedAt: "2026-12-07T08:05:00Z",
        id: doc.id,
      };
    });
    vi.mocked(tauri.migrateIncompleteTasks).mockImplementation(async () => {
      callOrder.push("migrateIncompleteTasks");
      return { movedCount: 1 };
    });

    render(React.createElement(DailyNoteView, { date: "2026-12-07" }));

    const migrateBtn = await screen.findByRole("button", {
      name: /move incomplete tasks from yesterday/i,
    });

    act(() => {
      useEditorStore.getState().scheduleSaveNote("Daily/2026-12-07.md", {
        bodyMarkdown: "- [ ] Pending unsaved line",
      });
    });

    fireEvent.click(migrateBtn);

    await waitFor(() => {
      expect(tauri.migrateIncompleteTasks).toHaveBeenCalledWith(
        "2026-12-06",
        "2026-12-07"
      );
    });

    expect(callOrder).toEqual(["saveNote", "migrateIncompleteTasks"]);
  });

  it("treats Done, Completed, and Selesai uniformly via isTaskStatusDone across store and views", async () => {
    expect(isTaskStatusDone("Done")).toBe(true);
    expect(isTaskStatusDone("completed")).toBe(true);
    expect(isTaskStatusDone(" Selesai ")).toBe(true);
    expect(isTaskStatusDone("In Progress")).toBe(false);

    const completedTask = makeTask({
      pageId: "p-comp",
      relPath: "Tasks/Comp.md",
      title: "Completed Status Task",
      status: "completed",
      isDone: false,
      dueDate: null,
      contentHash: "HC1",
    });
    const selesaiTask = makeTask({
      pageId: "p-sel",
      relPath: "Tasks/Selesai.md",
      title: "Selesai Status Task",
      status: "Selesai",
      isDone: false,
      dueDate: null,
      contentHash: "HS1",
    });
    const todoTask = makeTask({
      pageId: "p-todo",
      relPath: "Tasks/Todo.md",
      title: "Active Todo Task",
      status: "To Do",
      isDone: false,
      dueDate: null,
      contentHash: "HT1",
    });

    useTaskStore.setState({ tasks: [completedTask, selesaiTask, todoTask] });

    render(React.createElement(VirtualAllTasksView));

    const completedHeader = screen.getByTestId("task-group-completed");
    expect(completedHeader).toHaveTextContent("2");
    expect(screen.getByText("Active Todo Task")).toBeInTheDocument();

    vi.mocked(tauri.updateNoteProperties).mockResolvedValueOnce({
      contentHash: "HT2",
      updatedAt: "2026-12-07T10:00:00Z",
      id: "p-todo",
    });
    await act(async () => {
      await useTaskStore
        .getState()
        .updateTaskProperties("Tasks/Todo.md", { status: "Selesai" });
    });

    const updatedTodo = useTaskStore
      .getState()
      .tasks.find((t) => t.relPath === "Tasks/Todo.md");
    expect(updatedTodo?.isDone).toBe(true);
  });

  it("VirtualAllTasksView exposes Convert to Task on inline tasks and syncs stores", async () => {
    const inlineTask = makeTask({
      kind: "inline",
      pageId: "daily-1",
      relPath: "Daily/2026-12-07.md",
      pageTitle: "2026-12-07",
      lineIndex: 4,
      title: "Pay domain",
      status: "To Do",
      isDone: false,
      priority: "high",
      dueDate: "2026-12-10",
      contentHash: "DH1",
    });
    const pageTask = makeTask({
      kind: "page",
      pageId: "page-2",
      relPath: "Tasks/Existing.md",
      pageTitle: "Existing",
      title: "Existing Page Task",
      status: "To Do",
      isDone: false,
      contentHash: "PH1",
    });

    useEditorStore.getState().setActiveDocument(
      makeDailyDoc("2026-12-07")
    );
    useTaskStore.setState({ tasks: [inlineTask, pageTask] });

    const createdTaskNote: NoteDocument = {
      id: "task-pay",
      relPath: "Tasks/Pay domain.md",
      title: "Pay domain",
      icon: null,
      hasFrontmatter: true,
      frontmatter: {
        status: "To Do",
        priority: "high",
        due_date: "2026-12-10",
      },
      bodyMarkdown: "",
      rawContent: "---\nstatus: To Do\n---\n",
      contentHash: "TH1",
      updatedAt: "2026-12-07T09:00:00Z",
    };

    vi.mocked(tauri.convertToTask).mockResolvedValueOnce({
      taskNote: createdTaskNote,
      updatedSourceHash: "DH2",
    });
    vi.mocked(tauri.readNote).mockResolvedValueOnce({
      ...makeDailyDoc("2026-12-07"),
      bodyMarkdown: "- [ ] [[Pay domain]]",
      contentHash: "DH2",
    });
    vi.mocked(tauri.getWorkspaceTree).mockResolvedValueOnce([
      {
        name: "Tasks",
        relPath: "Tasks",
        isDir: true,
        children: [
          { name: "Pay domain.md", relPath: "Tasks/Pay domain.md", isDir: false },
        ],
      },
    ]);

    render(React.createElement(VirtualAllTasksView));

    const convertButtons = screen.getAllByRole("button", {
      name: /convert to task/i,
    });
    // Only the inline task row should render a Convert to Task button
    expect(convertButtons).toHaveLength(1);
    fireEvent.click(convertButtons[0]);

    await waitFor(() => {
      expect(tauri.convertToTask).toHaveBeenCalledWith(
        "Daily/2026-12-07.md",
        4,
        "DH1"
      );
      expect(tauri.getWorkspaceTree).toHaveBeenCalled();
      expect(
        useEditorStore.getState().documentsByPath["Daily/2026-12-07.md"]
          ?.baseHash
      ).toBe("DH2");
      const tasks = useTaskStore.getState().tasks;
      expect(tasks.some((t) => t.kind === "inline")).toBe(false);
      expect(
        tasks.some(
          (t) => t.kind === "page" && t.relPath === "Tasks/Pay domain.md"
        )
      ).toBe(true);
    });
  });

  it("VirtualAllTasksView flushes dirty editorStore saves before convertToTask and displays errors in an alert", async () => {
    const inlineTask = makeTask({
      kind: "inline",
      pageId: "daily-1",
      relPath: "Daily/2026-12-07.md",
      pageTitle: "2026-12-07",
      lineIndex: 0,
      title: "Dirty inline task",
      status: "To Do",
      isDone: false,
      contentHash: "DH1",
    });

    useEditorStore.getState().setActiveDocument(makeDailyDoc("2026-12-07"));
    useEditorStore.getState().scheduleSaveNote("Daily/2026-12-07.md", {
      bodyMarkdown: "- [ ] Dirty inline task",
    });
    useTaskStore.setState({ tasks: [inlineTask] });

    const callOrder: string[] = [];
    vi.mocked(tauri.saveNote).mockImplementationOnce(async () => {
      callOrder.push("saveNote");
      return {
        contentHash: "DH_FLUSHED",
        updatedAt: "2026-12-07T08:10:00Z",
        id: "daily-1",
      };
    });

    const createdTaskNote: NoteDocument = {
      id: "task-dirty",
      relPath: "Tasks/Dirty inline task.md",
      title: "Dirty inline task",
      icon: null,
      hasFrontmatter: true,
      frontmatter: { status: "To Do" },
      bodyMarkdown: "",
      rawContent: "---\nstatus: To Do\n---\n",
      contentHash: "TH1",
      updatedAt: "2026-12-07T09:00:00Z",
    };

    vi.mocked(tauri.convertToTask)
      .mockImplementationOnce(async (_rel, _line, expectedHash) => {
        callOrder.push(`convertToTask:${expectedHash}`);
        return {
          taskNote: createdTaskNote,
          updatedSourceHash: "DH_CONVERTED",
        };
      });
    vi.mocked(tauri.readNote).mockResolvedValueOnce({
      ...makeDailyDoc("2026-12-07"),
      bodyMarkdown: "- [ ] [[Dirty inline task]]",
      contentHash: "DH_CONVERTED",
    });

    const { unmount } = render(React.createElement(VirtualAllTasksView));

    fireEvent.click(
      screen.getByRole("button", { name: /convert to task/i })
    );

    await waitFor(() => {
      expect(callOrder).toEqual(["saveNote", "convertToTask:DH_FLUSHED"]);
      expect(
        useEditorStore.getState().documentsByPath["Daily/2026-12-07.md"]?.baseHash
      ).toBe("DH_CONVERTED");
      expect(
        useEditorStore.getState().documentsByPath["Daily/2026-12-07.md"]?.isDirty
      ).toBe(false);
    });

    unmount();

    // Verify conversion failures render an accessible role="alert" banner with dismiss
    const failTask = makeTask({
      kind: "inline",
      pageId: "daily-2",
      relPath: "Daily/2026-12-08.md",
      pageTitle: "2026-12-08",
      lineIndex: 0,
      title: "Broken inline task",
      status: "To Do",
      isDone: false,
      contentHash: "DH_ERR",
    });
    useTaskStore.setState({ tasks: [failTask], error: null });
    vi.mocked(tauri.convertToTask).mockRejectedValueOnce({
      code: "CONFLICT_DETECTED",
      message: "Source note changed on disk",
    });

    render(React.createElement(VirtualAllTasksView));

    fireEvent.click(
      screen.getByRole("button", { name: /convert to task/i })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/CONFLICT_DETECTED/);
    expect(alert).toHaveTextContent(/Source note changed on disk/);

    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(useTaskStore.getState().error).toBeNull();
    });
  });

  it("Scenario #20: virtualizes 2,100 tasks across Today/Upcoming/No Date so only the visible window mounts in DOM", () => {
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;
    const future = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    const upcomingStr = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(
      2,
      "0"
    )}-${String(future.getDate()).padStart(2, "0")}`;

    const totalTasks = 2100;
    const bulkTasks: TaskItem[] = Array.from({ length: totalTasks }, (_, idx) => {
      const bucket = idx % 3;
      const dueDate =
        bucket === 0 ? todayStr : bucket === 1 ? upcomingStr : null;
      return makeTask({
        pageId: `scale-p-${idx}`,
        relPath: `Tasks/Scale-${idx}.md`,
        pageTitle: `Scale ${idx}`,
        title: `Scale Task #${idx}`,
        status: "To Do",
        isDone: false,
        dueDate,
        contentHash: `SH-${idx}`,
      });
    });

    useTaskStore.setState({ tasks: bulkTasks });
    render(React.createElement(VirtualAllTasksView));

    const scrollContainer = screen.getByTestId("all-tasks-scroll");
    Object.defineProperty(scrollContainer, "clientHeight", {
      value: 600,
      configurable: true,
    });
    Object.defineProperty(scrollContainer, "clientWidth", {
      value: 800,
      configurable: true,
    });
    fireEvent(window, new Event("resize"));

    // Verify all 2,100 tasks are tracked in store & header count, while DOM stays strictly virtualized.
    expect(screen.getByTestId("virtual-all-tasks-view")).toHaveTextContent("2100");
    const todayHeader = screen.getByTestId("task-group-today");
    expect(todayHeader).toHaveTextContent("700");

    const mountedRows = screen.getAllByTestId("all-tasks-row");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(60);

    // Distant groups (Upcoming at row ~701) are not mounted at scrollTop=0.
    expect(screen.queryByTestId("task-group-upcoming")).not.toBeInTheDocument();

    // Virtualizer spacer should span all 2,100+ rows (~113k px).
    const innerCanvas = scrollContainer.firstElementChild as HTMLElement | null;
    expect(innerCanvas).not.toBeNull();
    const totalHeightPx = Number.parseInt(innerCanvas?.style.height ?? "0", 10);
    expect(totalHeightPx).toBeGreaterThan(100_000);
  });
});
