use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use chrono::Local;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    is_ignored_path, read_note_raw, resolve_safe_path, scan_workspace_tree,
};
use nyatat_core::models::SmartInputPreview;
use tauri::ipc::Channel;

use crate::ai::{
    build_ask_prompts, build_inline_prompts, build_tier2_prompts, complete_text,
    ensure_api_key_if_required, parse_tier2_json_response, stream_completion, test_connection,
    validate_endpoint_for_local_lock, validate_model_name, AiConfig, AiConfigStored,
    AiConnectionTestResult, AiProvider, AiStreamEvent, OsKeyringSecretStore, SecretStore,
};
use crate::state::{
    ensure_main_window, ensure_quick_capture_or_main_window, flatten_tree_files, read_app_config_file,
    run_blocking, save_app_config_file, AppState, WorkspaceState,
};

const MAX_CONTEXT_CHARS_PER_NOTE: usize = 8_000;
const MAX_RAG_CHARS_PER_NOTE: usize = 4_000;
const MAX_TOTAL_CONTEXT_CHARS: usize = 24_000;
const MAX_RAG_HITS: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextNote {
    pub rel_path: String,
    pub content: String,
}

#[derive(Clone)]
struct ConfigContext {
    app_config_root: PathBuf,
    config_lock: Arc<Mutex<()>>,
}

impl ConfigContext {
    fn from_state(state: &AppState) -> Self {
        Self {
            app_config_root: state.app_config_root.clone(),
            config_lock: Arc::clone(&state.config_lock),
        }
    }

    fn app_config_path(&self) -> PathBuf {
        self.app_config_root.join("app.json")
    }

    fn load_ai_stored(&self) -> Result<AiConfigStored, AppError> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| AppError::IoError("App config lock poisoned".to_string()))?;
        Ok(read_app_config_file(&self.app_config_path()).ai)
    }

    fn save_ai_stored(&self, ai: AiConfigStored) -> Result<(), AppError> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| AppError::IoError("App config lock poisoned".to_string()))?;
        let path = self.app_config_path();
        let mut cfg = read_app_config_file(&path);
        cfg.ai = ai;
        save_app_config_file(&path, &cfg)
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let truncated: String = text.chars().take(max_chars).collect();
    format!("{truncated}\n...[truncated]")
}

fn is_rag_stopword(word: &str) -> bool {
    matches!(
        word,
        "the"
            | "and"
            | "for"
            | "with"
            | "that"
            | "this"
            | "what"
            | "when"
            | "where"
            | "which"
            | "who"
            | "how"
            | "about"
            | "from"
            | "into"
            | "are"
            | "was"
            | "were"
            | "yang"
            | "dan"
            | "untuk"
            | "dari"
            | "dengan"
            | "apa"
            | "bagaimana"
            | "kapan"
            | "dimana"
            | "tentang"
            | "ini"
            | "itu"
            | "ada"
    )
}

fn extract_rag_keywords(query: &str) -> Vec<String> {
    let mut keywords = Vec::new();
    let mut seen = HashSet::new();
    for raw_tok in query.split_whitespace() {
        let clean: String = raw_tok.chars().filter(|c| c.is_alphanumeric()).collect();
        let lower = clean.to_ascii_lowercase();
        if clean.chars().count() >= 3 && !is_rag_stopword(&lower) && seen.insert(lower) {
            keywords.push(clean);
            if keywords.len() >= 4 {
                break;
            }
        }
    }
    keywords
}

fn append_context_note(
    out: &mut Vec<ContextNote>,
    seen: &mut HashSet<String>,
    total_chars: &mut usize,
    rel_path: &str,
    raw_content: &str,
    per_note_cap: usize,
) {
    if *total_chars >= MAX_TOTAL_CONTEXT_CHARS {
        return;
    }
    if !seen.insert(rel_path.to_string()) {
        return;
    }
    let remaining = MAX_TOTAL_CONTEXT_CHARS.saturating_sub(*total_chars);
    let cap = per_note_cap.min(remaining);
    let content = truncate_chars(raw_content, cap);
    *total_chars += content.chars().count();
    out.push(ContextNote {
        rel_path: rel_path.to_string(),
        content,
    });
}

