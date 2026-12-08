import { create } from "zustand";
import {
  createNote,
  formatAppError,
  isAppError,
  readNote,
  restoreSnapshot,
  saveNote,
  type SaveNoteOptions,
  updateNoteProperties,
} from "../lib/tauri";
import type { AppError, NoteDocument, SaveNoteResult, SnapshotReason } from "../types/ipc";

export const SAVE_DEBOUNCE_MS = 800;

export interface DocumentSession {
  document: NoteDocument;
  baseHash: string;
  pendingBodyMarkdown?: string;
  pendingRawContent?: string;
  isDirty: boolean;
  isSaving: boolean;
  lastSavedAt: string | null;
  error: string | null;
  conflict: { diskHash: string; diskContent: string } | null;
  deletedOnDisk: boolean;
  revision: number;
}

interface EditorState {
  activeRelPath: string | null;
  documentsByPath: Record<string, DocumentSession>;
  isDirty: boolean;
  isLoading: boolean;
  openNote: (relPath: string) => Promise<NoteDocument>;
  loadNoteInBackground: (relPath: string) => Promise<NoteDocument>;
  reloadNoteFromDisk: (relPath: string) => Promise<NoteDocument>;
  setActiveDocument: (doc: NoteDocument) => void;
  scheduleSaveNote: (relPath: string, payload: SaveNoteOptions) => void;
  flushPendingSave: (
    relPath: string,
    snapshotReason?: SnapshotReason | null
  ) => Promise<SaveNoteResult | null>;
  saveNowWithReason: (
    relPath: string,
    payload: SaveNoteOptions
  ) => Promise<SaveNoteResult | null>;
  flushAllPendingSaves: () => Promise<void>;
  updateProperties: (
    relPath: string,
    patch: Record<string, unknown>
  ) => Promise<SaveNoteResult | null>;
  restoreSnapshotFromHistory: (
    relPath: string,
    snapshotId: string
  ) => Promise<NoteDocument>;
  syncExternalHash: (relPath: string, newHash: string) => void;
  applyExternalReload: (doc: NoteDocument) => void;
  syncAfterExternalMutation: (relPath: string, newHash: string) => Promise<void>;
  handleExternalFileChanged: (relPath: string, newHash: string) => Promise<void>;
  handleExternalFileDeleted: (relPath: string) => void;
  resolveConflictKeepMine: (relPath: string) => Promise<SaveNoteResult | null>;
  saveConflictCopy: (relPath: string) => Promise<NoteDocument | null>;
  recreateDeletedNote: (relPath: string) => Promise<NoteDocument | null>;
  renameDocumentPath: (oldRelPath: string, newRelPath: string) => void;
  evictDocument: (relPath: string) => void;
  clearConflict: (relPath: string) => void;
  reset: () => void;
}

const writeQueues = new Map<string, Promise<unknown>>();
const activeSavePromises = new Map<string, Promise<SaveNoteResult | null>>();
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingPayloads = new Map<string, SaveNoteOptions>();
const saveSeqMap = new Map<string, number>();

function bumpSaveSeq(relPath: string): number {
  const next = (saveSeqMap.get(relPath) ?? 0) + 1;
  saveSeqMap.set(relPath, next);
  return next;
}

function enqueueWrite<T>(relPath: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(relPath);
  let next: Promise<T>;
  if (!previous) {
    try {
      next = fn();
    } catch (err) {
      next = Promise.reject(err);
    }
  } else {
    next = previous.then(
      () => fn(),
      () => fn()
    );
  }
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  writeQueues.set(relPath, tail);
  tail.finally(() => {
    if (writeQueues.get(relPath) === tail) {
      writeQueues.delete(relPath);
    }
  });
  return next;
}

function clearDebounceTimer(relPath: string): void {
  const timer = debounceTimers.get(relPath);
  if (timer !== undefined) {
    clearTimeout(timer);
    debounceTimers.delete(relPath);
  }
}

function computeAnyDirty(docs: Record<string, DocumentSession>): boolean {
  return Object.values(docs).some((session) => session.isDirty || session.isSaving);
}

