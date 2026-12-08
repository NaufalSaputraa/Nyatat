use tauri::{AppHandle, Emitter, Manager};

pub const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
pub const QUICK_CAPTURE_OPEN_EVENT: &str = "nyatat://quick-capture-open";

/// Returns the platform-specific global hotkey accelerator for Quick Capture.
pub fn quick_capture_shortcut() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Command+Option+N"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Control+Alt+N"
    }
}

/// Opens or focuses the lazy Quick Capture window and notifies the frontend to reset/focus input.
pub fn open_or_focus_quick_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = app.emit(QUICK_CAPTURE_OPEN_EVENT, ());
        return;
    }

    match tauri::WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_WINDOW_LABEL,
        tauri::WebviewUrl::App("quick-capture.html".into()),
    )
    .title("Nyatat Quick Capture")
    .inner_size(560.0, 360.0)
    .center()
    .always_on_top(true)
    .resizable(false)
    .use_https_scheme(false)
    .build()
    {
        Ok(_window) => {
            let _ = app.emit(QUICK_CAPTURE_OPEN_EVENT, ());
        }
        Err(err) => {
            tracing::error!(error = %err, "Failed to create quick-capture window");
        }
    }
}

/// Registers the global Quick Capture hotkey cleanly without failing startup if already claimed.
pub fn register_quick_capture_shortcut(app: &AppHandle) {
    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

        let shortcut = quick_capture_shortcut();
        if let Err(err) = app
            .global_shortcut()
            .on_shortcut(shortcut, |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    open_or_focus_quick_capture(app);
                }
            })
        {
            tracing::warn!(
                shortcut = shortcut,
                error = %err,
                "Failed to register global quick-capture shortcut; continuing without global hotkey"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::quick_capture_shortcut;

    #[test]
    fn test_quick_capture_capability_is_least_privilege() {
        let raw = include_str!("../capabilities/quick-capture.json");
        let cap: Value =
            serde_json::from_str(raw).expect("capabilities/quick-capture.json must be valid JSON");

        let windows = cap
            .get("windows")
            .and_then(Value::as_array)
            .expect("capabilities/quick-capture.json must define a windows array");
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].as_str(), Some("quick-capture"));

        let permissions: Vec<&str> = cap
            .get("permissions")
            .and_then(Value::as_array)
            .expect("capabilities/quick-capture.json must define a permissions array")
            .iter()
            .filter_map(Value::as_str)
            .collect();

        let expected = [
            "core:default",
            "core:window:allow-hide",
            "core:window:allow-close",
            "core:window:allow-set-focus",
        ];
        for perm in expected {
            assert!(
                permissions.contains(&perm),
                "expected permission {perm} in quick-capture capability, got {permissions:?}"
            );
        }
        assert_eq!(
            permissions.len(),
            expected.len(),
            "quick-capture capability must grant strictly least-privilege permissions, got {permissions:?}"
        );

        for forbidden in [
            "dialog:default",
            "opener:default",
            "notification:default",
            "fs:default",
        ] {
            assert!(
                !permissions.contains(&forbidden),
                "forbidden permission {forbidden} present in quick-capture capability"
            );
        }
    }

    #[cfg(desktop)]
    #[test]
    fn test_quick_capture_shortcut_parses() {
        let parsed: Result<tauri_plugin_global_shortcut::Shortcut, _> =
            quick_capture_shortcut().parse();
        assert!(
            parsed.is_ok(),
            "quick_capture_shortcut '{}' should parse: {:?}",
            quick_capture_shortcut(),
            parsed.err()
        );
    }
}