/// Validates and collects workspace context for `ai_ask_workspace`, strictly rejecting `.nyatatignore`
/// paths passed explicitly and filtering ignored notes out of optional FTS5 RAG hits.
pub fn build_ask_workspace_context(
    ws: &WorkspaceState,
    query: &str,
    context_rel_paths: &[String],
    use_workspace_rag: bool,
) -> Result<Vec<ContextNote>, AppError> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut total_chars = 0usize;

    for raw_rel in context_rel_paths {
        let raw_trimmed = raw_rel.trim();
        let clean = raw_trimmed.trim_end_matches('/');
        if clean.is_empty() {
            return Err(AppError::InvalidPath(
                "Context path cannot be empty".to_string(),
            ));
        }

        if is_ignored_path(&ws.root, raw_trimmed)? {
            return Err(AppError::IgnoredPath(format!(
                "Context path '{clean}' is ignored by .nyatatignore or reserved"
            )));
        }

        let abs = resolve_safe_path(&ws.root, clean, true)?;
        if abs.is_dir() {
            let tree = scan_workspace_tree(&ws.root)?;
            let mut files = Vec::new();
            flatten_tree_files(&tree, &mut files);
            let prefix = format!("{clean}/");
            for child_rel in files {
                if !child_rel.starts_with(&prefix) {
                    continue;
                }
                if is_ignored_path(&ws.root, &child_rel)? {
                    continue;
                }
                if total_chars >= MAX_TOTAL_CONTEXT_CHARS {
                    break;
                }
                let child_abs = resolve_safe_path(&ws.root, &child_rel, true)?;
                if child_abs.is_file() {
                    let raw = read_note_raw(&child_abs)?;
                    append_context_note(
                        &mut out,
                        &mut seen,
                        &mut total_chars,
                        &child_rel,
                        &raw,
                        MAX_CONTEXT_CHARS_PER_NOTE,
                    );
                }
            }
        } else {
            let raw = read_note_raw(&abs)?;
            append_context_note(
                &mut out,
                &mut seen,
                &mut total_chars,
                clean,
                &raw,
                MAX_CONTEXT_CHARS_PER_NOTE,
            );
        }
    }

    if use_workspace_rag && total_chars < MAX_TOTAL_CONTEXT_CHARS {
        let mut hits = ws.db.search_notes(query, None, None, MAX_RAG_HITS)?;
        if hits.is_empty() && query.split_whitespace().count() > 1 {
            let mut hit_paths = HashSet::new();
            for kw in extract_rag_keywords(query) {
                for hit in ws.db.search_notes(&kw, None, None, MAX_RAG_HITS)? {
                    if hit_paths.insert(hit.rel_path.clone()) {
                        hits.push(hit);
                    }
                    if hits.len() >= MAX_RAG_HITS {
                        break;
                    }
                }
                if hits.len() >= MAX_RAG_HITS {
                    break;
                }
            }
        }

        for hit in hits {
            if total_chars >= MAX_TOTAL_CONTEXT_CHARS {
                break;
            }
            if is_ignored_path(&ws.root, &hit.rel_path).unwrap_or(true) {
                continue;
            }
            if seen.contains(&hit.rel_path) {
                continue;
            }
            let Ok(abs) = resolve_safe_path(&ws.root, &hit.rel_path, true) else {
                continue;
            };
            if !abs.is_file() {
                continue;
            }
            if let Ok(raw) = read_note_raw(&abs) {
                append_context_note(
                    &mut out,
                    &mut seen,
                    &mut total_chars,
                    &hit.rel_path,
                    &raw,
                    MAX_RAG_CHARS_PER_NOTE,
                );
            }
        }
    }

    Ok(out)
}

fn ai_get_config_with_ctx(
    ctx: &ConfigContext,
    store: &dyn SecretStore,
) -> Result<AiConfig, AppError> {
    let stored = ctx.load_ai_stored()?;
    let has_api_key = store
        .get_secret(&stored.provider.keyring_account())?
        .is_some();
    Ok(AiConfig {
        provider: stored.provider,
        endpoint_url: stored.endpoint_url,
        model: stored.model,
        local_only_lock: stored.local_only_lock,
        has_api_key,
    })
}

