export const en = {
  appName: "Nyatat",
  tagline: "Local-first Markdown notes, tasks, and daily workspace",
  sidebar: {
    switchWorkspace: "Switch workspace",
    openWorkspace: "Open workspace folder",
    today: "Today",
    allTasks: "All Tasks",
    pinned: "Pinned",
    files: "Files",
    newNote: "New note",
    newNotePlaceholder: "Untitled",
    indexing: "Indexing",
    emptyFiles: "No notes in this workspace yet.",
    expandFolder: "Expand folder",
    collapseFolder: "Collapse folder",
    pinNote: "Pin note",
    unpinNote: "Unpin note",
  },
  calendar: {
    todayButton: "Today",
    prevMonth: "Previous month",
    nextMonth: "Next month",
    collapseToWeek: "Collapse to 1-week strip",
    expandToMonth: "Expand to full month",
    weekdays: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
    months: [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ],
  },
  topBar: {
    toggleSidebar: "Toggle sidebar",
    back: "Back (Alt+Left)",
    forward: "Forward (Alt+Right)",
    closeTab: "Close tab",
    unsavedChanges: "Unsaved changes",
    quickCapture: "Smart Input",
    languageLabel: "Switch language",
    themeLight: "Theme: Light",
    themeDark: "Theme: Dark",
    themeSystem: "Theme: System",
    noTabs: "Workspace",
  },
  workspace: {
    welcomeTitle: "Open your Markdown folder",
    welcomeDescription:
      "Nyatat stores every note as plain .md files on your disk with zero lock-in.",
    chooseFolder: "Choose Folder",
    manualPathPlaceholder: "Or enter folder path (e.g. D:\\Notes)",
    openPathButton: "Open",
    emptyTabTitle: "Select a note or press Today to begin",
    emptyTabHint: "Your notes, tasks, and daily journal live in the sidebar.",
    folderViewLabel: "Folder View",
    allTasksLabel: "All Tasks",
    dailyNoteLabel: "Daily Note",
  },
  sidePeek: {
    title: "Side Peek",
    openFull: "Open as tab",
    close: "Close side peek",
    loading: "Loading note...",
  },
  status: {
    saving: "Saving...",
    saved: "Saved",
    dirty: "Unsaved",
    conflict: "File modified on disk",
    undo: "Undo",
    dismiss: "Dismiss",
    taskCompleted: "Task completed",
    taskReopened: "Task reopened",
    reminderDue: "Reminder due",
  },
  errorBoundary: {
    title: "Something went wrong in this panel",
    retry: "Reload panel",
  },
} as const;

export interface Translations {
  appName: string;
  tagline: string;
  sidebar: {
    switchWorkspace: string;
    openWorkspace: string;
    today: string;
    allTasks: string;
    pinned: string;
    files: string;
    newNote: string;
    newNotePlaceholder: string;
    indexing: string;
    emptyFiles: string;
    expandFolder: string;
    collapseFolder: string;
    pinNote: string;
    unpinNote: string;
  };
  calendar: {
    todayButton: string;
    prevMonth: string;
    nextMonth: string;
    collapseToWeek: string;
    expandToMonth: string;
    weekdays: readonly string[];
    months: readonly string[];
  };
  topBar: {
    toggleSidebar: string;
    back: string;
    forward: string;
    closeTab: string;
    unsavedChanges: string;
    quickCapture: string;
    languageLabel: string;
    themeLight: string;
    themeDark: string;
    themeSystem: string;
    noTabs: string;
  };
  workspace: {
    welcomeTitle: string;
    welcomeDescription: string;
    chooseFolder: string;
    manualPathPlaceholder: string;
    openPathButton: string;
    emptyTabTitle: string;
    emptyTabHint: string;
    folderViewLabel: string;
    allTasksLabel: string;
    dailyNoteLabel: string;
  };
  sidePeek: {
    title: string;
    openFull: string;
    close: string;
    loading: string;
  };
  status: {
    saving: string;
    saved: string;
    dirty: string;
    conflict: string;
    undo: string;
    dismiss: string;
    taskCompleted: string;
    taskReopened: string;
    reminderDue: string;
  };
  errorBoundary: {
    title: string;
    retry: string;
  };
}