function splitRelPath(relPath: string): { folderRelPath: string; stem: string } {
  const slash = relPath.lastIndexOf("/");
  const folderRelPath = slash >= 0 ? relPath.slice(0, slash) : "";
  const leaf = slash >= 0 ? relPath.slice(slash + 1) : relPath;
  const stem = leaf.replace(/\.md$/i, "") || leaf;
  return { folderRelPath, stem };
}

function buildCopySavePayload(session: DocumentSession): SaveNoteOptions | null {
  if (session.pendingRawContent !== undefined) {
    return { rawContent: session.pendingRawContent };
  }
  const bodyMarkdown =
    session.pendingBodyMarkdown ?? session.document.bodyMarkdown;
  const hasProps =
    session.document.hasFrontmatter &&
    Object.keys(session.document.frontmatter).length > 0;
  if (!bodyMarkdown && !hasProps) {
    return null;
  }
  return {
    bodyMarkdown,
    ...(hasProps ? { properties: session.document.frontmatter } : {}),
  };
}

function buildUpsertedSessionState(
  state: EditorState,
  doc: NoteDocument,
  activate: boolean
): Partial<EditorState> {
  const existing = state.documentsByPath[doc.relPath];
  const nextSession: DocumentSession = existing?.isDirty
    ? {
        ...existing,
        error: null,
        deletedOnDisk: false,
        conflict:
          existing.baseHash !== doc.contentHash
            ? { diskHash: doc.contentHash, diskContent: doc.rawContent }
            : null,
      }
    : {
        document: doc,
        baseHash: doc.contentHash,
        pendingBodyMarkdown: undefined,
        pendingRawContent: undefined,
        isDirty: false,
        isSaving: existing?.isSaving ?? false,
        lastSavedAt: doc.updatedAt,
        error: null,
        conflict: null,
        deletedOnDisk: false,
        revision: existing ? existing.revision : 0,
      };

  const nextDocs: Record<string, DocumentSession> = {
    ...state.documentsByPath,
    [doc.relPath]: nextSession,
  };
  return {
    ...(activate ? { activeRelPath: doc.relPath } : {}),
    documentsByPath: nextDocs,
    isDirty: computeAnyDirty(nextDocs),
  };
}