fn ai_save_config_with_ctx(
    ctx: &ConfigContext,
    store: &dyn SecretStore,
    provider: AiProvider,
    endpoint_url: String,
    model: String,
    local_only_lock: bool,
    api_key: Option<String>,
) -> Result<AiConfig, AppError> {
    let validated_url = validate_endpoint_for_local_lock(&endpoint_url, false)?;
    let clean_model = validate_model_name(&model)?;
    let clean_endpoint = validated_url.as_str().trim_end_matches('/').to_string();

    let account = provider.keyring_account();
    if let Some(raw_key) = api_key {
        let trimmed = raw_key.trim();
        if trimmed.is_empty() {
            store.delete_secret(&account)?;
        } else {
            store.set_secret(&account, trimmed)?;
        }
    }

    let stored = AiConfigStored {
        provider,
        endpoint_url: clean_endpoint.clone(),
        model: clean_model.clone(),
        local_only_lock,
    };
    ctx.save_ai_stored(stored)?;

    let has_api_key = store.get_secret(&account)?.is_some();
    Ok(AiConfig {
        provider,
        endpoint_url: clean_endpoint,
        model: clean_model,
        local_only_lock,
        has_api_key,
    })
}

pub fn ai_get_config_impl(
    state: &AppState,
    store: &dyn SecretStore,
) -> Result<AiConfig, AppError> {
    ai_get_config_with_ctx(&ConfigContext::from_state(state), store)
}

pub fn ai_save_config_impl(
    state: &AppState,
    store: &dyn SecretStore,
    provider: AiProvider,
    endpoint_url: String,
    model: String,
    local_only_lock: bool,
    api_key: Option<String>,
) -> Result<AiConfig, AppError> {
    ai_save_config_with_ctx(
        &ConfigContext::from_state(state),
        store,
        provider,
        endpoint_url,
        model,
        local_only_lock,
        api_key,
    )
}

fn load_runtime_credentials(
    ctx: &ConfigContext,
    store: &dyn SecretStore,
) -> Result<(AiConfigStored, Option<String>), AppError> {
    let stored = ctx.load_ai_stored()?;
    let base_url = validate_endpoint_for_local_lock(&stored.endpoint_url, stored.local_only_lock)?;
    let api_key = store.get_secret(&stored.provider.keyring_account())?;
    ensure_api_key_if_required(stored.provider, &base_url, api_key.as_deref())?;
    Ok((stored, api_key))
}

fn read_inline_note_context(
    ws: Option<&WorkspaceState>,
    note_rel_path: Option<&str>,
) -> Option<(String, String)> {
    let ws = ws?;
    let raw_rel = note_rel_path?.trim();
    let rel = raw_rel.trim_end_matches('/');
    if rel.is_empty() {
        return None;
    }
    if is_ignored_path(&ws.root, raw_rel).unwrap_or(true) {
        return None;
    }
    let abs = resolve_safe_path(&ws.root, rel, true).ok()?;
    if !abs.is_file() {
        return None;
    }
    let raw = read_note_raw(&abs).ok()?;
    Some((rel.to_string(), truncate_chars(&raw, 2_000)))
}

async fn run_stream_with_sink<F>(
    stored: AiConfigStored,
    api_key: Option<String>,
    system_prompt: String,
    user_prompt: String,
    mut emit: F,
) -> Result<String, AppError>
where
    F: FnMut(AiStreamEvent) -> Result<(), AppError>,
{
    let res = stream_completion(
        stored.provider,
        &stored.endpoint_url,
        &stored.model,
        api_key.as_deref(),
        stored.local_only_lock,
        &system_prompt,
        &user_prompt,
        |delta| emit(AiStreamEvent::Delta { text: delta }),
    )
    .await;

    match res {
        Ok(full_text) => {
            emit(AiStreamEvent::Done {
                full_text: full_text.clone(),
            })?;
            Ok(full_text)
        }
        Err(err) => {
            let _ = emit(AiStreamEvent::Error { error: err.clone() });
            Err(err)
        }
    }
}

pub async fn ai_stream_inline_impl<F>(
    state: &AppState,
    store: &dyn SecretStore,
    prompt: String,
    selection: String,
    note_rel_path: Option<String>,
    emit: F,
) -> Result<String, AppError>
where
    F: FnMut(AiStreamEvent) -> Result<(), AppError>,
{
    if prompt.trim().is_empty() {
        return Err(AppError::AiError("AI prompt cannot be empty".to_string()));
    }
    let ctx = ConfigContext::from_state(state);
    let (stored, api_key) = load_runtime_credentials(&ctx, store)?;
    let ws = state.active_workspace_opt();
    let note_ctx = read_inline_note_context(ws.as_deref(), note_rel_path.as_deref());
    let note_ctx_ref = note_ctx
        .as_ref()
        .map(|(p, body)| (p.as_str(), body.as_str()));
    let (system_prompt, user_prompt) = build_inline_prompts(&prompt, &selection, note_ctx_ref);
    run_stream_with_sink(stored, api_key, system_prompt, user_prompt, emit).await
}

