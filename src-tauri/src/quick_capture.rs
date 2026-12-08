use tauri::{AppHandle, Emitter, Manager};

pub use crate::state::QUICK_CAPTURE_WINDOW_LABEL;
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
    use nyatat_core::error::AppError;
    use serde_json::Value;

    use super::quick_capture_shortcut;
    use crate::state::{
        ensure_allowed_window_label, MAIN_WINDOW_LABEL, QUICK_CAPTURE_WINDOW_LABEL,
    };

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
            "allow-parse-smart-input",
            "allow-smart-capture",
            "allow-ai-parse-smart-input",
            "allow-get-workspace-tree",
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
            "global-shortcut:default",
            "allow-read-note",
            "allow-save-note",
            "allow-delete-note",
            "allow-get-app-config",
            "allow-list-all-tasks",
            "allow-ai-get-config",
            "allow-ai-save-config",
        ] {
            assert!(
                !permissions.contains(&forbidden),
                "forbidden permission {forbidden} present in quick-capture capability"
            );
        }

        // Verify main.json grants all commands permitted in quick-capture plus full workspace commands.
        let main_raw = include_str!("../capabilities/main.json");
        let main_cap: Value =
            serde_json::from_str(main_raw).expect("capabilities/main.json must be valid JSON");
        let main_perms: Vec<&str> = main_cap
            .get("permissions")
            .and_then(Value::as_array)
            .expect("capabilities/main.json must define a permissions array")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for required in [
            "allow-open-workspace",
            "allow-get-app-config",
            "allow-list-all-tasks",
            "allow-read-note",
            "allow-save-note",
            "allow-ai-get-config",
            "allow-ai-save-config",
            "allow-parse-smart-input",
            "allow-smart-capture",
            "allow-ai-parse-smart-input",
            "allow-get-workspace-tree",
        ] {
            assert!(
                main_perms.contains(&required),
                "expected {required} in main capability"
            );
        }
    }

    #[test]
    fn test_quick_capture_cannot_invoke_restricted_commands() {
        // Main-only commands must reject quick-capture and any unknown window label.
        assert!(ensure_allowed_window_label(MAIN_WINDOW_LABEL, &[MAIN_WINDOW_LABEL]).is_ok());
        assert!(matches!(
            ensure_allowed_window_label(QUICK_CAPTURE_WINDOW_LABEL, &[MAIN_WINDOW_LABEL]),
            Err(AppError::IoError(msg)) if msg.contains("quick-capture")
        ));
        assert!(matches!(
            ensure_allowed_window_label("untrusted", &[MAIN_WINDOW_LABEL]),
            Err(AppError::IoError(msg)) if msg.contains("untrusted")
        ));

        // Spec 3.2 #10 allowlist permits both main and quick-capture, still rejecting unknown labels.
        let qc_allowed = [MAIN_WINDOW_LABEL, QUICK_CAPTURE_WINDOW_LABEL];
        assert!(ensure_allowed_window_label(MAIN_WINDOW_LABEL, &qc_allowed).is_ok());
        assert!(ensure_allowed_window_label(QUICK_CAPTURE_WINDOW_LABEL, &qc_allowed).is_ok());
        assert!(ensure_allowed_window_label("untrusted", &qc_allowed).is_err());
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
