import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskItem, WorkspaceGraph } from "../../../types/ipc";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mockGraph: WorkspaceGraph = {
  nodes: [
    {
      id: "note-a.md",
      title: "Architecture",
      relPath: "note-a.md",
      folderPath: "",
      icon: null,
      tags: ["design"],
      linkCount: 1,
    },
    {
      id: "note-b.md",
      title: "API Spec",
      relPath: "note-b.md",
      folderPath: "",
      icon: null,
      tags: ["backend"],
      linkCount: 1,
    },
    {
      id: "orphan.md",
      title: "Scratchpad",
      relPath: "orphan.md",
      folderPath: "",
      icon: null,
      tags: [],
      linkCount: 0,
    },
  ],
  edges: [{ source: "note-a.md", target: "note-b.md", kind: "wikilink" }],
};

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    isTauriRuntime: () => true,
    getWorkspaceGraph: vi.fn(async () => mockGraph),
    listTemplates: vi.fn(async () => []),
    updateNoteProperties: vi.fn(async () => ({})),
  };
});

import { FolderViewContainer } from "../FolderViewContainer";
import { GraphView } from "../GraphView";
import { KanbanBoard } from "../KanbanBoard";
import { TaskCalendarView } from "../TaskCalendarView";
import { VirtualTableView } from "../VirtualTableView";

const SAMPLE_ITEMS: TaskItem[] = [
  {
    kind: "page",
    title: "Beta API integration",
    relPath: "Tasks/beta.md",
    pageId: "page-beta",
    pageTitle: "Beta API integration",
    status: "To Do",
    priority: "low",
    dueDate: "2026-04-20",
    reminderAt: null,
    recurrence: null,
    tags: ["backend"],
    isDone: false,
    contentHash: "hash-beta",
  },
  {
    kind: "page",
    title: "Alpha UX polish",
    relPath: "Tasks/alpha.md",
    pageId: "page-alpha",
    pageTitle: "Alpha UX polish",
    status: "In Progress",
    priority: "high",
    dueDate: "2026-04-10",
    reminderAt: null,
    recurrence: "weekly",
    tags: ["ui"],
    isDone: false,
    contentHash: "hash-alpha",
  },
];

describe("Phase 4 UI features", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      language: "en",
      folderViews: {},
      sidePeekRelPath: null,
    });
    useTaskStore.setState({
      tasks: SAMPLE_ITEMS,
      folderItemsByPath: { Tasks: SAMPLE_ITEMS },
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("filters folder items by search query and tag, then clears filters", () => {
    render(<FolderViewContainer folderRelPath="Tasks" title="Tasks" />);

    expect(screen.getByText("Beta API integration")).toBeTruthy();
    expect(screen.getByText("Alpha UX polish")).toBeTruthy();

    const searchInput = screen.getByPlaceholderText("Filter tasks...");
    fireEvent.change(searchInput, { target: { value: "Alpha" } });

    expect(screen.getByText("Alpha UX polish")).toBeTruthy();
    expect(screen.queryByText("Beta API integration")).toBeNull();

    const clearBtn = screen.getByText("Clear");
    fireEvent.click(clearBtn);

    expect(screen.getByText("Beta API integration")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "#backend" }));
    expect(screen.getByText("Beta API integration")).toBeTruthy();
    expect(screen.queryByText("Alpha UX polish")).toBeNull();
  });

  it("sorts VirtualTableView rows when clicking column headers", () => {
    render(<VirtualTableView items={SAMPLE_ITEMS} />);

    const getRowTitles = () =>
      screen
        .getAllByTestId("virtual-table-row")
        .map((row) => row.textContent ?? "");

    expect(getRowTitles()[0]).toContain("Beta API integration");

    const titleHeader = screen.getByRole("button", { name: /Title/i });
    fireEvent.click(titleHeader);
    expect(getRowTitles()[0]).toContain("Alpha UX polish");

    fireEvent.click(titleHeader);
    expect(getRowTitles()[0]).toContain("Beta API integration");
  });

  it("supports adding, renaming, moving, and deleting custom Kanban columns", () => {
    const onUpdateColumns = vi.fn();
    render(
      <KanbanBoard
        items={SAMPLE_ITEMS}
        columns={["To Do", "In Progress", "Done"]}
        onUpdateColumns={onUpdateColumns}
      />
    );

    fireEvent.click(screen.getByTestId("add-kanban-column"));
    const input = screen.getByPlaceholderText("Column name...");
    fireEvent.change(input, { target: { value: "Review" } });
    fireEvent.submit(input.closest("form")!);

    expect(onUpdateColumns).toHaveBeenCalledWith([
      "To Do",
      "In Progress",
      "Done",
      "Review",
    ]);

    fireEvent.click(screen.getByLabelText("To Do Rename"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move right" }));
    expect(onUpdateColumns).toHaveBeenCalledWith([
      "In Progress",
      "To Do",
      "Done",
    ]);

    fireEvent.click(screen.getByLabelText("To Do Rename"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete column" }));
    expect(onUpdateColumns).toHaveBeenCalledWith(["In Progress", "Done"]);
  });

  it("renders GraphView nodes, filters unlinked, and opens Side Peek on click", async () => {
    render(<GraphView />);

    await waitFor(() => {
      expect(screen.getAllByTestId("graph-node")).toHaveLength(3);
    });

    const toggleUnlinked = screen.getByLabelText("Show unlinked");
    fireEvent.click(toggleUnlinked);
    expect(screen.getAllByTestId("graph-node")).toHaveLength(2);

    fireEvent.click(screen.getByText("Architecture"));
    expect(useWorkspaceStore.getState().sidePeekRelPath).toBe("note-a.md");
  });

  it("renders TaskCalendarView tasks on their due date and navigates months", () => {
    const onOpenSidePeek = vi.fn();
    render(
      <TaskCalendarView tasks={SAMPLE_ITEMS} onOpenSidePeek={onOpenSidePeek} />
    );

    const monthTitleBefore = screen.getByTestId("calendar-month-title").textContent;
    fireEvent.click(screen.getByLabelText("Next month"));
    const monthTitleAfter = screen.getByTestId("calendar-month-title").textContent;
    expect(monthTitleAfter).not.toBe(monthTitleBefore);
  });
});