pub async fn ai_ask_workspace_impl<F>(
    state: &AppState,
    store: &dyn SecretStore,
    query: String,
    context_rel_paths: Vec<String>,
    use_workspace_rag: bool,
    emit: F,
) -> Result<String, AppError>
where
    F: FnMut(AiStreamEvent) -> Result<(), AppError>,
{
    if query.trim().is_empty() {
        return Err(AppError::AiError("Ask AI query cannot be empty".to_string()));
    }
    let ws = state.active_workspace()?;
    let context_notes =
        build_ask_workspace_context(&ws, &query, &context_rel_paths, use_workspace_rag)?;
    let ctx = ConfigContext::from_state(state);
    let (stored, api_key) = load_runtime_credentials(&ctx, store)?;

    let refs: Vec<(&str, &str)> = context_notes
        .iter()
        .map(|n| (n.rel_path.as_str(), n.content.as_str()))
        .collect();
    let (system_prompt, user_prompt) = build_ask_prompts(&query, &refs);
    run_stream_with_sink(stored, api_key, system_prompt, user_prompt, emit).await
}

pub async fn ai_parse_smart_input_impl(
    state: &AppState,
    store: &dyn SecretStore,
    text: String,
) -> Result<Vec<SmartInputPreview>, AppError> {
    if text.trim().is_empty() {
        return Err(AppError::ParseError(
            "Smart input text cannot be empty".to_string(),
        ));
    }
    let ctx = ConfigContext::from_state(state);
    let (stored, api_key) = load_runtime_credentials(&ctx, store)?;
    let now_local = Local::now();
    let (system_prompt, user_prompt) = build_tier2_prompts(&text, now_local);

    let raw = complete_text(
        stored.provider,
        &stored.endpoint_url,
        &stored.model,
        api_key.as_deref(),
        stored.local_only_lock,
        &system_prompt,
        &user_prompt,
    )
    .await?;

    parse_tier2_json_response(&raw, Local::now())
}

