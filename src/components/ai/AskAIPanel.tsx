import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileText,
  Folder,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { aiAskWorkspace, formatAppError } from "../../lib/tauri";
import { useAiStore } from "../../stores/aiStore";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { AiConfig, FileTreeNode } from "../../types/ipc";
import { ToggleSwitch } from "../ui/ToggleSwitch";

export interface AskAIPanelProps {
  isOpen: boolean;
  onClose: () => void;
}

interface AskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  status?: "streaming" | "done" | "error";
  contextRelPaths?: string[];
}

export function computeDefaultWorkspaceRag(config: AiConfig | null): boolean {
  if (!config) {
    return false;
  }
  return config.provider === "ollama" || config.localOnlyLock === true;
}

function collectTreeEntries(
  nodes: FileTreeNode[],
  notes: Array<{ name: string; relPath: string }> = [],
  folders: Array<{ name: string; relPath: string }> = []
): {
  notes: Array<{ name: string; relPath: string }>;
  folders: Array<{ name: string; relPath: string }>;
} {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.relPath) {
        folders.push({ name: node.name, relPath: node.relPath });
      }
      if (node.children) {
        collectTreeEntries(node.children, notes, folders);
      }
    } else {
      notes.push({
        name: node.name.replace(/\.md$/i, "") || node.relPath,
        relPath: node.relPath,
      });
    }
  }
  return { notes, folders };
}