export const useEditorStore = create<EditorState>((set, get) => ({
  activeRelPath: null,
  documentsByPath: {},
  isDirty: false,
  isLoading: false,

  setActiveDocument: (doc) => {
    set((state) => buildUpsertedSessionState(state, doc, true));
  },

  openNote: async (relPath) => {
    set({ isLoading: true });
    try {
      const doc = await readNote(relPath);
      get().setActiveDocument(doc);
      set({ isLoading: false });
      return doc;
    } catch (err) {
      set({ isLoading: false });
      throw err;
    }
  },

  loadNoteInBackground: async (relPath) => {
    const doc = await readNote(relPath);
    set((state) => buildUpsertedSessionState(state, doc, false));
    return doc;
  },

  reloadNoteFromDisk: async (relPath) => {
    clearDebounceTimer(relPath);
    pendingPayloads.delete(relPath);
    bumpSaveSeq(relPath);
    set({ isLoading: true });
    try {
      const doc = await readNote(relPath);
      clearDebounceTimer(relPath);
      pendingPayloads.delete(relPath);
      bumpSaveSeq(relPath);
      set((state) => {
        const existing = state.documentsByPath[doc.relPath];
        const nextDocs: Record<string, DocumentSession> = {
          ...state.documentsByPath,
          [doc.relPath]: {
            document: doc,
            baseHash: doc.contentHash,
            pendingBodyMarkdown: undefined,
            pendingRawContent: undefined,
            isDirty: false,
            isSaving: false,
            lastSavedAt: doc.updatedAt,
            error: null,
            conflict: null,
            deletedOnDisk: false,
            revision: (existing?.revision ?? 0) + 1,
          },
        };
        return {
          activeRelPath: state.activeRelPath ?? doc.relPath,
          documentsByPath: nextDocs,
          isDirty: computeAnyDirty(nextDocs),
          isLoading: false,
        };
      });
      return doc;
    } catch (err) {
      set({ isLoading: false });
      throw err;
    }
  },

  scheduleSaveNote: (relPath, payload) => {
    const existingSession = get().documentsByPath[relPath];
    if (!existingSession) {
      return;
    }

    bumpSaveSeq(relPath);
    const { snapshotReason: _prevSnapshotReason, ...prevPending } =
      pendingPayloads.get(relPath) ?? {};
    const mergedPending: SaveNoteOptions = {
      ...prevPending,
      ...payload,
    };
    if (mergedPending.snapshotReason === undefined) {
      delete mergedPending.snapshotReason;
    }
    pendingPayloads.set(relPath, mergedPending);

    set((state) => {
      const session = state.documentsByPath[relPath];
      if (!session) {
        return state;
      }
      const nextDocs: Record<string, DocumentSession> = {
        ...state.documentsByPath,
        [relPath]: {
          ...session,
          pendingBodyMarkdown:
            payload.bodyMarkdown !== undefined
              ? payload.bodyMarkdown
              : session.pendingBodyMarkdown,
          pendingRawContent:
            payload.rawContent !== undefined
              ? payload.rawContent
              : session.pendingRawContent,
          isDirty: true,
          error: null,
        },
      };
      return {
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });

    clearDebounceTimer(relPath);
    const timer = setTimeout(() => {
      debounceTimers.delete(relPath);
      void get().flushPendingSave(relPath).catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
    debounceTimers.set(relPath, timer);
  },

  flushPendingSave: (relPath, snapshotReason) => {
    clearDebounceTimer(relPath);
    const pendingPayload = pendingPayloads.get(relPath);
    if (!pendingPayload) {
      const inFlightSave = activeSavePromises.get(relPath);
      if (inFlightSave) {
        return inFlightSave;
      }
      const activeQueue = writeQueues.get(relPath);
      if (activeQueue) {
        return activeQueue.then(() => null);
      }
      return Promise.resolve(null);
    }
    const payload: SaveNoteOptions = snapshotReason
      ? { ...pendingPayload, snapshotReason }
      : pendingPayload;
    pendingPayloads.delete(relPath);
    const flushSeq = saveSeqMap.get(relPath) ?? bumpSaveSeq(relPath);

    const savePromise = enqueueWrite<SaveNoteResult | null>(relPath, async () => {
      const current = get().documentsByPath[relPath];
      if (!current) {
        return null;
      }

      set((state) => {
        const s = state.documentsByPath[relPath];
        if (!s) return state;
        const nextDocs = {
          ...state.documentsByPath,
          [relPath]: { ...s, isSaving: true, error: null },
        };
        return {
          documentsByPath: nextDocs,
          isDirty: computeAnyDirty(nextDocs),
        };
      });

      try {
        const result = await saveNote(relPath, current.baseHash, payload);
        const latestSeq = saveSeqMap.get(relPath) ?? 0;
        const hasNewerPending =
          pendingPayloads.has(relPath) || latestSeq > flushSeq;

        set((state) => {
          const s = state.documentsByPath[relPath];
          if (!s) return state;
          const updatedDoc: NoteDocument = {
            ...s.document,
            contentHash: result.contentHash,
            updatedAt: result.updatedAt,
            id: result.id,
            ...(payload.bodyMarkdown !== undefined
              ? { bodyMarkdown: payload.bodyMarkdown }
              : {}),
            ...(payload.rawContent !== undefined
              ? { rawContent: payload.rawContent }
              : {}),
          };
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [relPath]: {
              ...s,
              document: updatedDoc,
              baseHash: result.contentHash,
              pendingBodyMarkdown: hasNewerPending ? s.pendingBodyMarkdown : undefined,
              pendingRawContent: hasNewerPending ? s.pendingRawContent : undefined,
              isDirty: hasNewerPending,
              isSaving: false,
              lastSavedAt: result.updatedAt,
              error: null,
              conflict: null,
              deletedOnDisk: false,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });

        return result;
      } catch (err) {
        // Restore un-saved payload only when no newer save sequence has superseded this flush;
        // drop one-shot snapshotReason so failed saves do not leak onto subsequent autosaves.
        const { snapshotReason: _droppedSnapshotReason, ...restorablePayload } =
          payload;
        const latestSeq = saveSeqMap.get(relPath) ?? 0;
        if (flushSeq === latestSeq) {
          const newerPending = pendingPayloads.get(relPath);
          pendingPayloads.set(
            relPath,
            newerPending
              ? { ...restorablePayload, ...newerPending }
              : restorablePayload
          );
        }

        const conflict =
          isAppError(err) && err.code === "CONFLICT_DETECTED"
            ? { diskHash: err.diskHash, diskContent: err.diskContent }
            : null;
        set((state) => {
          const s = state.documentsByPath[relPath];
          if (!s) return state;
          const keepDirty = flushSeq === latestSeq || s.isDirty;
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [relPath]: {
              ...s,
              isDirty: keepDirty,
              isSaving: false,
              error: keepDirty ? formatAppError(err) : s.error,
              conflict: keepDirty ? conflict : s.conflict,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });
        throw err;
      }
    });

    activeSavePromises.set(relPath, savePromise);
    savePromise.then(
      () => {
        if (activeSavePromises.get(relPath) === savePromise) {
          activeSavePromises.delete(relPath);
        }
      },
      () => {
        if (activeSavePromises.get(relPath) === savePromise) {
          activeSavePromises.delete(relPath);
        }
      }
    );

    return savePromise;
  },

  saveNowWithReason: (relPath, payload) => {
    const existingSession = get().documentsByPath[relPath];
    if (!existingSession) {
      return Promise.resolve(null);
    }

    clearDebounceTimer(relPath);
    bumpSaveSeq(relPath);
    const { snapshotReason, ...contentPayload } = payload;
    const { snapshotReason: _prevSnapshotReason, ...prevPending } =
      pendingPayloads.get(relPath) ?? {};
    const mergedPending: SaveNoteOptions = {
      ...prevPending,
      ...contentPayload,
    };
    pendingPayloads.set(relPath, mergedPending);

    set((state) => {
      const session = state.documentsByPath[relPath];
      if (!session) {
        return state;
      }
      const nextDocs: Record<string, DocumentSession> = {
        ...state.documentsByPath,
        [relPath]: {
          ...session,
          pendingBodyMarkdown:
            payload.bodyMarkdown !== undefined
              ? payload.bodyMarkdown
              : session.pendingBodyMarkdown,
          pendingRawContent:
            payload.rawContent !== undefined
              ? payload.rawContent
              : session.pendingRawContent,
          isDirty: true,
          error: null,
        },
      };
      return {
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });

    return get().flushPendingSave(relPath, snapshotReason ?? undefined);
  },

  flushAllPendingSaves: async () => {
    const paths = new Set<string>([
      ...pendingPayloads.keys(),
      ...debounceTimers.keys(),
      ...writeQueues.keys(),
    ]);
    await Promise.allSettled(
      Array.from(paths).map((relPath) => get().flushPendingSave(relPath))
    );
  },

  updateProperties: (relPath, patch) => {
    // Synchronously flush/enqueue any pending debounced save before queueing property update
    const flushPromise = get().flushPendingSave(relPath);
    flushPromise.catch(() => undefined);

    return enqueueWrite<SaveNoteResult | null>(relPath, async () => {
      await flushPromise;

      let session = get().documentsByPath[relPath];
      if (!session) {
        const loaded = await readNote(relPath);
        get().setActiveDocument(loaded);
        session = get().documentsByPath[relPath];
      }
      if (!session) {
        return null;
      }

      set((state) => {
        const s = state.documentsByPath[relPath];
        if (!s) return state;
        const nextDocs = {
          ...state.documentsByPath,
          [relPath]: { ...s, isSaving: true, error: null },
        };
        return {
          documentsByPath: nextDocs,
          isDirty: computeAnyDirty(nextDocs),
        };
      });

      try {
        const result = await updateNoteProperties(relPath, patch, session.baseHash);
        const stillPending = pendingPayloads.has(relPath);

        set((state) => {
          const s = state.documentsByPath[relPath];
          if (!s) return state;
          const nextFrontmatter: Record<string, unknown> = { ...s.document.frontmatter };
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === undefined) {
              delete nextFrontmatter[key];
            } else {
              nextFrontmatter[key] = value;
            }
          }
          const updatedDoc: NoteDocument = {
            ...s.document,
            contentHash: result.contentHash,
            updatedAt: result.updatedAt,
            id: result.id,
            hasFrontmatter: Object.keys(nextFrontmatter).length > 0,
            frontmatter: nextFrontmatter,
          };
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [relPath]: {
              ...s,
              document: updatedDoc,
              baseHash: result.contentHash,
              isDirty: stillPending || s.isDirty,
              isSaving: false,
              lastSavedAt: result.updatedAt,
              error: null,
              conflict: null,
              deletedOnDisk: false,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });

        return result;
      } catch (err) {
        const conflict =
          isAppError(err) && err.code === "CONFLICT_DETECTED"
            ? { diskHash: err.diskHash, diskContent: err.diskContent }
            : null;
        set((state) => {
          const s = state.documentsByPath[relPath];
          if (!s) return state;
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [relPath]: {
              ...s,
              isSaving: false,
              error: formatAppError(err),
              conflict,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });
        throw err;
      }
    });
  },

  restoreSnapshotFromHistory: (relPath, snapshotId) => {
    const flushPromise = get().flushPendingSave(relPath);
    flushPromise.catch(() => undefined);

    return enqueueWrite<NoteDocument>(relPath, async () => {
      await flushPromise;

      let session = get().documentsByPath[relPath];
      if (!session) {
        const loaded = await readNote(relPath);
        get().setActiveDocument(loaded);
        session = get().documentsByPath[relPath];
      }
      if (!session) {
        throw new Error(`No active document session for ${relPath}`);
      }

      set((state) => {
        const s = state.documentsByPath[relPath];
        if (!s) return state;
        const nextDocs = {
          ...state.documentsByPath,
          [relPath]: { ...s, isSaving: true, error: null },
        };
        return {
          documentsByPath: nextDocs,
          isDirty: computeAnyDirty(nextDocs),
        };
      });

      try {
        const restoredDoc = await restoreSnapshot(
          relPath,
          snapshotId,
          session.baseHash
        );
        clearDebounceTimer(relPath);
        pendingPayloads.delete(relPath);
        bumpSaveSeq(relPath);

        set((state) => {
          const existing = state.documentsByPath[restoredDoc.relPath];
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [restoredDoc.relPath]: {
              document: restoredDoc,
              baseHash: restoredDoc.contentHash,
              pendingBodyMarkdown: undefined,
              pendingRawContent: undefined,
              isDirty: false,
              isSaving: false,
              lastSavedAt: restoredDoc.updatedAt,
              error: null,
              conflict: null,
              deletedOnDisk: false,
              revision: (existing?.revision ?? 0) + 1,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });

        return restoredDoc;
      } catch (err) {
        const conflict =
          isAppError(err) && err.code === "CONFLICT_DETECTED"
            ? { diskHash: err.diskHash, diskContent: err.diskContent }
            : null;
        set((state) => {
          const s = state.documentsByPath[relPath];
          if (!s) return state;
          const nextDocs: Record<string, DocumentSession> = {
            ...state.documentsByPath,
            [relPath]: {
              ...s,
              isSaving: false,
              error: formatAppError(err),
              conflict: conflict ?? s.conflict,
            },
          };
          return {
            documentsByPath: nextDocs,
            isDirty: computeAnyDirty(nextDocs),
          };
        });
        throw err;
      }
    });
  },

  syncExternalHash: (relPath, newHash) => {
    set((state) => {
      const s = state.documentsByPath[relPath];
      if (!s) return state;
      return {
        documentsByPath: {
          ...state.documentsByPath,
          [relPath]: {
            ...s,
            baseHash: newHash,
            document: {
              ...s.document,
              contentHash: newHash,
            },
          },
        },
      };
    });
  },

  applyExternalReload: (doc) => {
    set((state) => {
      const existing = state.documentsByPath[doc.relPath];
      if (!existing || existing.isDirty) {
        return state;
      }
      const nextDocs: Record<string, DocumentSession> = {
        ...state.documentsByPath,
        [doc.relPath]: {
          ...existing,
          document: doc,
          baseHash: doc.contentHash,
          lastSavedAt: doc.updatedAt,
          error: null,
          conflict: null,
          deletedOnDisk: false,
          revision: existing.revision + 1,
        },
      };
      return {
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });
  },

  syncAfterExternalMutation: async (relPath, newHash) => {
    const session = get().documentsByPath[relPath];
    if (!session || session.isDirty) {
      return;
    }
    get().syncExternalHash(relPath, newHash);
    try {
      const freshDoc = await readNote(relPath);
      if (freshDoc && freshDoc.relPath === relPath) {
        get().applyExternalReload(freshDoc);
      }
    } catch {
      // Ignore if readNote fails or is unmocked in isolated unit tests
    }
  },

  handleExternalFileChanged: async (relPath, newHash) => {
    const session = get().documentsByPath[relPath];
    if (!session) {
      return;
    }
    if (!session.deletedOnDisk && session.baseHash === newHash) {
      return;
    }
    if (!session.isDirty) {
      try {
        await get().reloadNoteFromDisk(relPath);
      } catch {
        // Ignore transient read errors during external file updates
      }
      return;
    }

    try {
      const doc = await readNote(relPath);
      set((state) => {
        const current = state.documentsByPath[relPath];
        if (!current || !current.isDirty) {
          return state;
        }
        const nextDocs: Record<string, DocumentSession> = {
          ...state.documentsByPath,
          [relPath]: {
            ...current,
            deletedOnDisk: false,
            conflict: {
              diskHash: doc.contentHash,
              diskContent: doc.rawContent,
            },
          },
        };
        return {
          documentsByPath: nextDocs,
          isDirty: computeAnyDirty(nextDocs),
        };
      });
    } catch {
      set((state) => {
        const current = state.documentsByPath[relPath];
        if (!current || !current.isDirty) {
          return state;
        }
        return {
          documentsByPath: {
            ...state.documentsByPath,
            [relPath]: {
              ...current,
              deletedOnDisk: false,
              conflict: current.conflict ?? {
                diskHash: newHash,
                diskContent: "",
              },
            },
          },
        };
      });
    }
  },

  handleExternalFileDeleted: (relPath) => {
    clearDebounceTimer(relPath);
    set((state) => {
      const s = state.documentsByPath[relPath];
      if (!s) return state;
      const nextDocs: Record<string, DocumentSession> = {
        ...state.documentsByPath,
        [relPath]: {
          ...s,
          deletedOnDisk: true,
          conflict: null,
        },
      };
      return {
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });
  },

  resolveConflictKeepMine: async (relPath) => {
    const session = get().documentsByPath[relPath];
    if (!session) {
      return null;
    }
    const diskHash = session.conflict?.diskHash ?? session.baseHash;
    const payload: SaveNoteOptions =
      session.pendingRawContent !== undefined
        ? { rawContent: session.pendingRawContent, snapshotReason: "pre_conflict" }
        : {
            bodyMarkdown:
              session.pendingBodyMarkdown ?? session.document.bodyMarkdown,
            snapshotReason: "pre_conflict",
          };

    set((state) => {
      const current = state.documentsByPath[relPath];
      if (!current) return state;
      return {
        documentsByPath: {
          ...state.documentsByPath,
          [relPath]: {
            ...current,
            baseHash: diskHash,
          },
        },
      };
    });

    return get().saveNowWithReason(relPath, payload);
  },

  saveConflictCopy: async (relPath) => {
    const session = get().documentsByPath[relPath];
    if (!session) {
      return null;
    }
    const { folderRelPath, stem } = splitRelPath(relPath);
    const baseTitle = session.document.title.trim() || stem;
    const copyTitle = `${baseTitle} (Conflict Copy)`;
    const created = await createNote(folderRelPath, copyTitle);
    const savePayload = buildCopySavePayload(session);

    let copyDoc = created;
    if (savePayload) {
      await saveNote(created.relPath, created.contentHash, savePayload);
      const reloadedCopy = await readNote(created.relPath).catch(() => null);
      if (reloadedCopy) {
        copyDoc = reloadedCopy;
      }
    }

    await get().reloadNoteFromDisk(relPath).catch(() => {
      get().clearConflict(relPath);
    });
    return copyDoc;
  },

  recreateDeletedNote: async (relPath) => {
    const session = get().documentsByPath[relPath];
    if (!session) {
      return null;
    }
    clearDebounceTimer(relPath);
    pendingPayloads.delete(relPath);
    bumpSaveSeq(relPath);

    const { folderRelPath, stem } = splitRelPath(relPath);
    const created = await createNote(folderRelPath, stem);
    const savePayload = buildCopySavePayload(session);
    let finalDoc = created;
    if (savePayload) {
      const saved = await saveNote(
        created.relPath,
        created.contentHash,
        savePayload
      );
      const reloaded = await readNote(created.relPath).catch(() => null);
      finalDoc = reloaded ?? {
        ...session.document,
        id: saved.id,
        relPath: created.relPath,
        contentHash: saved.contentHash,
        updatedAt: saved.updatedAt,
        ...(savePayload.bodyMarkdown !== undefined
          ? { bodyMarkdown: savePayload.bodyMarkdown }
          : {}),
        ...(savePayload.rawContent !== undefined
          ? { rawContent: savePayload.rawContent }
          : {}),
      };
    }

    set((state) => {
      const existing = state.documentsByPath[relPath];
      const nextDocs = { ...state.documentsByPath };
      if (finalDoc.relPath !== relPath) {
        delete nextDocs[relPath];
      }
      nextDocs[finalDoc.relPath] = {
        document: finalDoc,
        baseHash: finalDoc.contentHash,
        pendingBodyMarkdown: undefined,
        pendingRawContent: undefined,
        isDirty: false,
        isSaving: false,
        lastSavedAt: finalDoc.updatedAt,
        error: null,
        conflict: null,
        deletedOnDisk: false,
        revision: (existing?.revision ?? 0) + 1,
      };
      return {
        activeRelPath:
          state.activeRelPath === relPath
            ? finalDoc.relPath
            : state.activeRelPath,
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });

    return finalDoc;
  },

  renameDocumentPath: (oldRelPath, newRelPath) => {
    clearDebounceTimer(oldRelPath);
    const pending = pendingPayloads.get(oldRelPath);
    if (pending) {
      pendingPayloads.delete(oldRelPath);
      pendingPayloads.set(newRelPath, pending);
    }
    const seq = saveSeqMap.get(oldRelPath);
    if (seq !== undefined) {
      saveSeqMap.delete(oldRelPath);
      saveSeqMap.set(newRelPath, seq);
    }

    set((state) => {
      const existing = state.documentsByPath[oldRelPath];
      if (!existing) {
        return {
          activeRelPath:
            state.activeRelPath === oldRelPath ? newRelPath : state.activeRelPath,
        };
      }
      const nextDocs = { ...state.documentsByPath };
      delete nextDocs[oldRelPath];
      nextDocs[newRelPath] = {
        ...existing,
        document: {
          ...existing.document,
          relPath: newRelPath,
        },
      };
      return {
        activeRelPath:
          state.activeRelPath === oldRelPath ? newRelPath : state.activeRelPath,
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });
  },

  evictDocument: (relPath) => {
    clearDebounceTimer(relPath);
    pendingPayloads.delete(relPath);
    saveSeqMap.delete(relPath);
    set((state) => {
      if (!state.documentsByPath[relPath]) return state;
      const nextDocs = { ...state.documentsByPath };
      delete nextDocs[relPath];
      return {
        activeRelPath: state.activeRelPath === relPath ? null : state.activeRelPath,
        documentsByPath: nextDocs,
        isDirty: computeAnyDirty(nextDocs),
      };
    });
  },

  clearConflict: (relPath) => {
    set((state) => {
      const s = state.documentsByPath[relPath];
      if (!s) return state;
      return {
        documentsByPath: {
          ...state.documentsByPath,
          [relPath]: {
            ...s,
            conflict: null,
            deletedOnDisk: false,
            error: null,
          },
        },
      };
    });
  },

  reset: () => {
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
    pendingPayloads.clear();
    saveSeqMap.clear();
    activeSavePromises.clear();
    writeQueues.clear();
    set({
      activeRelPath: null,
      documentsByPath: {},
      isDirty: false,
      isLoading: false,
    });
  },
}));

export type { AppError };
