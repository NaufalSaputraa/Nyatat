import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles/globals.css";
import { SmartInputModal } from "./components/capture/SmartInputModal";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { onQuickCaptureOpen } from "./lib/tauri";
import {
  applyThemeToDocument,
  useWorkspaceStore,
  type LanguageCode,
  type ThemeMode,
} from "./stores/workspaceStore";

const THEME_STORAGE_KEY = "nyatat:theme";
const LANG_STORAGE_KEY = "nyatat:lang";

function normalizeTheme(raw: unknown): ThemeMode | null {
  if (raw === "light" || raw === "dark" || raw === "system") {
    return raw;
  }
  return null;
}

function normalizeLanguage(raw: unknown): LanguageCode | null {
  if (raw === "id" || raw === "en") {
    return raw;
  }
  return null;
}

function readStoredTheme(): ThemeMode | null {
  try {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

function readStoredLanguage(): LanguageCode | null {
  try {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return normalizeLanguage(localStorage.getItem(LANG_STORAGE_KEY));
  } catch {
    return null;
  }
}

function syncPreferencesFromStorage(): void {
  const storedTheme = readStoredTheme();
  const storedLanguage = readStoredLanguage();
  if (storedTheme) {
    applyThemeToDocument(storedTheme);
  }
  if (storedTheme || storedLanguage) {
    useWorkspaceStore.setState((prev) => ({
      theme: storedTheme ?? prev.theme,
      language: storedLanguage ?? prev.language,
    }));
  }
}

async function hideOrCloseWindow(): Promise<void> {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const currentWindow = getCurrentWindow();
    try {
      await currentWindow.hide();
    } catch {
      await currentWindow.close();
    }
  } catch {
    if (typeof window !== "undefined" && typeof window.close === "function") {
      window.close();
    }
  }
}

export function QuickCaptureApp() {
  const [openSeq, setOpenSeq] = useState(0);

  useEffect(() => {
    syncPreferencesFromStorage();
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === THEME_STORAGE_KEY ||
        event.key === LANG_STORAGE_KEY
      ) {
        syncPreferencesFromStorage();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void onQuickCaptureOpen(() => {
      if (!disposed) {
        syncPreferencesFromStorage();
        setOpenSeq((seq) => seq + 1);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleClose = useCallback(() => {
    void hideOrCloseWindow();
  }, []);

  return (
    <ErrorBoundary
      label="Quick Capture"
      onReset={() => setOpenSeq((seq) => seq + 1)}
    >
      <SmartInputModal
        key={openSeq}
        isOpen={true}
        embedded
        onClose={handleClose}
      />
    </ErrorBoundary>
  );
}

export default QuickCaptureApp;

const rootEl =
  typeof document !== "undefined" ? document.getElementById("root") : null;
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <QuickCaptureApp />
    </StrictMode>
  );
}