export function AskAIPanel({ isOpen, onClose }: AskAIPanelProps) {
  const language = useWorkspaceStore((s) => s.language);
  const tree = useWorkspaceStore((s) => s.tree);
  const tabs = useWorkspaceStore((s) => s.tabs);
  const activeTabId = useWorkspaceStore((s) => s.activeTabId);
  const editorActiveRelPath = useEditorStore((s) => s.activeRelPath);

  const config = useAiStore((s) => s.config);
  const isLoadingConfig = useAiStore((s) => s.isLoadingConfig);
  const loadConfig = useAiStore((s) => s.loadConfig);

  const copy = language === "id" ? id : en;
  const headingId = useId();
  const ragCheckboxId = useId();
  const queryInputRef = useRef<HTMLInputElement>(null);
  const streamSeqRef = useRef(0);
  const manualRagOverrideRef = useRef(false);

  const [contextRelPaths, setContextRelPaths] = useState<string[]>([]);
  const [useWorkspaceRag, setUseWorkspaceRag] = useState<boolean>(() =>
    computeDefaultWorkspaceRag(config)
  );
  const [openPicker, setOpenPicker] = useState<"note" | "folder" | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [query, setQuery] = useState("");
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const configKey = config
    ? `${config.provider}:${String(config.localOnlyLock)}`
    : "none";

  useEffect(() => {
    manualRagOverrideRef.current = false;
    setUseWorkspaceRag(computeDefaultWorkspaceRag(config));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configKey]);

  useEffect(() => {
    if (!isOpen) {
      setOpenPicker(null);
      return;
    }
    if (!config && !isLoadingConfig) {
      void loadConfig();
    }
    const frame = requestAnimationFrame(() => {
      queryInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, config, isLoadingConfig, loadConfig]);

  useEffect(() => {
    if (!openPicker) {
      setPickerQuery("");
      return undefined;
    }
    const raf = requestAnimationFrame(() => {
      pickerSearchRef.current?.focus();
    });
    const handlePointerDown = (event: PointerEvent) => {
      if (
        pickerContainerRef.current &&
        !pickerContainerRef.current.contains(event.target as Node)
      ) {
        setOpenPicker(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [openPicker]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (openPicker) {
          event.preventDefault();
          event.stopPropagation();
          setOpenPicker(null);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, openPicker, onClose]);

  const { notes: availableNotes, folders: availableFolders } = useMemo(
    () => collectTreeEntries(tree),
    [tree]
  );

  const folderPathSet = useMemo(
    () => new Set(availableFolders.map((f) => f.relPath)),
    [availableFolders]
  );

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activeNoteRelPath = activeTab
    ? activeTab.kind === "note" || activeTab.kind === "today"
      ? (activeTab.relPath ?? null)
      : null
    : (editorActiveRelPath ?? null);

  if (!isOpen) {
    return null;
  }

  const addContextPath = (relPath: string) => {
    setContextRelPaths((prev) =>
      prev.includes(relPath) ? prev : [...prev, relPath]
    );
    setOpenPicker(null);
  };

  const removeContextPath = (relPath: string) => {
    setContextRelPaths((prev) => prev.filter((p) => p !== relPath));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || isStreaming) {
      return;
    }

    const seq = ++streamSeqRef.current;
    const userMsgId = `u-${seq}-${Date.now()}`;
    const assistantMsgId = `a-${seq}-${Date.now()}`;
    const snapshotContext = [...contextRelPaths];

    setError(null);
    setQuery("");
    setOpenPicker(null);
    setIsStreaming(true);
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: "user",
        text: trimmed,
        contextRelPaths: snapshotContext,
      },
      {
        id: assistantMsgId,
        role: "assistant",
        text: "",
        status: "streaming",
      },
    ]);

    let accumulated = "";
    let terminalStatus: "done" | "error" | null = null;
    const updateAssistantMessage = (
      nextText: string,
      status?: "streaming" | "done" | "error"
    ) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? { ...m, text: nextText, ...(status ? { status } : {}) }
            : m
        )
      );
    };

    try {
      await aiAskWorkspace({
        query: trimmed,
        contextRelPaths: snapshotContext,
        useWorkspaceRag,
        onEvent: (ev) => {
          if (streamSeqRef.current !== seq) return;
          if (ev.event === "delta") {
            accumulated += ev.data.text;
            updateAssistantMessage(accumulated, "streaming");
          } else if (ev.event === "done") {
            const finalText = ev.data.fullText || accumulated;
            accumulated = finalText;
            terminalStatus = "done";
            updateAssistantMessage(finalText, "done");
            setIsStreaming(false);
          } else if (ev.event === "error") {
            setError(formatAppError(ev.data.error));
            terminalStatus = "error";
            updateAssistantMessage(accumulated, "error");
            setIsStreaming(false);
          }
        },
      });
      if (streamSeqRef.current === seq) {
        if (terminalStatus === null) {
          updateAssistantMessage(accumulated, "done");
        }
        setIsStreaming(false);
      }
    } catch (err) {
      if (streamSeqRef.current !== seq) return;
      setError(formatAppError(err));
      updateAssistantMessage(accumulated, "error");
      setIsStreaming(false);
    }
  };

  const isLocalDefault = computeDefaultWorkspaceRag(config);
  const selectableNotes = availableNotes.filter(
    (n) => !contextRelPaths.includes(n.relPath)
  );
  const selectableFolders = availableFolders.filter(
    (f) => !contextRelPaths.includes(f.relPath)
  );

  return (
    <aside
      role="complementary"
      aria-labelledby={headingId}
      data-testid="ask-ai-panel"
      className="nyatat-drawer-right nyatat-no-print flex h-full w-[380px] max-w-[92vw] shrink-0 flex-col border-l"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
        boxShadow: "var(--shadow-drawer)",
      }}
    >
      <header
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <h2 id={headingId} className="truncate text-sm font-semibold">
            {copy.askAi.title}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {messages.length > 0 && !isStreaming && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setError(null);
              }}
              aria-label={copy.askAi.clearHistory}
              title={copy.askAi.clearHistory}
              className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.askAi.close}
            title={copy.askAi.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div
        className="shrink-0 space-y-2.5 border-b px-3 py-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="space-y-1.5">
          <span
            className="block text-[11px] font-semibold uppercase tracking-wide"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.askAi.contextLabel}
          </span>

          <div ref={pickerContainerRef} className="relative flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={
                !activeNoteRelPath || contextRelPaths.includes(activeNoteRelPath)
              }
              onClick={() => {
                if (activeNoteRelPath) {
                  addContextPath(activeNoteRelPath);
                }
              }}
              className="rounded-md border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            >
              {copy.askAi.addActiveNote}
            </button>

            <button
              type="button"
              aria-expanded={openPicker === "note"}
              onClick={() =>
                setOpenPicker((prev) => (prev === "note" ? null : "note"))
              }
              className="rounded-md border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor:
                  openPicker === "note"
                    ? "var(--accent)"
                    : "var(--border-strong)",
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            >
              {copy.askAi.pickNote}
            </button>

            <button
              type="button"
              aria-expanded={openPicker === "folder"}
              onClick={() =>
                setOpenPicker((prev) => (prev === "folder" ? null : "folder"))
              }
              className="rounded-md border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor:
                  openPicker === "folder"
                    ? "var(--accent)"
                    : "var(--border-strong)",
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            >
              {copy.askAi.pickFolder}
            </button>

            {openPicker === "note" && (
              <div
                role="listbox"
                aria-label={copy.askAi.pickNote}
                className="nyatat-popover-in absolute top-8 left-0 z-30 flex max-h-56 w-full flex-col overflow-hidden rounded-xl border p-1.5 shadow-xl"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <div
                  className="mb-1.5 flex items-center gap-1.5 rounded-lg border px-2 py-1"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-canvas)",
                  }}
                >
                  <Search
                    className="h-3 w-3 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <input
                    ref={pickerSearchRef}
                    type="text"
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder={copy.askAi.searchNotesPlaceholder}
                    aria-label={copy.askAi.searchNotesPlaceholder}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                </div>
                <div className="nyatat-scroll min-h-0 flex-1 overflow-y-auto">
                  {(() => {
                    const q = pickerQuery.trim().toLowerCase();
                    const filtered = q
                      ? selectableNotes.filter((n) =>
                          n.relPath.toLowerCase().includes(q)
                        )
                      : selectableNotes;
                    if (filtered.length === 0) {
                      return (
                        <p
                          className="px-2 py-1.5 text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {copy.askAi.noNotesAvailable}
                        </p>
                      );
                    }
                    return filtered.map((note) => {
                      const isAdded = contextRelPaths.includes(note.relPath);
                      return (
                        <button
                          key={note.relPath}
                          type="button"
                          role="option"
                          aria-selected={isAdded}
                          onClick={() => addContextPath(note.relPath)}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-2">
                            <FileText
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--text-secondary)" }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{note.relPath}</span>
                          </span>
                          {isAdded && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>
            )}

            {openPicker === "folder" && (
              <div
                role="listbox"
                aria-label={copy.askAi.pickFolder}
                className="nyatat-popover-in absolute top-8 left-0 z-30 flex max-h-56 w-full flex-col overflow-hidden rounded-xl border p-1.5 shadow-xl"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <div
                  className="mb-1.5 flex items-center gap-1.5 rounded-lg border px-2 py-1"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-canvas)",
                  }}
                >
                  <Search
                    className="h-3 w-3 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <input
                    ref={pickerSearchRef}
                    type="text"
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder={copy.askAi.searchFoldersPlaceholder}
                    aria-label={copy.askAi.searchFoldersPlaceholder}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                </div>
                <div className="nyatat-scroll min-h-0 flex-1 overflow-y-auto">
                  {(() => {
                    const q = pickerQuery.trim().toLowerCase();
                    const filtered = q
                      ? selectableFolders.filter((f) =>
                          f.relPath.toLowerCase().includes(q)
                        )
                      : selectableFolders;
                    if (filtered.length === 0) {
                      return (
                        <p
                          className="px-2 py-1.5 text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {copy.askAi.noFoldersAvailable}
                        </p>
                      );
                    }
                    return filtered.map((folder) => {
                      const isAdded = contextRelPaths.includes(folder.relPath);
                      return (
                        <button
                          key={folder.relPath}
                          type="button"
                          role="option"
                          aria-selected={isAdded}
                          onClick={() => addContextPath(folder.relPath)}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-2">
                            <Folder
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--text-secondary)" }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{folder.relPath}</span>
                          </span>
                          {isAdded && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>
            )}
          </div>

          {contextRelPaths.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {contextRelPaths.map((relPath) => {
                const isFolder = folderPathSet.has(relPath);
                return (
                  <span
                    key={relPath}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {isFolder ? (
                      <Folder
                        className="h-3 w-3 shrink-0"
                        style={{ color: "var(--accent)" }}
                        aria-hidden="true"
                      />
                    ) : (
                      <FileText
                        className="h-3 w-3 shrink-0"
                        style={{ color: "var(--accent)" }}
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate">{relPath}</span>
                    <button
                      type="button"
                      onClick={() => removeContextPath(relPath)}
                      aria-label={`${copy.askAi.removeChip} ${relPath}`}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
            </div>
          ) : (
            <p
              className="text-[11px] leading-snug"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.askAi.noContextSelected}
            </p>
          )}
        </div>

        <div
          className="rounded-lg border p-2.5"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-sidebar)",
          }}
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5">
              <ToggleSwitch
                id={ragCheckboxId}
                checked={useWorkspaceRag}
                onChange={(nextChecked) => {
                  manualRagOverrideRef.current = true;
                  setUseWorkspaceRag(nextChecked);
                }}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <label
                htmlFor={ragCheckboxId}
                className="flex cursor-pointer items-center gap-1.5 text-xs font-medium"
              >
                <Search
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                  aria-hidden="true"
                />
                <span>{copy.askAi.ragToggleLabel}</span>
              </label>
              <p
                className="text-[11px] leading-snug"
                style={{ color: "var(--text-secondary)" }}
              >
                {isLocalDefault
                  ? copy.askAi.ragHintLocal
                  : copy.askAi.ragHintCloud}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="nyatat-scroll min-h-0 flex-1 space-y-3 p-3">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: "var(--danger)",
              backgroundColor: "var(--bg-card)",
              color: "var(--danger)",
            }}
          >
            <AlertTriangle
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
        )}

        {messages.length === 0 ? (
          <p
            className="py-8 text-center text-xs leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.askAi.emptyState}
          </p>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div
                  key={msg.id}
                  className="ml-6 rounded-lg border px-3 py-2 text-xs"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-sidebar)",
                    color: "var(--text-primary)",
                  }}
                >
                  <p className="whitespace-pre-wrap break-words font-medium">
                    {msg.text}
                  </p>
                </div>
              );
            }
            const paragraphs = msg.text ? msg.text.split(/\n{2,}/) : [];
            if (paragraphs.length === 0 && msg.status !== "streaming") {
              return null;
            }
            return (
              <div
                key={msg.id}
                className="rounded-lg border px-3 py-2.5 text-xs leading-relaxed"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-card)",
                  color: "var(--text-primary)",
                }}
              >
                {paragraphs.length === 0 ? (
                  <p style={{ color: "var(--text-secondary)" }}>
                    {copy.askAi.streaming}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {paragraphs.map((para, idx) => (
                      <p
                        key={`${msg.id}-p-${idx}`}
                        className="whitespace-pre-wrap break-words"
                      >
                        {para}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex shrink-0 items-center gap-2 border-t p-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <input
          ref={queryInputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={isStreaming}
          aria-label={copy.askAi.queryLabel}
          placeholder={copy.askAi.queryPlaceholder}
          className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />
        <button
          type="submit"
          disabled={!query.trim() || isStreaming}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{
            backgroundColor: "var(--accent)",
            color: "var(--accent-fg)",
          }}
        >
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{isStreaming ? copy.askAi.streaming : copy.askAi.submit}</span>
        </button>
      </form>
    </aside>
  );
}