#[tauri::command]
pub async fn ai_get_config(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<AiConfig, AppError> {
    ensure_main_window(&window)?;
    let ctx = ConfigContext::from_state(&state);
    run_blocking(move || {
        let store = OsKeyringSecretStore::new(&ctx.app_config_root);
        ai_get_config_with_ctx(&ctx, &store)
    })
    .await
}

#[tauri::command]
pub async fn ai_save_config(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    provider: AiProvider,
    endpoint_url: String,
    model: String,
    local_only_lock: bool,
    api_key: Option<String>,
) -> Result<AiConfig, AppError> {
    ensure_main_window(&window)?;
    let ctx = ConfigContext::from_state(&state);
    run_blocking(move || {
        let store = OsKeyringSecretStore::new(&ctx.app_config_root);
        ai_save_config_with_ctx(
            &ctx,
            &store,
            provider,
            endpoint_url,
            model,
            local_only_lock,
            api_key,
        )
    })
    .await
}

#[tauri::command]
pub async fn ai_test_connection(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    provider: AiProvider,
    endpoint_url: String,
    model: String,
    local_only_lock: bool,
    api_key: Option<String>,
) -> Result<AiConnectionTestResult, AppError> {
    ensure_main_window(&window)?;
    let ctx = ConfigContext::from_state(&state);
    let trimmed_override = api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let effective_key = match trimmed_override {
        Some(k) => Some(k),
        None => run_blocking(move || {
            let store = OsKeyringSecretStore::new(&ctx.app_config_root);
            store.get_secret(&provider.keyring_account())
        })
        .await?,
    };
    let stored = AiConfigStored {
        provider,
        endpoint_url: endpoint_url.trim().to_string(),
        model: model.trim().to_string(),
        local_only_lock,
    };
    test_connection(&stored, effective_key.as_deref()).await
}

#[tauri::command]
pub async fn ai_stream_inline(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    prompt: String,
    selection: String,
    note_rel_path: Option<String>,
    channel: Channel<AiStreamEvent>,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    if prompt.trim().is_empty() {
        return Err(AppError::AiError("AI prompt cannot be empty".to_string()));
    }

    let ctx = ConfigContext::from_state(&state);
    let ws = state.active_workspace_opt();
    let (stored, api_key, note_ctx) = run_blocking(move || {
        let store = OsKeyringSecretStore::new(&ctx.app_config_root);
        let (stored, api_key) = load_runtime_credentials(&ctx, &store)?;
        let note_ctx = read_inline_note_context(ws.as_deref(), note_rel_path.as_deref());
        Ok((stored, api_key, note_ctx))
    })
    .await?;

    let note_ctx_ref = note_ctx
        .as_ref()
        .map(|(p, body)| (p.as_str(), body.as_str()));
    let (system_prompt, user_prompt) = build_inline_prompts(&prompt, &selection, note_ctx_ref);
    run_stream_with_sink(stored, api_key, system_prompt, user_prompt, |evt| {
        channel
            .send(evt)
            .map_err(|e| AppError::AiError(format!("Failed to send AI stream event: {e}")))
    })
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn ai_ask_workspace(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    query: String,
    context_rel_paths: Vec<String>,
    use_workspace_rag: bool,
    channel: Channel<AiStreamEvent>,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    if query.trim().is_empty() {
        return Err(AppError::AiError("Ask AI query cannot be empty".to_string()));
    }

    let ws = state.active_workspace()?;
    let ctx = ConfigContext::from_state(&state);
    let query_for_ctx = query.clone();
    let (context_notes, stored, api_key) = run_blocking(move || {
        let context_notes =
            build_ask_workspace_context(&ws, &query_for_ctx, &context_rel_paths, use_workspace_rag)?;
        let store = OsKeyringSecretStore::new(&ctx.app_config_root);
        let (stored, api_key) = load_runtime_credentials(&ctx, &store)?;
        Ok((context_notes, stored, api_key))
    })
    .await?;

    let refs: Vec<(&str, &str)> = context_notes
        .iter()
        .map(|n| (n.rel_path.as_str(), n.content.as_str()))
        .collect();
    let (system_prompt, user_prompt) = build_ask_prompts(&query, &refs);
    run_stream_with_sink(stored, api_key, system_prompt, user_prompt, |evt| {
        channel
            .send(evt)
            .map_err(|e| AppError::AiError(format!("Failed to send AI stream event: {e}")))
    })
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn ai_parse_smart_input(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    text: String,
) -> Result<Vec<SmartInputPreview>, AppError> {
    ensure_quick_capture_or_main_window(&window)?;
    if text.trim().is_empty() {
        return Err(AppError::ParseError(
            "Smart input text cannot be empty".to_string(),
        ));
    }

    let ctx = ConfigContext::from_state(&state);
    let (stored, api_key) = run_blocking(move || {
        let store = OsKeyringSecretStore::new(&ctx.app_config_root);
        load_runtime_credentials(&ctx, &store)
    })
    .await?;

    let now_local = Local::now();
    let (system_prompt, user_prompt) = build_tier2_prompts(&text, now_local);
    let raw = complete_text(
        stored.provider,
        &stored.endpoint_url,
        &stored.model,
        api_key.as_deref(),
        stored.local_only_lock,
        &system_prompt,
        &user_prompt,
    )
    .await?;

    parse_tier2_json_response(&raw, Local::now())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};

    use nyatat_core::db::IndexDb;
    use nyatat_core::error::AppError;
    use nyatat_core::fs_ops::atomic_write_lf;
    use nyatat_core::models::{Priority, SmartInputKind};
    use nyatat_core::parser::parse_note_content;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::state::{canonical_workspace_root, AppState, WorkspaceState};

    static AI_CMD_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    #[derive(Default)]
    struct MockSecretStore {
        entries: Mutex<HashMap<String, String>>,
    }

    impl SecretStore for MockSecretStore {
        fn get_secret(&self, account: &str) -> Result<Option<String>, AppError> {
            Ok(self.entries.lock().unwrap().get(account).cloned())
        }

        fn set_secret(&self, account: &str, value: &str) -> Result<(), AppError> {
            self.entries
                .lock()
                .unwrap()
                .insert(account.to_string(), value.to_string());
            Ok(())
        }

        fn delete_secret(&self, account: &str) -> Result<(), AppError> {
            self.entries.lock().unwrap().remove(account);
            Ok(())
        }
    }

    struct TestAiVault {
        base: PathBuf,
        state: AppState,
        ws: Arc<WorkspaceState>,
    }

    impl TestAiVault {
        fn new() -> Self {
            let seq = AI_CMD_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-ai-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault_dir = base.join("vault");
            let cache_dir = base.join("cache");
            let config_dir = base.join("config");
            std::fs::create_dir_all(&vault_dir).unwrap();
            let (db, _) = IndexDb::open_or_recover(&cache_dir.join("index.db")).unwrap();
            let canon = canonical_workspace_root(&vault_dir).unwrap();
            let ws = Arc::new(WorkspaceState::new(canon, Arc::new(db), &cache_dir));
            let state = AppState::new(cache_dir, config_dir);
            {
                let mut guard = state.workspace.write().unwrap();
                *guard = Some(Arc::clone(&ws));
            }
            Self { base, state, ws }
        }
    }

    impl Drop for TestAiVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn test_ask_workspace_rejects_nyatatignore_context_paths() {
        let vault = TestAiVault::new();
        std::fs::write(vault.ws.root.join(".nyatatignore"), "Private/\n").unwrap();

        let secret_rel = "Private/Secret.md";
        let secret_content = "# Secret\nTOP_SECRET_CREDENTIAL_999\n";
        let secret_hash = atomic_write_lf(&vault.ws.root.join(secret_rel), secret_content).unwrap();
        // Simulate stale/manual index entry to verify defense-in-depth RAG filtering as well
        vault
            .ws
            .db
            .upsert_page(
                secret_rel,
                1,
                secret_content.len() as i64,
                &secret_hash,
                &parse_note_content(secret_rel, secret_content),
                false,
            )
            .unwrap();

        let public_rel = "Notes/Public.md";
        let public_content = "# Public\nPublic roadmap note.\n";
        let public_hash = atomic_write_lf(&vault.ws.root.join(public_rel), public_content).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                public_rel,
                1,
                public_content.len() as i64,
                &public_hash,
                &parse_note_content(public_rel, public_content),
                false,
            )
            .unwrap();

        // Explicit context_rel_paths pointing to ignored file must fail with IgnoredPath
        let err = build_ask_workspace_context(
            &vault.ws,
            "What is in secret?",
            &["Private/Secret.md".to_string()],
            false,
        )
        .unwrap_err();
        assert!(
            matches!(err, AppError::IgnoredPath(_)),
            "Expected IgnoredPath, got {err:?}"
        );

        // Even when mixed with a valid note, ignored path must fail
        let err_mixed = build_ask_workspace_context(
            &vault.ws,
            "Summarize",
            &["Notes/Public.md".to_string(), "Private/Secret.md".to_string()],
            false,
        )
        .unwrap_err();
        assert!(matches!(err_mixed, AppError::IgnoredPath(_)));

        // Folder chip pointing to ignored directory (with or without trailing '/') must fail with IgnoredPath
        let err_dir = build_ask_workspace_context(
            &vault.ws,
            "Summarize",
            &["Private".to_string()],
            false,
        )
        .unwrap_err();
        assert!(matches!(err_dir, AppError::IgnoredPath(_)));

        let err_dir_slash = build_ask_workspace_context(
            &vault.ws,
            "Summarize",
            &["Private/".to_string()],
            false,
        )
        .unwrap_err();
        assert!(matches!(err_dir_slash, AppError::IgnoredPath(_)));

        // Leading slash absolute path must be rejected with InvalidPath
        let err_abs = build_ask_workspace_context(
            &vault.ws,
            "Summarize",
            &["/etc/passwd".to_string()],
            false,
        )
        .unwrap_err();
        assert!(matches!(err_abs, AppError::InvalidPath(_)));

        // RAG search must exclude ignored hits even if present in index
        let rag_ctx =
            build_ask_workspace_context(&vault.ws, "TOP_SECRET_CREDENTIAL_999", &[], true)
                .unwrap();
        assert!(
            rag_ctx.iter().all(|c| !c.rel_path.starts_with("Private/")),
            "RAG context leaked ignored note: {rag_ctx:?}"
        );

        let public_rag =
            build_ask_workspace_context(&vault.ws, "roadmap", &[], true).unwrap();
        assert_eq!(public_rag.len(), 1);
        assert_eq!(public_rag[0].rel_path, "Notes/Public.md");
    }

    #[test]
    fn test_ai_config_persists_without_api_key_or_workspace_pollution() {
        let vault = TestAiVault::new();
        let store = MockSecretStore::default();

        let default_cfg = ai_get_config_impl(&vault.state, &store).unwrap();
        assert_eq!(default_cfg.provider, AiProvider::Ollama);
        assert!(!default_cfg.has_api_key);
        assert!(!default_cfg.local_only_lock);

        let secret = "sk-very-secret-token-xyz";
        let saved = ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::OpenAi,
            "https://api.openai.com".to_string(),
            "gpt-4o-mini".to_string(),
            false,
            Some(secret.to_string()),
        )
        .unwrap();
        assert_eq!(saved.provider, AiProvider::OpenAi);
        assert!(saved.has_api_key);

        // Passing None preserves existing key while updating local_only_lock
        let updated = ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::OpenAi,
            "http://127.0.0.1:1234/v1".to_string(),
            "local-model".to_string(),
            true,
            None,
        )
        .unwrap();
        assert!(updated.has_api_key);
        assert!(updated.local_only_lock);

        // Key MUST NEVER appear in app.json or workspace directory
        let app_json = std::fs::read_to_string(vault.state.app_config_path()).unwrap();
        assert!(!app_json.contains(secret));
        assert!(!vault.ws.root.join(".nyatat/workspace.json").exists());

        // Passing empty string deletes stored key
        let cleared = ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::OpenAi,
            "http://127.0.0.1:1234/v1".to_string(),
            "local-model".to_string(),
            true,
            Some(String::new()),
        )
        .unwrap();
        assert!(!cleared.has_api_key);
    }

    #[tokio::test]
    async fn test_ai_commands_enforce_local_lock_and_stream_against_local_mock() {
        let vault = TestAiVault::new();
        let store = MockSecretStore::default();

        // Save external Gemini endpoint with Local-Only Lock enabled -> must fail BEFORE network
        ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::Gemini,
            "https://generativelanguage.googleapis.com".to_string(),
            "gemini-2.5-flash".to_string(),
            true,
            Some("fake-key".to_string()),
        )
        .unwrap();

        let mut events = Vec::new();
        let blocked_err = ai_ask_workspace_impl(
            &vault.state,
            &store,
            "Apa isi catatan?".to_string(),
            vec![],
            false,
            |evt| {
                events.push(evt);
                Ok(())
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(blocked_err, AppError::NetworkBlocked(_)));
        assert!(events.is_empty());

        // Now test real local mock HTTP server with Local-Only Lock ON for Tier-2 smart input
        let tier2_payload = r#"{"message":{"content":"```json\n[{\"kind\":\"task\",\"title\":\"Beli kopi\",\"priority\":\"low\",\"tags\":[\"harian\"]}]\n```"},"done":true}"#;
        let http_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            tier2_payload.len(),
            tier2_payload
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream.write_all(http_resp.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });

        ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::Ollama,
            format!("http://127.0.0.1:{}", addr.port()),
            "llama3.2".to_string(),
            true,
            None,
        )
        .unwrap();

        let parsed = ai_parse_smart_input_impl(
            &vault.state,
            &store,
            "beli kopi !low #harian".to_string(),
        )
        .await
        .unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].kind, SmartInputKind::Task);
        assert_eq!(parsed[0].title, "Beli kopi");
        assert_eq!(parsed[0].priority, Some(Priority::Low));
        assert_eq!(parsed[0].tags, vec!["harian"]);
        assert_eq!(parsed[0].target_folder, "Tasks");

        // Also test streaming inline completion via ai_stream_inline_impl
        let stream_body = concat!(
            "{\"message\":{\"content\":\"Improved \"},\"done\":false}\n",
            "{\"message\":{\"content\":\"text\"},\"done\":true}\n"
        );
        let stream_http = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            stream_body.len(),
            stream_body
        );
        let inline_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let inline_addr = inline_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = inline_listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream.write_all(stream_http.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        ai_save_config_impl(
            &vault.state,
            &store,
            AiProvider::Ollama,
            format!("http://127.0.0.1:{}", inline_addr.port()),
            "llama3.2".to_string(),
            true,
            None,
        )
        .unwrap();

        let mut inline_events = Vec::new();
        let streamed_full = ai_stream_inline_impl(
            &vault.state,
            &store,
            "Make it clearer".to_string(),
            "raw text".to_string(),
            None,
            |evt| {
                inline_events.push(evt);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(streamed_full, "Improved text");
        assert!(matches!(
            inline_events.last(),
            Some(AiStreamEvent::Done { full_text }) if full_text == "Improved text"
        ));
    }
}
