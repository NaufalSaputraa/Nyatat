import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles/globals.css";
import { SmartInputModal } from "./components/capture/SmartInputModal";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { getAppConfig, onQuickCaptureOpen } from "./lib/tauri";
import {
  applyThemeToDocument,
  useWorkspaceStore,
  type ThemeMode,
} from "./stores/workspaceStore";

const THEME_STORAGE_KEY = "nyatat-theme";

function normalizeTheme(raw: unknown): ThemeMode | null {
  if (raw === "light" || raw === "dark" || raw === "system") {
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
    const storedTheme = readStoredTheme();
    if (storedTheme) {
      applyThemeToDocument(storedTheme);
      useWorkspaceStore.setState({ theme: storedTheme });
    }

    let cancelled = false;

    void getAppConfig()
      .then((cfg) => {
        if (cancelled || !cfg) return;
        const lang = cfg.language === "id" || cfg.language === "en" ? cfg.language : null;
        const theme = normalizeTheme(cfg.workspaceConfig?.theme);
        if (theme) {
          applyThemeToDocument(theme);
          try {
            localStorage.setItem(THEME_STORAGE_KEY, theme);
          } catch {
            // Ignore storage errors in restricted environments
          }
        }
        useWorkspaceStore.setState((prev) => ({
          language: lang ?? prev.language,
          theme: theme ?? prev.theme,
        }));
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void onQuickCaptureOpen(() => {
      if (!disposed) {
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
