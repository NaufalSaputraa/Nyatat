import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GitStatusInfo, TaskItem, WorkspaceGraph } from "../../../types/ipc";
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
  ],
  edges: [{ source: "note-a.md", target: "note-b.md", kind: "wikilink" }],
};

const mockGitStatus: GitStatusInfo = {
  isRepo: true,
  gitAvailable: true,
  branch: "main",
  remote: "origin",
  changedFiles: 2,
  ahead: 0,
  behind: 0,
  summaryLines: [" M Product Roadmap.md", "?? Notes.md"],
};

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    isTauriRuntime: () => true,
    getWorkspaceGraph: vi.fn(async () => mockGraph),
    gitStatus: vi.fn(async () => mockGitStatus),
    gitInitRepo: vi.fn(async () => ({ ...mockGitStatus, changedFiles: 0, summaryLines: [] })),
    gitSync: vi.fn(async () => ({
      committed: true,
      pulled: true,
      pushed: true,
      message: "Committed, pulled, and pushed to remote.",
    })),
    saveWorkspaceConfig: vi.fn(async () => undefined),
  };
});

import { LocalGraphPanel } from "../../editor/LocalGraphPanel";
import { GitSyncModal } from "../../modals/GitSyncModal";
import { KanbanBoard } from "../KanbanBoard";
import { VirtualAllTasksView } from "../VirtualAllTasksView";
import { gitSync } from "../../../lib/tauri";

const RECURRING_TASK: TaskItem = {
  kind: "page",
  title: "Weekly Standup",
  relPath: "Tasks/weekly.md",
  pageId: "p-weekly",
  pageTitle: "Weekly Standup",
  status: "To Do",
  priority: "medium",
  dueDate: "2026-12-15",
  reminderAt: null,
  recurrence: "weekly",
  tags: ["team"],
  isDone: false,
  contentHash: "hash-weekly",
};

describe("Phase 4.1 & Phase 5 features", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      language: "en",
      savedViews: [],
      pendingTaskFilter: null,
      sidePeekRelPath: null,
      folderViews: {},
      tabs: [],
      activeTabId: null,
    });
    useTaskStore.setState({
      tasks: [RECURRING_TASK],
      folderItemsByPath: {},
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders LocalGraphPanel 1-hop neighbors and opens Side Peek on click", async () => {
    render(<LocalGraphPanel relPath="note-a.md" refreshToken="h1" />);

    fireEvent.click(screen.getByRole("button", { name: /Local Graph/i }));
    await waitFor(() => {
      expect(screen.getAllByTestId("local-graph-neighbor")).toHaveLength(1);
    });

    fireEvent.click(screen.getByText("API Spec"));
    expect(useWorkspaceStore.getState().sidePeekRelPath).toBe("note-b.md");
  });

  it("renders GitSyncModal status and triggers gitSync", async () => {
    render(<GitSyncModal isOpen onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("main")).toBeTruthy();
      expect(screen.getByText("origin")).toBeTruthy();
    });

    const input = screen.getByPlaceholderText("Optional commit message...");
    fireEvent.change(input, { target: { value: "Backup notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Sync Now" }));

    await waitFor(() => {
      expect(gitSync).toHaveBeenCalledWith("Backup notes");
      expect(
        screen.getByText("Committed, pulled, and pushed to remote.")
      ).toBeTruthy();
    });
  });

  it("saves a filtered All Tasks view into workspaceStore.savedViews", async () => {
    render(<VirtualAllTasksView showToast={false} />);

    fireEvent.click(screen.getByRole("button", { name: "#team" }));
    fireEvent.click(screen.getByTestId("save-filter-view-button"));

    const nameInput = screen.getByPlaceholderText("Saved view name...");
    fireEvent.change(nameInput, { target: { value: "Team Syncs" } });
    fireEvent.submit(nameInput.closest("form")!);

    await waitFor(() => {
      expect(useWorkspaceStore.getState().savedViews).toHaveLength(1);
      expect(useWorkspaceStore.getState().savedViews[0].name).toBe("Team Syncs");
      expect(useWorkspaceStore.getState().savedViews[0].tag).toBe("team");
    });
  });

  it("auto-collapses empty No Status column and renders recurrence indicator on KanbanCard", () => {
    render(
      <KanbanBoard
        items={[RECURRING_TASK]}
        columns={["To Do", "In Progress", "Done"]}
      />
    );

    expect(screen.getByLabelText("weekly")).toBeTruthy();
    const noStatusToggle = screen.getByRole("button", { name: /No Status/i });
    expect(noStatusToggle.getAttribute("aria-expanded")).toBe("false");
  });
});
