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
    switchWorkspaceDesc: "Choose another local Markdown folder as your active workspace.",
    newNoteDesc: "Create a new .md note in the workspace root.",
    newFolder: "New folder",
    newFolderPlaceholder: "Folder name...",
    newFolderDesc: "Create a new folder in the workspace.",
    rename: "Rename",
    deleteItem: "Delete",
    confirmDelete: "Delete?",
    openInSplit: "Open in Split View",
    moreActions: "More actions",
    todayDesc: "Open today's daily journal and carry over unfinished tasks.",
    allTasksDesc: "View and filter every task and checklist across your vault.",
    graph: "Graph",
    graphDesc: "Explore an interactive knowledge graph of notes, [[Wiki-links]], and tags.",
    dropToMoveRoot: "Drop here to move to root",
    savedViews: "Saved Views",
    tags: "Tags",
    gitSync: "Git Sync",
    gitSyncDesc: "Sync your local workspace with a Git repository.",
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
    searchLabel: "Search (Ctrl+K)",
    languageLabel: "Switch language",
    askAi: "Ask AI",
    aiSettings: "AI Settings",
    importNotion: "Import Notion",
    diagnostics: "Health Diagnostics",
    splitView: "Split View",
    closeSplitView: "Close Split View",
    exportPdf: "Export PDF (Ctrl+P)",
    themeLight: "Theme: Light",
    themeDark: "Theme: Dark",
    themeSystem: "Theme: System",
    noTabs: "Workspace",
    scrollTabsLeft: "Scroll tabs left",
    scrollTabsRight: "Scroll tabs right",
    allTabs: "All open tabs",
    toggleSidebarDesc: "Show or hide the workspace sidebar and mini calendar.",
    backDesc: "Navigate to the previous note or view in tab history.",
    forwardDesc: "Navigate forward in tab history.",
    searchDesc: "Instantly search titles, tags, and full note bodies (FTS5).",
    quickCaptureDesc: "Type natural language tasks or reminders; press Tab for AI parse.",
    languageDesc: "Switch interface copy between English and Indonesian.",
    themeDesc: "Cycle between Light, Dark, and System appearance.",
    splitViewDesc: "Open a second note side-by-side for reference or comparison.",
    exportPdfDesc: "Print or save the active note as a clean PDF document.",
    askAiDesc: "Chat with your BYOK AI using strict opt-in note or folder context.",
    importNotionDesc: "Convert a Notion Markdown/CSV .zip export into local notes.",
    diagnosticsDesc: "Inspect SQLite index health, watcher status, and export diagnostics.",
    aiSettingsDesc: "Configure Gemini, OpenAI, or local Ollama + Local-Only Lock.",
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
  editor: {
    modeDoc: "Doc",
    modeRaw: "Raw",
    toggleModeHint: "Toggle Doc/Raw (Ctrl+E)",
    findPlaceholder: "Find in note...",
    replacePlaceholder: "Replace with...",
    findPrev: "Previous match",
    findNext: "Next match",
    matchCase: "Match case",
    replaceOne: "Replace",
    replaceAll: "Replace all",
    closeFind: "Close find bar",
    noMatches: "0/0",
    slashEmpty: "No matching blocks",
    slashPlaceholder: "Type '/' for blocks...",
    dragHandleLabel: "Block actions",
    turnInto: "Turn into",
    duplicateBlock: "Duplicate",
    deleteBlock: "Delete",
    blockParagraph: "Text",
    blockHeading1: "Heading 1",
    blockHeading2: "Heading 2",
    blockHeading3: "Heading 3",
    blockBulletList: "Bullet List",
    blockOrderedList: "Ordered List",
    blockTaskList: "Task List",
    blockDetails: "Toggle Details",
    blockCodeBlock: "Code Block",
    blockTable: "Table",
    blockBlockquote: "Quote",
    blockCallout: "Callout",
    blockMath: "Math Block",
    blockDivider: "Divider",
    mathEditTitle: "Edit LaTeX",
    mathPlaceholder: "Enter LaTeX expression...",
    mathApply: "Apply",
    mathDelete: "Delete",
    mathCancel: "Cancel",
    untitled: "Untitled",
    titlePlaceholder: "Untitled",
    chooseIcon: "Choose page icon",
    removeIcon: "Remove icon",
    customEmojiPlaceholder: "Paste emoji...",
    searchEmojiPlaceholder: "Search or paste emoji...",
    applyIcon: "Apply",
    taskCheckboxLabel: "Toggle task",
    properties: "Properties",
    expandProperties: "Expand properties",
    collapseProperties: "Collapse properties",
    noProperties: "No properties",
    propStatus: "Status",
    propPriority: "Priority",
    propDueDate: "Due date",
    propReminderAt: "Reminder",
    propRecurrence: "Repeat",
    recurrenceNone: "Does not repeat",
    recurrenceDaily: "Daily",
    recurrenceWeekdays: "Weekdays",
    recurrenceWeekly: "Weekly",
    recurrenceMonthly: "Monthly",
    propTags: "Tags",
    addTagPlaceholder: "Add tag...",
    addProperty: "Add property",
    propKeyPlaceholder: "Property name",
    propValuePlaceholder: "Value",
    clearValue: "Clear",
    priorityNone: "None",
    priorityHigh: "High",
    priorityMedium: "Medium",
    priorityLow: "Low",
    wordsLabel: "words",
    minReadLabel: "min read",
    reloadFromDisk: "Reload from disk",
    findButton: "Find (Ctrl+F)",
    rawTextareaLabel: "Raw Markdown editor",
    wikiLinkEmpty: "No matching notes",
    wikiLinkCreateOption: "Create link",
    wikiLinkAutocompleteLabel: "Link to note",
    wikiLinkUnresolvedPrefix: "Note does not exist:",
    wikiLinkCreateNote: "Create note",
    backlinksTitle: "Backlinks",
    backlinksEmpty: "No other notes link to this page yet.",
    expandBacklinks: "Expand backlinks",
    collapseBacklinks: "Collapse backlinks",
    convertToTask: "Convert to Task",
    convertingToTask: "Converting...",
    historyButton: "Version history",
    blockAi: "Ask AI",
    catAi: "AI & Workflow",
    catBasic: "Basic Blocks",
    catLists: "Lists & Tasks",
    catAdvanced: "Structured & Math",
    blockParagraphDesc: "Plain text paragraph block.",
    blockHeading1Desc: "Large top-level section title.",
    blockHeading2Desc: "Medium subsection heading.",
    blockHeading3Desc: "Small group or topic heading.",
    blockBulletListDesc: "Unordered list with bullet points.",
    blockOrderedListDesc: "Numbered list for step-by-step items.",
    blockTaskListDesc: "Interactive checklist with [ ] / [x] sync.",
    blockDetailsDesc: "Collapsible toggle block to hide or reveal notes.",
    blockCodeBlockDesc: "Fenced code block with syntax highlighting.",
    blockTableDesc: "3x3 Markdown table with header row.",
    blockBlockquoteDesc: "Highlighted quotation or excerpt.",
    blockCalloutDesc: "Admonition box (Note, Tip, Warning, Caution).",
    blockMathDesc: "Offline KaTeX LaTeX formula block.",
    blockDividerDesc: "Horizontal rule separating sections.",
    blockAiDesc: "Draft, rewrite, or summarize with inline diff preview.",
    convertToTaskDesc: "Promote this checklist item into its own Tasks/*.md page.",
    clearStatusOption: "Not set",
    clearPriorityOption: "No priority",
    historyHint: "Browse local zstd version snapshots and restore safely.",
    findHint: "Search and replace text inside the current note.",
    modeToggleDesc: "Switch between visual block editor and raw Markdown source.",
    tocTitle: "Table of contents",
    tocExpand: "Expand outline",
    tocCollapse: "Collapse outline",
    tocEmpty: "No headings",
    localGraph: "Local Graph",
    openFullGraph: "Open Full Graph",
    noLocalLinks: "No direct links to or from this note yet.",
  },
  splitView: {
    paneLabel: "Split view pane",
    close: "Close split view",
    loading: "Loading note...",
  },
  views: {
    list: "List",
    table: "Table",
    kanban: "Kanban",
    noStatus: "No Status",
    collapseColumn: "Collapse column",
    expandColumn: "Expand column",
    dragCard: "Drag card",
    emptyFolder: "No notes or tasks in this folder yet.",
    newButton: "+ New",
    newNoteTitlePlaceholder: "Note title...",
    blankNote: "Blank note",
    templatesLabel: "Templates",
    templatesHint: "Pick a blank note or start from a file inside Templates/.",
    noTemplates: "No templates in Templates/",
    priorityMenuHint: "Apply to selected tasks",
    createNote: "Create",
    colTitle: "Title",
    colStatus: "Status",
    colPriority: "Priority",
    colDueDate: "Due date",
    colTags: "Tags",
    groupOverdue: "Overdue",
    groupToday: "Today",
    groupUpcoming: "Upcoming",
    groupNoDate: "No Date",
    groupCompleted: "Completed",
    emptyAllTasks: "No tasks found across your workspace.",
    newTaskPlaceholder: "New task title...",
    addTask: "Add Task",
    shortcutsHint: "Shortcuts: C new · J/K move · S status · P priority · X select",
    selectedSuffix: "selected",
    markDone: "Mark Done",
    setPriority: "Set Priority",
    clearSelection: "Clear",
    dailyTitle: "Daily Note",
    migrateYesterday: "Move incomplete tasks from yesterday",
    migrating: "Moving...",
    migratedCount: "moved from yesterday",
    noTasksToMigrate: "No incomplete tasks from yesterday",
    statusTodo: "To Do",
    statusInProgress: "In Progress",
    statusDone: "Done",
    itemsLabel: "items",
    toggleTaskDone: "Toggle task status",
    convertToTask: "Convert to Task",
    convertingToTask: "Converting...",
    historyButton: "Version history",
    blockAi: "Ask AI",
    filterPlaceholder: "Filter tasks...",
    filterAllPriorities: "All priorities",
    clearFilters: "Clear",
    sortAsc: "Sorted ascending",
    sortDesc: "Sorted descending",
    addColumn: "Add column",
    columnNamePlaceholder: "Column name...",
    renameColumn: "Rename",
    moveLeft: "Move left",
    moveRight: "Move right",
    deleteColumn: "Delete column",
    viewList: "List",
    viewCalendar: "Calendar",
    quickAddForDate: "New task on this day...",
    recurringNextScheduled: "Next occurrence scheduled",
    saveView: "Save view",
    saveViewPlaceholder: "Saved view name...",
    deleteSavedView: "Delete saved view",
  },
  smartInput: {
    title: "Smart Input",
    subtitle: "Capture a task, reminder, or note with natural language",
    inputLabel: "Smart Input text",
    inputPlaceholder: "e.g. remind pay rent tomorrow 09:00 !!! #finance @Tasks",
    kindLabel: "Kind",
    kindTask: "Task",
    kindReminder: "Reminder",
    kindNote: "Note",
    priorityLabel: "Priority",
    priorityNone: "No priority",
    dueDateLabel: "Due date",
    reminderAtLabel: "Reminder",
    noDate: "No date",
    folderLabel: "Folder",
    tagsLabel: "Tags",
    addTagPlaceholder: "Add tag...",
    clearDate: "Clear",
    submit: "Capture",
    submitting: "Saving...",
    cancel: "Cancel",
    emptyHint: "Tip: Use !/!!/!!! for priority, #tag for tags, @Folder for target folder, and besok/tomorrow/jam 09:00 for dates.",
    aiParse: "✨ AI Parse",
    aiParsing: "Parsing with AI...",
    aiParseHint: "Press Tab or click ✨ AI Parse to split complex text into multiple items.",
    backToQuickParse: "Back to quick parse",
    tier2Summary: "AI parsed items",
    includeItem: "Include item",
    emptyAiResult: "AI did not detect any items to capture.",
    captureSelected: "Capture selected",
  },
  commandPalette: {
    title: "Search Notes",
    inputLabel: "Search notes",
    placeholder: "Search notes by title, content, or #tag...",
    emptyPrompt: "Type to search across your workspace notes.",
    noResults: "No matching notes found.",
    close: "Close search",
  },
  snapshots: {
    title: "Version History",
    close: "Close version history",
    loading: "Loading snapshots...",
    empty: "No snapshots saved for this note yet.",
    diffTitle: "Changes vs current note",
    diffLoading: "Loading diff...",
    diffEmpty: "No differences from the current note.",
    selectPrompt: "Select a snapshot to preview changes.",
    restore: "Restore",
    restoring: "Restoring...",
    cancel: "Cancel",
    conflictHint: "This note changed on disk. Reload from disk before restoring.",
    reasons: {
      periodic: "Auto",
      pre_conflict: "Pre-conflict",
      pre_ai: "Before AI",
      pre_delete: "Before delete",
    },
  },
  aiSettings: {
    title: "AI Settings",
    subtitle: "Configure your provider, endpoint, model, and privacy lock",
    providerLabel: "Provider preset",
    presetGemini: "Gemini",
    presetOpenAi: "OpenAI-compatible",
    presetOllama: "Ollama (Local)",
    endpointLabel: "Endpoint URL",
    endpointPlaceholder: "https://generativelanguage.googleapis.com",
    modelLabel: "Model",
    modelPlaceholder: "gemini-2.5-flash",
    apiKeyLabel: "API Key",
    apiKeyPlaceholder: "Enter API key (stored securely in OS keychain)",
    apiKeySavedHint: "An API key is saved. Leave blank to keep the existing key.",
    localOnlyLockLabel: "Local-Only Lock",
    localOnlyLockHint:
      "When enabled, non-loopback endpoints are blocked (NETWORK_BLOCKED) so notes never leave this device.",
    save: "Save Settings",
    saving: "Saving...",
    testConnection: "Test Connection",
    testingConnection: "Testing...",
    savedMessage: "Settings saved.",
    close: "Close",
    modelSuggestionsLabel: "Suggested presets",
    errorOllamaOffline: "Cannot reach local Ollama. Make sure Ollama is running and listening on the configured endpoint.",
    errorConnectionFailed: "Connection failed. Check the endpoint URL and your network.",
    errorAuthFailed: "Authentication failed. Please check your API key.",
    errorNetworkBlocked: "Blocked by Local-Only Lock (NETWORK_BLOCKED). Disable Local-Only Lock to use external endpoints.",
    technicalDetails: "Technical details",
  },
  inlineAi: {
    title: "Inline AI",
    triggerButton: "Ask AI",
    promptLabel: "AI instruction",
    promptPlaceholder: "Describe how to edit or generate text...",
    generate: "Generate",
    generating: "Generating...",
    presets: {
      summarize: "Summarize",
      fixGrammar: "Fix grammar",
      expand: "Expand",
      actionItems: "Action items",
    },
    diffPreviewTitle: "Diff Preview",
    beforeLabel: "Before",
    proposedLabel: "Proposed",
    apply: "Apply",
    applying: "Applying...",
    discard: "Discard",
    close: "Close Inline AI",
  },
  askAi: {
    title: "Ask AI",
    close: "Close Ask AI",
    contextLabel: "Context (opt-in)",
    addActiveNote: "+ Active Note",
    pickNote: "@Note",
    pickFolder: "@Folder",
    noNotesAvailable: "No notes available in workspace.",
    noFoldersAvailable: "No folders available in workspace.",
    noContextSelected:
      "No notes attached. Add context above or enable Workspace Search.",
    removeChip: "Remove context",
    ragToggleLabel: "Search Entire Workspace (RAG)",
    ragHintCloud:
      "Off by default for cloud providers so notes stay private unless enabled.",
    ragHintLocal: "Enabled by default in local mode.",
    searchNotesPlaceholder: "Filter notes...",
    searchFoldersPlaceholder: "Filter folders...",
    attachedBadge: "Added",
    queryLabel: "Ask a question",
    queryPlaceholder: "Ask about selected notes or your workspace...",
    submit: "Ask",
    streaming: "Thinking...",
    emptyState:
      "Select notes with + Active Note, @Note, or @Folder, then ask a question.",
    clearHistory: "Clear",
  },
  conflictBanner: {
    conflictTitle: "This note was modified externally while you have unsaved edits.",
    reloadFromDisk: "Reload from Disk",
    keepMine: "Keep Mine",
    keepingMine: "Saving...",
    saveAsCopy: "Save as Copy",
    savingCopy: "Creating copy...",
    deletedTitle: "This note was deleted or moved on disk.",
    restoreToDisk: "Restore / Recreate on Disk",
    restoringToDisk: "Restoring...",
    closeTab: "Close Tab",
  },
  notionImport: {
    title: "Import from Notion",
    subtitle: "Import a Notion Markdown & CSV .zip export into your workspace",
    zipLabel: "Notion export (.zip)",
    zipPlaceholder: "Select or enter path to notion-export.zip",
    browseZip: "Browse .zip",
    targetFolderLabel: "Target folder",
    targetFolderPlaceholder: "Imported/Notion",
    submit: "Import Notion",
    importing: "Importing...",
    close: "Close",
    summaryTitle: "Import Complete",
    pages: "Pages",
    databases: "Databases",
    assets: "Assets",
    rewrittenLinks: "Rewritten links",
    warnings: "Warnings",
    noWarnings: "No warnings",
  },
  diagnostics: {
    title: "Health Diagnostics",
    subtitle: "Workspace index health, storage footprint, and sanitized logs",
    loading: "Collecting diagnostics...",
    refresh: "Refresh",
    totalPages: "Total pages",
    totalTasks: "Total tasks",
    indexSize: "Index size",
    snapshotSize: "Snapshot size",
    ftsLatency: "FTS latency",
    recentErrors: "Recent warnings & errors (sanitized)",
    noErrors: "No recent warnings or errors recorded.",
    exportBundle: "Export Sanitized Bundle",
    exporting: "Exporting...",
    exportedNotice: "Sanitized diagnostics bundle exported.",
    close: "Close",
  },
  datePicker: {
    selectDate: "Select date...",
    selectDateTime: "Select date & time...",
    today: "Today",
    tomorrow: "Tomorrow",
    nextWeek: "+7d",
    timeLabel: "Time",
    clear: "Clear",
    done: "Done",
  },
  graph: {
    title: "Knowledge Graph",
    subtitle: "Interactive map of notes, [[Wiki-links]], and shared tags",
    searchPlaceholder: "Highlight notes...",
    showOrphans: "Show unlinked",
    showTagLinks: "Tag links",
    fitView: "Fit",
    nodesCount: "notes",
    linksCount: "links",
    empty: "Create notes and link them with [[Wiki-links]] to build your graph.",
    hintClick: "Click a node to preview · Double-click to open · Drag to rearrange",
  },
  gitSync: {
    title: "Git Sync",
    subtitle: "Commit, pull, and push your local Markdown vault via Git",
    notRepo: "This workspace is not a Git repository yet.",
    gitMissing: "Git was not found in PATH.",
    initRepo: "Initialize Git Repo",
    initializing: "Initializing...",
    branch: "Branch",
    remote: "Remote",
    noRemote: "None configured",
    changes: "Pending changes",
    cleanTree: "Working tree is clean.",
    commitPlaceholder: "Optional commit message...",
    syncNow: "Sync Now",
    syncing: "Syncing...",
    refresh: "Refresh",
    close: "Close",
  },
  mcpIntegration: {
    title: "MCP & Memory (Antigravity)",
    connected: "Connected",
    notConnected: "Not connected",
    installRule: "Install auto-memory rule",
    connect: "Connect to Antigravity",
    reconnect: "Reconnect",
    connecting: "Connecting...",
    ruleInstalled: "Auto-memory rule active",
    importBasicMemory: "Import Basic Memory",
    importing: "Importing...",
    importSuccess: "Imported {imported} notes ({skipped} skipped) into {folder}/",
    importError: "Import failed",
    connectError: "Failed to configure MCP",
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
    switchWorkspaceDesc: string;
    newNoteDesc: string;
    newFolder: string;
    newFolderPlaceholder: string;
    newFolderDesc: string;
    rename: string;
    deleteItem: string;
    confirmDelete: string;
    openInSplit: string;
    moreActions: string;
    todayDesc: string;
    allTasksDesc: string;
    graph: string;
    graphDesc: string;
    dropToMoveRoot: string;
    savedViews: string;
    tags: string;
    gitSync: string;
    gitSyncDesc: string;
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
    searchLabel: string;
    languageLabel: string;
    askAi: string;
    aiSettings: string;
    importNotion: string;
    diagnostics: string;
    splitView: string;
    closeSplitView: string;
    exportPdf: string;
    themeLight: string;
    themeDark: string;
    themeSystem: string;
    noTabs: string;
    scrollTabsLeft: string;
    scrollTabsRight: string;
    allTabs: string;
    toggleSidebarDesc: string;
    backDesc: string;
    forwardDesc: string;
    searchDesc: string;
    quickCaptureDesc: string;
    languageDesc: string;
    themeDesc: string;
    splitViewDesc: string;
    exportPdfDesc: string;
    askAiDesc: string;
    importNotionDesc: string;
    diagnosticsDesc: string;
    aiSettingsDesc: string;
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
  editor: {
    modeDoc: string;
    modeRaw: string;
    toggleModeHint: string;
    findPlaceholder: string;
    replacePlaceholder: string;
    findPrev: string;
    findNext: string;
    matchCase: string;
    replaceOne: string;
    replaceAll: string;
    closeFind: string;
    noMatches: string;
    slashEmpty: string;
    slashPlaceholder: string;
    dragHandleLabel: string;
    turnInto: string;
    duplicateBlock: string;
    deleteBlock: string;
    blockParagraph: string;
    blockHeading1: string;
    blockHeading2: string;
    blockHeading3: string;
    blockBulletList: string;
    blockOrderedList: string;
    blockTaskList: string;
    blockDetails: string;
    blockCodeBlock: string;
    blockTable: string;
    blockBlockquote: string;
    blockCallout: string;
    blockMath: string;
    blockDivider: string;
    mathEditTitle: string;
    mathPlaceholder: string;
    mathApply: string;
    mathDelete: string;
    mathCancel: string;
    untitled: string;
    titlePlaceholder: string;
    chooseIcon: string;
    removeIcon: string;
    customEmojiPlaceholder: string;
    searchEmojiPlaceholder: string;
    applyIcon: string;
    taskCheckboxLabel: string;
    properties: string;
    expandProperties: string;
    collapseProperties: string;
    noProperties: string;
    propStatus: string;
    propPriority: string;
    propDueDate: string;
    propReminderAt: string;
    propRecurrence: string;
    recurrenceNone: string;
    recurrenceDaily: string;
    recurrenceWeekdays: string;
    recurrenceWeekly: string;
    recurrenceMonthly: string;
    propTags: string;
    addTagPlaceholder: string;
    addProperty: string;
    propKeyPlaceholder: string;
    propValuePlaceholder: string;
    clearValue: string;
    priorityNone: string;
    priorityHigh: string;
    priorityMedium: string;
    priorityLow: string;
    wordsLabel: string;
    minReadLabel: string;
    reloadFromDisk: string;
    findButton: string;
    rawTextareaLabel: string;
    wikiLinkEmpty: string;
    wikiLinkCreateOption: string;
    wikiLinkAutocompleteLabel: string;
    wikiLinkUnresolvedPrefix: string;
    wikiLinkCreateNote: string;
    backlinksTitle: string;
    backlinksEmpty: string;
    expandBacklinks: string;
    collapseBacklinks: string;
    convertToTask: string;
    convertingToTask: string;
    historyButton: string;
    blockAi: string;
    catAi: string;
    catBasic: string;
    catLists: string;
    catAdvanced: string;
    blockParagraphDesc: string;
    blockHeading1Desc: string;
    blockHeading2Desc: string;
    blockHeading3Desc: string;
    blockBulletListDesc: string;
    blockOrderedListDesc: string;
    blockTaskListDesc: string;
    blockDetailsDesc: string;
    blockCodeBlockDesc: string;
    blockTableDesc: string;
    blockBlockquoteDesc: string;
    blockCalloutDesc: string;
    blockMathDesc: string;
    blockDividerDesc: string;
    blockAiDesc: string;
    convertToTaskDesc: string;
    clearStatusOption: string;
    clearPriorityOption: string;
    historyHint: string;
    findHint: string;
    modeToggleDesc: string;
    tocTitle: string;
    tocExpand: string;
    tocCollapse: string;
    tocEmpty: string;
    localGraph: string;
    openFullGraph: string;
    noLocalLinks: string;
  };
  splitView: {
    paneLabel: string;
    close: string;
    loading: string;
  };
  views: {
    list: string;
    table: string;
    kanban: string;
    noStatus: string;
    collapseColumn: string;
    expandColumn: string;
    dragCard: string;
    emptyFolder: string;
    newButton: string;
    newNoteTitlePlaceholder: string;
    blankNote: string;
    templatesLabel: string;
    templatesHint: string;
    noTemplates: string;
    priorityMenuHint: string;
    createNote: string;
    colTitle: string;
    colStatus: string;
    colPriority: string;
    colDueDate: string;
    colTags: string;
    groupOverdue: string;
    groupToday: string;
    groupUpcoming: string;
    groupNoDate: string;
    groupCompleted: string;
    emptyAllTasks: string;
    newTaskPlaceholder: string;
    addTask: string;
    shortcutsHint: string;
    selectedSuffix: string;
    markDone: string;
    setPriority: string;
    clearSelection: string;
    dailyTitle: string;
    migrateYesterday: string;
    migrating: string;
    migratedCount: string;
    noTasksToMigrate: string;
    statusTodo: string;
    statusInProgress: string;
    statusDone: string;
    itemsLabel: string;
    toggleTaskDone: string;
    convertToTask: string;
    convertingToTask: string;
    historyButton: string;
    blockAi: string;
    filterPlaceholder: string;
    filterAllPriorities: string;
    clearFilters: string;
    sortAsc: string;
    sortDesc: string;
    addColumn: string;
    columnNamePlaceholder: string;
    renameColumn: string;
    moveLeft: string;
    moveRight: string;
    deleteColumn: string;
    viewList: string;
    viewCalendar: string;
    quickAddForDate: string;
    recurringNextScheduled: string;
    saveView: string;
    saveViewPlaceholder: string;
    deleteSavedView: string;
  };
  smartInput: {
    title: string;
    subtitle: string;
    inputLabel: string;
    inputPlaceholder: string;
    kindLabel: string;
    kindTask: string;
    kindReminder: string;
    kindNote: string;
    priorityLabel: string;
    priorityNone: string;
    dueDateLabel: string;
    reminderAtLabel: string;
    noDate: string;
    folderLabel: string;
    tagsLabel: string;
    addTagPlaceholder: string;
    clearDate: string;
    submit: string;
    submitting: string;
    cancel: string;
    emptyHint: string;
    aiParse: string;
    aiParsing: string;
    aiParseHint: string;
    backToQuickParse: string;
    tier2Summary: string;
    includeItem: string;
    emptyAiResult: string;
    captureSelected: string;
  };
  commandPalette: {
    title: string;
    inputLabel: string;
    placeholder: string;
    emptyPrompt: string;
    noResults: string;
    close: string;
  };
  snapshots: {
    title: string;
    close: string;
    loading: string;
    empty: string;
    diffTitle: string;
    diffLoading: string;
    diffEmpty: string;
    selectPrompt: string;
    restore: string;
    restoring: string;
    cancel: string;
    conflictHint: string;
    reasons: {
      periodic: string;
      pre_conflict: string;
      pre_ai: string;
      pre_delete: string;
    };
  };
  aiSettings: {
    title: string;
    subtitle: string;
    providerLabel: string;
    presetGemini: string;
    presetOpenAi: string;
    presetOllama: string;
    endpointLabel: string;
    endpointPlaceholder: string;
    modelLabel: string;
    modelPlaceholder: string;
    apiKeyLabel: string;
    apiKeyPlaceholder: string;
    apiKeySavedHint: string;
    localOnlyLockLabel: string;
    localOnlyLockHint: string;
    save: string;
    saving: string;
    testConnection: string;
    testingConnection: string;
    savedMessage: string;
    close: string;
    modelSuggestionsLabel: string;
    errorOllamaOffline: string;
    errorConnectionFailed: string;
    errorAuthFailed: string;
    errorNetworkBlocked: string;
    technicalDetails: string;
  };
  inlineAi: {
    title: string;
    triggerButton: string;
    promptLabel: string;
    promptPlaceholder: string;
    generate: string;
    generating: string;
    presets: {
      summarize: string;
      fixGrammar: string;
      expand: string;
      actionItems: string;
    };
    diffPreviewTitle: string;
    beforeLabel: string;
    proposedLabel: string;
    apply: string;
    applying: string;
    discard: string;
    close: string;
  };
  askAi: {
    title: string;
    close: string;
    contextLabel: string;
    addActiveNote: string;
    pickNote: string;
    pickFolder: string;
    noNotesAvailable: string;
    noFoldersAvailable: string;
    noContextSelected: string;
    removeChip: string;
    ragToggleLabel: string;
    ragHintCloud: string;
    ragHintLocal: string;
    searchNotesPlaceholder: string;
    searchFoldersPlaceholder: string;
    attachedBadge: string;
    queryLabel: string;
    queryPlaceholder: string;
    submit: string;
    streaming: string;
    emptyState: string;
    clearHistory: string;
  };
  conflictBanner: {
    conflictTitle: string;
    reloadFromDisk: string;
    keepMine: string;
    keepingMine: string;
    saveAsCopy: string;
    savingCopy: string;
    deletedTitle: string;
    restoreToDisk: string;
    restoringToDisk: string;
    closeTab: string;
  };
  notionImport: {
    title: string;
    subtitle: string;
    zipLabel: string;
    zipPlaceholder: string;
    browseZip: string;
    targetFolderLabel: string;
    targetFolderPlaceholder: string;
    submit: string;
    importing: string;
    close: string;
    summaryTitle: string;
    pages: string;
    databases: string;
    assets: string;
    rewrittenLinks: string;
    warnings: string;
    noWarnings: string;
  };
  diagnostics: {
    title: string;
    subtitle: string;
    loading: string;
    refresh: string;
    totalPages: string;
    totalTasks: string;
    indexSize: string;
    snapshotSize: string;
    ftsLatency: string;
    recentErrors: string;
    noErrors: string;
    exportBundle: string;
    exporting: string;
    exportedNotice: string;
    close: string;
  };
  datePicker: {
    selectDate: string;
    selectDateTime: string;
    today: string;
    tomorrow: string;
    nextWeek: string;
    timeLabel: string;
    clear: string;
    done: string;
  };
  graph: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    showOrphans: string;
    showTagLinks: string;
    fitView: string;
    nodesCount: string;
    linksCount: string;
    empty: string;
    hintClick: string;
  };
  gitSync: {
    title: string;
    subtitle: string;
    notRepo: string;
    gitMissing: string;
    initRepo: string;
    initializing: string;
    branch: string;
    remote: string;
    noRemote: string;
    changes: string;
    cleanTree: string;
    commitPlaceholder: string;
    syncNow: string;
    syncing: string;
    refresh: string;
    close: string;
  };
  mcpIntegration: {
    title: string;
    connected: string;
    notConnected: string;
    installRule: string;
    connect: string;
    reconnect: string;
    connecting: string;
    ruleInstalled: string;
    importBasicMemory: string;
    importing: string;
    importSuccess: string;
    importError: string;
    connectError: string;
  };
}
