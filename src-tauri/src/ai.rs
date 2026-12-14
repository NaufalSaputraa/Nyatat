use std::collections::{BTreeMap, HashSet};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, Days, Local, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use futures_util::StreamExt;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::atomic_write_lf;
use nyatat_core::models::{Priority, SmartInputKind, SmartInputPreview};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const KEYRING_SERVICE: &str = "com.nyatat.desktop";
const MAX_ERROR_BODY_BYTES: usize = 8 * 1024;
const AI_CONNECT_TIMEOUT_SECS: u64 = 15;
const AI_REQUEST_TIMEOUT_SECS: u64 = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProvider {
    Gemini,
    #[serde(rename = "openai")]
    OpenAi,
    #[default]
    Ollama,
}

impl AiProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gemini => "gemini",
            Self::OpenAi => "openai",
            Self::Ollama => "ollama",
        }
    }

    pub fn keyring_account(self) -> String {
        format!("ai-api-key-{}", self.as_str())
    }

    pub fn default_endpoint(self) -> &'static str {
        match self {
            Self::Gemini => "https://generativelanguage.googleapis.com",
            Self::OpenAi => "https://api.openai.com",
            Self::Ollama => "http://127.0.0.1:11434",
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            Self::Gemini => "gemini-2.5-flash",
            Self::OpenAi => "gpt-4o-mini",
            Self::Ollama => "llama3.2",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiConfigStored {
    pub provider: AiProvider,
    pub endpoint_url: String,
    pub model: String,
    pub local_only_lock: bool,
}

impl Default for AiConfigStored {
    fn default() -> Self {
        Self {
            provider: AiProvider::Ollama,
            endpoint_url: AiProvider::Ollama.default_endpoint().to_string(),
            model: AiProvider::Ollama.default_model().to_string(),
            local_only_lock: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub provider: AiProvider,
    pub endpoint_url: String,
    pub model: String,
    pub local_only_lock: bool,
    pub has_api_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "event",
    content = "data",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiStreamEvent {
    Delta { text: String },
    Done { full_text: String },
    Error { error: AppError },
}

pub trait SecretStore: Send + Sync {
    fn get_secret(&self, account: &str) -> Result<Option<String>, AppError>;
    fn set_secret(&self, account: &str, value: &str) -> Result<(), AppError>;
    fn delete_secret(&self, account: &str) -> Result<(), AppError>;
}

/// Credential store backed by OS Keyring (`keyring = "4"`) with isolated `secrets.json` fallback
/// ONLY when the OS keyring backend returns an error.
pub struct OsKeyringSecretStore {
    service: String,
    fallback_path: PathBuf,
}

impl OsKeyringSecretStore {
    pub fn new(app_config_root: &Path) -> Self {
        Self {
            service: KEYRING_SERVICE.to_string(),
            fallback_path: app_config_root.join("secrets.json"),
        }
    }

    fn read_fallback_map(&self) -> Result<BTreeMap<String, String>, AppError> {
        if !self.fallback_path.is_file() {
            return Ok(BTreeMap::new());
        }
        let raw = std::fs::read_to_string(&self.fallback_path)?;
        let map = serde_json::from_str::<BTreeMap<String, String>>(&raw).map_err(|e| {
            AppError::ParseError(format!("Failed to parse fallback secrets store: {e}"))
        })?;
        Ok(map)
    }

    fn write_fallback_map(&self, map: &BTreeMap<String, String>) -> Result<(), AppError> {
        if map.is_empty() {
            if self.fallback_path.exists() {
                std::fs::remove_file(&self.fallback_path)?;
            }
            return Ok(());
        }
        let json = serde_json::to_string_pretty(map).map_err(|e| {
            AppError::ParseError(format!("Failed to serialize fallback secrets store: {e}"))
        })?;
        atomic_write_lf(&self.fallback_path, &format!("{json}\n"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(
                &self.fallback_path,
                std::fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }

    fn remove_fallback_entry(&self, account: &str) -> Result<(), AppError> {
        if !self.fallback_path.is_file() {
            return Ok(());
        }
        let mut map = self.read_fallback_map()?;
        if map.remove(account).is_some() {
            self.write_fallback_map(&map)?;
        }
        Ok(())
    }
}

impl SecretStore for OsKeyringSecretStore {
    fn get_secret(&self, account: &str) -> Result<Option<String>, AppError> {
        match keyring::Entry::new(&self.service, account) {
            Ok(entry) => match entry.get_password() {
                Ok(secret) => {
                    let trimmed = secret.trim();
                    if trimmed.is_empty() {
                        Ok(None)
                    } else {
                        Ok(Some(trimmed.to_string()))
                    }
                }
                Err(keyring::Error::NoEntry) => {
                    let map = self.read_fallback_map()?;
                    Ok(map
                        .get(account)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()))
                }
                Err(err) => {
                    tracing::warn!(
                        account = %account,
                        error = %err,
                        "OS keyring read failed; checking isolated fallback secrets store"
                    );
                    let map = self.read_fallback_map()?;
                    Ok(map
                        .get(account)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()))
                }
            },
            Err(err) => {
                tracing::warn!(
                    account = %account,
                    error = %err,
                    "OS keyring entry creation failed; checking isolated fallback secrets store"
                );
                let map = self.read_fallback_map()?;
                Ok(map
                    .get(account)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()))
            }
        }
    }

    fn set_secret(&self, account: &str, value: &str) -> Result<(), AppError> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return self.delete_secret(account);
        }

        match keyring::Entry::new(&self.service, account)
            .and_then(|entry| entry.set_password(trimmed))
        {
            Ok(()) => {
                let _ = self.remove_fallback_entry(account);
                Ok(())
            }
            Err(err) => {
                tracing::warn!(
                    account = %account,
                    error = %err,
                    "OS keyring unavailable; persisting secret to isolated secrets.json fallback"
                );
                let mut map = self.read_fallback_map()?;
                map.insert(account.to_string(), trimmed.to_string());
                self.write_fallback_map(&map)
            }
        }
    }

    fn delete_secret(&self, account: &str) -> Result<(), AppError> {
        let keyring_res = match keyring::Entry::new(&self.service, account) {
            Ok(entry) => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(err) => Err(err),
            },
            Err(err) => Err(err),
        };
        let fallback_res = self.remove_fallback_entry(account);
        if let Err(err) = keyring_res {
            tracing::warn!(
                account = %account,
                error = %err,
                "OS keyring delete returned error; ensured fallback secrets store cleared"
            );
            return fallback_res;
        }
        fallback_res
    }
}

/// Returns `true` iff `url`'s parsed host is `localhost` or a loopback IPv4/IPv6 literal (`127.0.0.0/8` or `::1`).
pub fn is_loopback_url(url: &reqwest::Url) -> bool {
    if let Some(domain) = url.domain() {
        return domain.eq_ignore_ascii_case("localhost");
    }
    let Some(host_str) = url.host_str() else {
        return false;
    };
    if let Ok(ipv4) = host_str.parse::<Ipv4Addr>() {
        return ipv4.is_loopback();
    }
    if let Some(inner) = host_str
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
    {
        if let Ok(ipv6) = inner.parse::<Ipv6Addr>() {
            return ipv6.is_loopback();
        }
    }
    false
}

/// Validates an AI endpoint URL and enforces Local-Only Lock before any network I/O.
pub fn validate_endpoint_for_local_lock(
    endpoint_url: &str,
    local_only_lock: bool,
) -> Result<reqwest::Url, AppError> {
    let trimmed = endpoint_url.trim();
    if trimmed.is_empty() {
        let msg = "AI endpoint URL cannot be empty".to_string();
        return Err(if local_only_lock {
            AppError::NetworkBlocked(msg)
        } else {
            AppError::AiError(msg)
        });
    }

    let url = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::AiError(format!("Invalid AI endpoint URL: {e}")))?;

    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            let msg = format!(
                "Unsupported AI endpoint scheme '{scheme}'; only http and https are allowed"
            );
            return Err(if local_only_lock {
                AppError::NetworkBlocked(msg)
            } else {
                AppError::AiError(msg)
            });
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        let msg =
            "AI endpoint URL must not contain embedded userinfo (username or password)".to_string();
        return Err(if local_only_lock {
            AppError::NetworkBlocked(msg)
        } else {
            AppError::AiError(msg)
        });
    }

    let Some(host_str) = url.host_str() else {
        let msg = "AI endpoint URL must contain a host".to_string();
        return Err(if local_only_lock {
            AppError::NetworkBlocked(msg)
        } else {
            AppError::AiError(msg)
        });
    };

    if local_only_lock && !is_loopback_url(&url) {
        return Err(AppError::NetworkBlocked(format!(
            "Local-Only Lock blocked non-loopback AI host '{host_str}'"
        )));
    }

    Ok(url)
}

pub fn validate_model_name(model: &str) -> Result<String, AppError> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Err(AppError::AiError("AI model name cannot be empty".to_string()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(AppError::AiError(format!(
            "Invalid characters in AI model name: '{trimmed}'"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn build_provider_url(
    provider: AiProvider,
    base: &reqwest::Url,
    model: &str,
    stream: bool,
) -> Result<reqwest::Url, AppError> {
    let clean_model = validate_model_name(model)?;
    let mut url = base.clone();
    let trimmed_path = url.path().trim_end_matches('/');

    match provider {
        AiProvider::Gemini => {
            let gemini_model = clean_model.strip_prefix("models/").unwrap_or(&clean_model);
            if gemini_model.is_empty() || gemini_model.contains('/') {
                return Err(AppError::AiError(format!(
                    "Invalid Gemini model name: '{clean_model}'"
                )));
            }
            let suffix = if stream {
                "streamGenerateContent"
            } else {
                "generateContent"
            };
            let new_path = if trimmed_path.ends_with(":streamGenerateContent")
                || trimmed_path.ends_with(":generateContent")
            {
                let prefix = trimmed_path
                    .rsplit_once(':')
                    .map(|(p, _)| p)
                    .unwrap_or(trimmed_path);
                format!("{prefix}:{suffix}")
            } else if trimmed_path.ends_with("/v1beta") || trimmed_path.ends_with("/v1") {
                format!("{trimmed_path}/models/{gemini_model}:{suffix}")
            } else {
                format!("{trimmed_path}/v1beta/models/{gemini_model}:{suffix}")
            };
            url.set_path(&new_path);
            if stream {
                let has_alt_sse = url
                    .query_pairs()
                    .any(|(k, v)| k == "alt" && v == "sse");
                if !has_alt_sse {
                    url.query_pairs_mut().append_pair("alt", "sse");
                }
            }
        }
        AiProvider::OpenAi => {
            let new_path = if trimmed_path.ends_with("/chat/completions") {
                trimmed_path.to_string()
            } else if trimmed_path.ends_with("/v1")
                || trimmed_path.ends_with("/openai")
                || trimmed_path.ends_with("/v1beta")
            {
                format!("{trimmed_path}/chat/completions")
            } else {
                format!("{trimmed_path}/v1/chat/completions")
            };
            url.set_path(&new_path);
        }
        AiProvider::Ollama => {
            let new_path = if trimmed_path.ends_with("/api/chat") {
                trimmed_path.to_string()
            } else if trimmed_path.ends_with("/api") {
                format!("{trimmed_path}/chat")
            } else {
                format!("{trimmed_path}/api/chat")
            };
            url.set_path(&new_path);
        }
    }

    Ok(url)
}

fn build_http_client(local_only_lock: bool) -> Result<reqwest::Client, AppError> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(AI_CONNECT_TIMEOUT_SECS))
        .timeout(Duration::from_secs(AI_REQUEST_TIMEOUT_SECS));

    if local_only_lock {
        builder = builder
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy();
    }

    builder
        .build()
        .map_err(|e| AppError::AiError(format!("Failed to initialize HTTP client: {e}")))
}

pub fn ensure_api_key_if_required(
    provider: AiProvider,
    base_url: &reqwest::Url,
    api_key: Option<&str>,
) -> Result<(), AppError> {
    let has_key = api_key.is_some_and(|k| !k.trim().is_empty());
    if !has_key && !is_loopback_url(base_url) {
        match provider {
            AiProvider::Gemini => {
                return Err(AppError::AiError(
                    "Gemini API key is not configured".to_string(),
                ));
            }
            AiProvider::OpenAi => {
                return Err(AppError::AiError(
                    "OpenAI API key is not configured".to_string(),
                ));
            }
            AiProvider::Ollama => {}
        }
    }
    Ok(())
}

pub async fn test_connection(
    config: &AiConfigStored,
    api_key: Option<&str>,
) -> Result<AiConnectionTestResult, AppError> {
    let base_url = validate_endpoint_for_local_lock(&config.endpoint_url, config.local_only_lock)?;
    validate_model_name(&config.model)?;
    ensure_api_key_if_required(config.provider, &base_url, api_key)?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(10))
        .redirect(if config.local_only_lock {
            reqwest::redirect::Policy::none()
        } else {
            reqwest::redirect::Policy::limited(5)
        })
        .build()
        .map_err(|e| AppError::AiError(format!("Failed to initialize HTTP client: {e}")))?;

    let started = std::time::Instant::now();
    let trimmed_path = base_url.path().trim_end_matches('/');

    let resp = match config.provider {
        AiProvider::Ollama => {
            let mut url = base_url.clone();
            url.set_path(&format!("{trimmed_path}/api/tags"));
            client.get(url).send().await
        }
        AiProvider::OpenAi => {
            let mut url = base_url.clone();
            let path = if trimmed_path.ends_with("/v1") {
                format!("{trimmed_path}/models")
            } else {
                format!("{trimmed_path}/v1/models")
            };
            url.set_path(&path);
            let mut req = client.get(url);
            if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
                req = req.header(AUTHORIZATION, format!("Bearer {key}"));
            }
            req.send().await
        }
        AiProvider::Gemini => {
            let mut url = base_url.clone();
            url.set_path(&format!(
                "{trimmed_path}/v1beta/models/{}",
                config.model.trim()
            ));
            let mut req = client.get(url);
            if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
                req = req.header("x-goog-api-key", key);
            }
            req.send().await
        }
    }
    .map_err(|e| AppError::AiError(format!("Connection failed: {e}")))?;

    let latency_ms = started.elapsed().as_millis() as u64;
    let status = resp.status();
    if !status.is_success() {
        let bytes = resp.bytes().await.unwrap_or_default();
        let err_msg = extract_error_message_from_body(status, &bytes);
        return Err(AppError::AiError(err_msg));
    }

    Ok(AiConnectionTestResult {
        ok: true,
        latency_ms,
        message: format!("Connected ({} ms)", latency_ms),
    })
}

fn build_request_body(
    provider: AiProvider,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    stream: bool,
) -> Value {
    match provider {
        AiProvider::Gemini => json!({
            "systemInstruction": {
                "parts": [{ "text": system_prompt }]
            },
            "contents": [{
                "role": "user",
                "parts": [{ "text": user_prompt }]
            }]
        }),
        AiProvider::OpenAi | AiProvider::Ollama => json!({
            "model": model,
            "stream": stream,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        }),
    }
}

fn send_provider_request(
    client: &reqwest::Client,
    provider: AiProvider,
    target_url: reqwest::Url,
    api_key: Option<&str>,
    body: Value,
) -> reqwest::RequestBuilder {
    let mut req = client
        .post(target_url)
        .header(CONTENT_TYPE, "application/json")
        .json(&body);

    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        match provider {
            AiProvider::Gemini => {
                req = req.header("x-goog-api-key", key);
            }
            AiProvider::OpenAi | AiProvider::Ollama => {
                req = req.header(AUTHORIZATION, format!("Bearer {key}"));
            }
        }
    }

    req
}

fn extract_error_message_from_body(status: reqwest::StatusCode, raw_bytes: &[u8]) -> String {
    let truncated = &raw_bytes[..raw_bytes.len().min(MAX_ERROR_BODY_BYTES)];
    let text = String::from_utf8_lossy(truncated);
    if let Ok(val) = serde_json::from_str::<Value>(&text) {
        if let Some(msg) = val
            .get("error")
            .and_then(|e| e.get("message").and_then(Value::as_str).or_else(|| e.as_str()))
        {
            return format!("AI provider returned HTTP {}: {}", status.as_u16(), msg);
        }
        if let Some(msg) = val.get("message").and_then(Value::as_str) {
            return format!("AI provider returned HTTP {}: {}", status.as_u16(), msg);
        }
    }
    let clean = text.trim();
    if clean.is_empty() {
        format!("AI provider returned HTTP {}", status.as_u16())
    } else {
        format!("AI provider returned HTTP {}: {}", status.as_u16(), clean)
    }
}

fn extract_gemini_text(val: &Value) -> Result<Option<String>, AppError> {
    if let Some(err_val) = val.get("error") {
        let msg = err_val
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Gemini streaming error");
        return Err(AppError::AiError(msg.to_string()));
    }

    let Some(parts) = val
        .get("candidates")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(Value::as_array)
    else {
        return Ok(None);
    };

    let mut out = String::new();
    for part in parts {
        if part.get("thought").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if let Some(t) = part.get("text").and_then(Value::as_str) {
            out.push_str(t);
        }
    }
    Ok((!out.is_empty()).then_some(out))
}

fn extract_openai_text(val: &Value) -> Result<Option<String>, AppError> {
    if let Some(err_val) = val.get("error") {
        let msg = err_val
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| err_val.as_str())
            .unwrap_or("OpenAI streaming error");
        return Err(AppError::AiError(msg.to_string()));
    }

    let Some(choice) = val
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
    else {
        return Ok(None);
    };

    if let Some(text) = choice
        .get("delta")
        .and_then(|d| d.get("content"))
        .and_then(Value::as_str)
    {
        return Ok((!text.is_empty()).then(|| text.to_string()));
    }
    if let Some(text) = choice
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
    {
        return Ok((!text.is_empty()).then(|| text.to_string()));
    }
    Ok(None)
}

fn extract_ollama_chunk(val: &Value) -> Result<(Option<String>, bool), AppError> {
    if let Some(err_str) = val.get("error").and_then(Value::as_str) {
        return Err(AppError::AiError(err_str.to_string()));
    }
    let done = val.get("done").and_then(Value::as_bool).unwrap_or(false);
    let text = val
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .or_else(|| val.get("response").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok((text, done))
}

enum LineAction {
    Continue(Option<String>),
    Stop(Option<String>),
}

fn process_stream_line(provider: AiProvider, line: &str) -> Result<LineAction, AppError> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(LineAction::Continue(None));
    }

    match provider {
        AiProvider::Gemini | AiProvider::OpenAi => {
            if trimmed.starts_with(':')
                || trimmed.starts_with("event:")
                || trimmed.starts_with("id:")
                || trimmed.starts_with("retry:")
            {
                return Ok(LineAction::Continue(None));
            }
            let payload = trimmed
                .strip_prefix("data:")
                .map(str::trim)
                .unwrap_or(trimmed);
            if payload.is_empty() {
                return Ok(LineAction::Continue(None));
            }
            if payload == "[DONE]" {
                return Ok(LineAction::Stop(None));
            }
            let val: Value = serde_json::from_str(payload).map_err(|e| {
                AppError::ParseError(format!("Failed to parse AI SSE chunk: {e}"))
            })?;
            let text = match provider {
                AiProvider::Gemini => extract_gemini_text(&val)?,
                AiProvider::OpenAi => extract_openai_text(&val)?,
                AiProvider::Ollama => unreachable!(),
            };
            Ok(LineAction::Continue(text))
        }
        AiProvider::Ollama => {
            let val: Value = serde_json::from_str(trimmed).map_err(|e| {
                AppError::ParseError(format!("Failed to parse Ollama NDJSON chunk: {e}"))
            })?;
            let (text, done) = extract_ollama_chunk(&val)?;
            if done {
                Ok(LineAction::Stop(text))
            } else {
                Ok(LineAction::Continue(text))
            }
        }
    }
}

fn sanitize_reqwest_error(err: &reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::AiError("AI request timed out".to_string())
    } else if err.is_connect() {
        AppError::AiError(format!("Failed to connect to AI endpoint: {err}"))
    } else {
        AppError::AiError(format!("AI network request failed: {err}"))
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn stream_completion<F>(
    provider: AiProvider,
    endpoint_url: &str,
    model: &str,
    api_key: Option<&str>,
    local_only_lock: bool,
    system_prompt: &str,
    user_prompt: &str,
    mut on_delta: F,
) -> Result<String, AppError>
where
    F: FnMut(String) -> Result<(), AppError>,
{
    let base_url = validate_endpoint_for_local_lock(endpoint_url, local_only_lock)?;
    let clean_model = validate_model_name(model)?;
    ensure_api_key_if_required(provider, &base_url, api_key)?;

    let target_url = build_provider_url(provider, &base_url, &clean_model, true)?;
    validate_endpoint_for_local_lock(target_url.as_str(), local_only_lock)?;

    let client = build_http_client(local_only_lock)?;
    let body = build_request_body(provider, &clean_model, system_prompt, user_prompt, true);

    let resp = send_provider_request(&client, provider, target_url, api_key, body)
        .send()
        .await
        .map_err(|e| sanitize_reqwest_error(&e))?;

    let status = resp.status();
    if !status.is_success() {
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| sanitize_reqwest_error(&e))?;
        return Err(AppError::AiError(extract_error_message_from_body(
            status, &bytes,
        )));
    }

    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();

    // If a proxy/provider answered with a single non-streaming JSON body, handle it gracefully.
    if provider != AiProvider::Ollama && content_type.contains("application/json") {
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| sanitize_reqwest_error(&e))?;
        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|e| AppError::ParseError(format!("Invalid JSON response from AI: {e}")))?;
        let text = match provider {
            AiProvider::Gemini => extract_gemini_text(&val)?.unwrap_or_default(),
            AiProvider::OpenAi => extract_openai_text(&val)?.unwrap_or_default(),
            AiProvider::Ollama => unreachable!(),
        };
        if !text.is_empty() {
            on_delta(text.clone())?;
        }
        return Ok(text);
    }

    let mut full_text = String::new();
    let mut line_buf: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    let mut stopped = false;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| sanitize_reqwest_error(&e))?;
        line_buf.extend_from_slice(&chunk);

        while let Some(pos) = line_buf.iter().position(|&b| b == b'\n') {
            let mut raw_line: Vec<u8> = line_buf.drain(..=pos).collect();
            if raw_line.last() == Some(&b'\n') {
                raw_line.pop();
            }
            if raw_line.last() == Some(&b'\r') {
                raw_line.pop();
            }
            let line_str = std::str::from_utf8(&raw_line).map_err(|e| {
                AppError::ParseError(format!("AI stream emitted invalid UTF-8: {e}"))
            })?;

            match process_stream_line(provider, line_str)? {
                LineAction::Continue(Some(delta)) => {
                    full_text.push_str(&delta);
                    on_delta(delta)?;
                }
                LineAction::Continue(None) => {}
                LineAction::Stop(maybe_delta) => {
                    if let Some(delta) = maybe_delta {
                        full_text.push_str(&delta);
                        on_delta(delta)?;
                    }
                    stopped = true;
                    break;
                }
            }
        }

        if stopped {
            break;
        }
    }

    if !stopped && !line_buf.is_empty() {
        while line_buf.last().is_some_and(|&b| b == b'\r' || b == b'\n') {
            line_buf.pop();
        }
        let tail_str = std::str::from_utf8(&line_buf).map_err(|e| {
            AppError::ParseError(format!("AI stream emitted invalid UTF-8: {e}"))
        })?;
        match process_stream_line(provider, tail_str)? {
            LineAction::Continue(Some(delta)) | LineAction::Stop(Some(delta)) => {
                full_text.push_str(&delta);
                on_delta(delta)?;
            }
            LineAction::Continue(None) | LineAction::Stop(None) => {}
        }
    }

    Ok(full_text)
}

pub async fn complete_text(
    provider: AiProvider,
    endpoint_url: &str,
    model: &str,
    api_key: Option<&str>,
    local_only_lock: bool,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, AppError> {
    let base_url = validate_endpoint_for_local_lock(endpoint_url, local_only_lock)?;
    let clean_model = validate_model_name(model)?;
    ensure_api_key_if_required(provider, &base_url, api_key)?;

    let target_url = build_provider_url(provider, &base_url, &clean_model, false)?;
    validate_endpoint_for_local_lock(target_url.as_str(), local_only_lock)?;

    let client = build_http_client(local_only_lock)?;
    let body = build_request_body(provider, &clean_model, system_prompt, user_prompt, false);

    let resp = send_provider_request(&client, provider, target_url, api_key, body)
        .send()
        .await
        .map_err(|e| sanitize_reqwest_error(&e))?;

    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| sanitize_reqwest_error(&e))?;
    if !status.is_success() {
        return Err(AppError::AiError(extract_error_message_from_body(
            status, &bytes,
        )));
    }

    let text = std::str::from_utf8(&bytes)
        .map_err(|e| AppError::ParseError(format!("AI response contained invalid UTF-8: {e}")))?;
    let trimmed = text.trim();

    if trimmed.starts_with("data:") {
        let mut collected = String::new();
        for line in trimmed.lines() {
            match process_stream_line(provider, line)? {
                LineAction::Continue(Some(delta)) => collected.push_str(&delta),
                LineAction::Continue(None) => {}
                LineAction::Stop(maybe_delta) => {
                    if let Some(delta) = maybe_delta {
                        collected.push_str(&delta);
                    }
                    break;
                }
            }
        }
        return Ok(collected);
    }

    let val: Value = serde_json::from_str(trimmed)
        .map_err(|e| AppError::ParseError(format!("Invalid JSON response from AI: {e}")))?;
    match provider {
        AiProvider::Gemini => Ok(extract_gemini_text(&val)?.unwrap_or_default()),
        AiProvider::OpenAi => Ok(extract_openai_text(&val)?.unwrap_or_default()),
        AiProvider::Ollama => {
            let (out, _) = extract_ollama_chunk(&val)?;
            Ok(out.unwrap_or_default())
        }
    }
}

fn strip_leading_fence_lang(after_open: &str) -> &str {
    let after_ws = after_open.trim_start_matches([' ', '\t']);
    let tag_len = after_ws
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .unwrap_or(after_ws.len());
    if tag_len > 0 {
        let rest = &after_ws[tag_len..];
        if rest.is_empty() || rest.starts_with([' ', '\t', '\r', '\n', '[', '{']) {
            return rest;
        }
    }
    after_ws
}

fn strip_markdown_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.is_empty() || serde_json::from_str::<Value>(trimmed).is_ok() {
        return trimmed;
    }

    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        return trimmed;
    }

    let Some(fence_start) = trimmed.find("```") else {
        return trimmed;
    };

    let after_open = &trimmed[fence_start + 3..];
    let body = match after_open.find('\n') {
        Some(nl_idx) => {
            let first_line = &after_open[..nl_idx];
            if first_line.contains('[') || first_line.contains('{') {
                strip_leading_fence_lang(after_open)
            } else {
                &after_open[nl_idx + 1..]
            }
        }
        None => strip_leading_fence_lang(after_open),
    };

    if let Some(close_idx) = body.rfind("```") {
        let candidate = body[..close_idx].trim();
        if serde_json::from_str::<Value>(candidate).is_ok() {
            return candidate;
        }
        let whole_body = body.trim();
        if serde_json::from_str::<Value>(whole_body).is_ok() {
            return whole_body;
        }
        return candidate;
    }

    body.trim()
}

#[derive(Debug, Deserialize)]
struct RawTier2Item {
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default, rename = "dueDate", alias = "due_date")]
    due_date: Option<String>,
    #[serde(default, rename = "reminderAt", alias = "reminder_at")]
    reminder_at: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default, rename = "targetFolder", alias = "target_folder")]
    target_folder: Option<String>,
}

fn normalize_due_date(raw: Option<String>, now_local: DateTime<Local>) -> Option<String> {
    let s = raw?.trim().to_string();
    if s.is_empty() {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    let today = now_local.date_naive();
    if matches!(lower.as_str(), "today" | "hari ini") {
        return Some(today.format("%Y-%m-%d").to_string());
    }
    if matches!(lower.as_str(), "tomorrow" | "besok") {
        return today
            .checked_add_days(Days::new(1))
            .map(|d| d.format("%Y-%m-%d").to_string());
    }
    if lower == "lusa" {
        return today
            .checked_add_days(Days::new(2))
            .map(|d| d.format("%Y-%m-%d").to_string());
    }
    if let Some(prefix) = s.get(..10) {
        if let Ok(d) = NaiveDate::parse_from_str(prefix, "%Y-%m-%d") {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }
    Some(s)
}

fn normalize_reminder_at(raw: Option<String>, now_local: DateTime<Local>) -> Option<String> {
    let s = raw?.trim().to_string();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(&s) {
        return Some(
            dt.with_timezone(&Utc)
                .to_rfc3339_opts(SecondsFormat::Secs, true),
        );
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&s, fmt) {
            let tz = now_local.timezone();
            let local_dt = tz
                .from_local_datetime(&ndt)
                .earliest()
                .or_else(|| tz.from_local_datetime(&ndt).latest());
            let utc_dt = match local_dt {
                Some(dt) => dt.with_timezone(&Utc),
                None => Utc.from_utc_datetime(&ndt),
            };
            return Some(utc_dt.to_rfc3339_opts(SecondsFormat::Secs, true));
        }
    }
    Some(s)
}

fn parse_tier2_priority(raw: Option<String>) -> Result<Option<Priority>, AppError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "none" || trimmed == "null" {
        return Ok(None);
    }
    match trimmed.as_str() {
        "high" => Ok(Some(Priority::High)),
        "medium" | "med" => Ok(Some(Priority::Medium)),
        "low" => Ok(Some(Priority::Low)),
        other => Err(AppError::ParseError(format!(
            "Invalid priority '{other}' in Tier-2 JSON item"
        ))),
    }
}

fn parse_tier2_kind(
    raw: Option<String>,
    has_reminder: bool,
) -> Result<SmartInputKind, AppError> {
    let Some(val) = raw else {
        return Ok(if has_reminder {
            SmartInputKind::Reminder
        } else {
            SmartInputKind::Task
        });
    };
    match val.trim().to_ascii_lowercase().as_str() {
        "task" => Ok(SmartInputKind::Task),
        "reminder" => Ok(SmartInputKind::Reminder),
        "note" => Ok(SmartInputKind::Note),
        other => Err(AppError::ParseError(format!(
            "Invalid kind '{other}' in Tier-2 JSON item"
        ))),
    }
}

/// Parses Tier-2 AI JSON output (with optional markdown code fences) into validated `SmartInputPreview` items.
pub fn parse_tier2_json_response(
    raw: &str,
    now_local: DateTime<Local>,
) -> Result<Vec<SmartInputPreview>, AppError> {
    let stripped = strip_markdown_code_fences(raw);
    if stripped.is_empty() {
        return Err(AppError::ParseError(
            "AI returned empty Tier-2 JSON payload".to_string(),
        ));
    }

    let root: Value = serde_json::from_str(stripped)
        .map_err(|e| AppError::ParseError(format!("Invalid Tier-2 AI JSON response: {e}")))?;

    let array_val = match root {
        Value::Array(arr) => arr,
        Value::Object(mut obj) => match obj.remove("items") {
            Some(Value::Array(arr)) => arr,
            _ => {
                return Err(AppError::ParseError(
                    "Tier-2 AI JSON object must contain an 'items' array".to_string(),
                ));
            }
        },
        _ => {
            return Err(AppError::ParseError(
                "Tier-2 AI JSON response must be a JSON array".to_string(),
            ));
        }
    };

    if array_val.is_empty() {
        return Err(AppError::ParseError(
            "Tier-2 AI JSON response contained zero items".to_string(),
        ));
    }

    let mut items = Vec::with_capacity(array_val.len());
    for entry in array_val {
        let raw_item: RawTier2Item = serde_json::from_value(entry)
            .map_err(|e| AppError::ParseError(format!("Invalid Tier-2 item schema: {e}")))?;

        let title = raw_item
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::ParseError("Tier-2 item is missing a non-empty 'title'".to_string())
            })?
            .to_string();

        let due_date = normalize_due_date(raw_item.due_date, now_local);
        let reminder_at = normalize_reminder_at(raw_item.reminder_at, now_local);
        let kind = parse_tier2_kind(raw_item.kind, reminder_at.is_some())?;
        let priority = parse_tier2_priority(raw_item.priority)?;

        let mut tags = Vec::new();
        let mut seen_tags = HashSet::new();
        for tag in raw_item.tags.unwrap_or_default() {
            let clean = tag.trim().trim_start_matches('#').trim();
            if !clean.is_empty() && seen_tags.insert(clean.to_ascii_lowercase()) {
                tags.push(clean.to_string());
            }
        }

        let default_folder = match kind {
            SmartInputKind::Note => "Inbox",
            SmartInputKind::Task | SmartInputKind::Reminder => "Tasks",
        };
        let target_folder = raw_item
            .target_folder
            .as_deref()
            .map(|s| s.trim().trim_matches('/'))
            .filter(|s| !s.is_empty())
            .unwrap_or(default_folder)
            .to_string();

        items.push(SmartInputPreview {
            kind,
            title,
            due_date,
            reminder_at,
            priority,
            recurrence: None,
            tags,
            target_folder,
        });
    }

    Ok(items)
}

pub fn build_inline_prompts(
    prompt: &str,
    selection: &str,
    note_context: Option<(&str, &str)>,
) -> (String, String) {
    let system_prompt = "\
You are an inline writing assistant inside Nyatat, a local-first Markdown note-taking app.\n\
Follow the user's instruction accurately in the same language as the prompt/text.\n\
Output ONLY the resulting Markdown text ready to insert or replace the selection.\n\
Do not wrap the whole reply in quotes or markdown fences unless the user asked for a code block.";

    let mut user_parts = Vec::new();
    user_parts.push(format!("Instruction:\n{}", prompt.trim()));
    if let Some((rel_path, excerpt)) = note_context {
        user_parts.push(format!("Note ({rel_path}) context:\n{excerpt}"));
    }
    if !selection.trim().is_empty() {
        user_parts.push(format!("Selected text:\n{selection}"));
    }
    (system_prompt.to_string(), user_parts.join("\n\n"))
}

pub fn build_ask_prompts(query: &str, context_notes: &[(&str, &str)]) -> (String, String) {
    let system_prompt = "\
You are Nyatat's workspace assistant.\n\
Answer concisely and accurately in the same language as the user's question (Indonesian or English).\n\
Ground your answer strictly in the provided workspace note excerpts, citing paths as [[rel_path]] when relevant.\n\
If the provided notes do not contain enough information, state clearly what is missing without inventing facts.";

    let mut user_parts = Vec::new();
    if context_notes.is_empty() {
        user_parts.push("Workspace note context: (none provided)".to_string());
    } else {
        let mut ctx = String::from("Workspace note context:\n");
        for (rel_path, content) in context_notes {
            ctx.push_str(&format!("\n--- Note: {rel_path} ---\n{content}\n"));
        }
        user_parts.push(ctx);
    }
    user_parts.push(format!("Question:\n{}", query.trim()));
    (system_prompt.to_string(), user_parts.join("\n\n"))
}

pub fn build_tier2_prompts(text: &str, now_local: DateTime<Local>) -> (String, String) {
    let now_iso = now_local.to_rfc3339_opts(SecondsFormat::Secs, true);
    let system_prompt = format!(
        "You split natural-language quick capture brain dumps (Indonesian and/or English) into structured items.\n\
Current local date/time: {now_iso}\n\
Return ONLY a valid JSON array (no markdown fences, no commentary) of objects with fields:\n\
- \"kind\": \"task\" | \"reminder\" | \"note\"\n\
- \"title\": concise capitalized string without hashtags, priority tokens, or folder prefixes\n\
- \"dueDate\": \"YYYY-MM-DD\" or null\n\
- \"reminderAt\": ISO-8601 UTC timestamp ending in \"Z\" (converted from local time above) or null\n\
- \"priority\": \"high\" | \"medium\" | \"low\" | null\n\
- \"tags\": array of lowercase tag strings without \"#\"\n\
- \"targetFolder\": \"Tasks\" (default for task/reminder), \"Inbox\" (default for note), \"Daily\", or explicit folder"
    );
    let user_prompt = format!("Input:\n{}", text.trim());
    (system_prompt, user_prompt)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;

    use chrono::{Local, TimeZone};
    use nyatat_core::error::AppError;
    use nyatat_core::models::{Priority, SmartInputKind};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    static AI_UNIT_SEQ: AtomicU64 = AtomicU64::new(1);

    struct BrokenKeyringStore {
        fallback: OsKeyringSecretStore,
    }

    impl BrokenKeyringStore {
        fn new(dir: &Path) -> Self {
            Self {
                fallback: OsKeyringSecretStore::new(dir),
            }
        }
    }

    impl SecretStore for BrokenKeyringStore {
        fn get_secret(&self, account: &str) -> Result<Option<String>, AppError> {
            let map = self.fallback.read_fallback_map()?;
            Ok(map
                .get(account)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()))
        }

        fn set_secret(&self, account: &str, value: &str) -> Result<(), AppError> {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return self.delete_secret(account);
            }
            let mut map = self.fallback.read_fallback_map()?;
            map.insert(account.to_string(), trimmed.to_string());
            self.fallback.write_fallback_map(&map)
        }

        fn delete_secret(&self, account: &str) -> Result<(), AppError> {
            self.fallback.remove_fallback_entry(account)
        }
    }

    #[derive(Default)]
    struct MemorySecretStore {
        inner: Mutex<HashMap<String, String>>,
    }

    impl SecretStore for MemorySecretStore {
        fn get_secret(&self, account: &str) -> Result<Option<String>, AppError> {
            Ok(self.inner.lock().unwrap().get(account).cloned())
        }

        fn set_secret(&self, account: &str, value: &str) -> Result<(), AppError> {
            self.inner
                .lock()
                .unwrap()
                .insert(account.to_string(), value.to_string());
            Ok(())
        }

        fn delete_secret(&self, account: &str) -> Result<(), AppError> {
            self.inner.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[test]
    fn test_local_only_lock_blocks_spoofed_and_external_urls() {
        assert!(validate_endpoint_for_local_lock("http://localhost:11434/api/chat", true).is_ok());
        assert!(validate_endpoint_for_local_lock("http://127.0.0.1:8080", true).is_ok());
        assert!(validate_endpoint_for_local_lock("http://[::1]:11434", true).is_ok());
        assert!(validate_endpoint_for_local_lock("http://LOCALHOST:11434", true).is_ok());

        for blocked in [
            "http://localhost.evil.com",
            "http://localhost.evil.com/v1",
            "http://127.0.0.1@evil.com",
            "http://127.0.0.1@attacker.com/v1",
            "https://generativelanguage.googleapis.com",
            "https://evil.com/?next=localhost",
            "http://0.0.0.0:11434",
            "http://[::ffff:127.0.0.1]:11434",
            "file:///etc/passwd",
        ] {
            let err = validate_endpoint_for_local_lock(blocked, true)
                .expect_err(&format!("Expected NetworkBlocked for {blocked}"));
            assert!(
                matches!(err, AppError::NetworkBlocked(_)),
                "Expected NetworkBlocked for {blocked}, got {err:?}"
            );
        }

        // Unlocked allows external HTTPS, still rejects embedded userinfo
        assert!(
            validate_endpoint_for_local_lock("https://generativelanguage.googleapis.com", false)
                .is_ok()
        );
        assert!(validate_endpoint_for_local_lock("http://127.0.0.1@evil.com", false).is_err());
    }

    #[test]
    fn test_parse_tier2_json_strips_markdown_fences_and_rejects_malformed() {
        let now = Local.with_ymd_and_hms(2026, 12, 7, 10, 0, 0).unwrap();

        let fenced = r##"```json
[
  {
    "kind": "reminder",
    "title": "Bayar kos",
    "dueDate": "2026-12-08",
    "reminderAt": "2026-12-08T02:00:00Z",
    "priority": "high",
    "tags": ["#keuangan", "bulanan"]
  },
  {
    "kind": "note",
    "title": "Ide arsitektur sinkronisasi",
    "due_date": null,
    "reminder_at": null,
    "priority": null,
    "tags": ["design"]
  }
]
```"##;

        let items = parse_tier2_json_response(fenced, now).unwrap();
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].kind, SmartInputKind::Reminder);
        assert_eq!(items[0].title, "Bayar kos");
        assert_eq!(items[0].due_date.as_deref(), Some("2026-12-08"));
        assert_eq!(items[0].reminder_at.as_deref(), Some("2026-12-08T02:00:00Z"));
        assert_eq!(items[0].priority, Some(Priority::High));
        assert_eq!(items[0].tags, vec!["keuangan", "bulanan"]);
        assert_eq!(items[0].target_folder, "Tasks");

        assert_eq!(items[1].kind, SmartInputKind::Note);
        assert_eq!(items[1].title, "Ide arsitektur sinkronisasi");
        assert_eq!(items[1].target_folder, "Inbox");

        // Also accepts { "items": [...] } wrapper with plain ``` fence, preamble, and trailing prose
        let wrapped = r#"Here is the parsed JSON:
```
{"items": [{"kind": "task", "title": "Review PR", "target_folder": "Work"}]}
```
Hope this helps!"#;
        let wrapped_items = parse_tier2_json_response(wrapped, now).unwrap();
        assert_eq!(wrapped_items.len(), 1);
        assert_eq!(wrapped_items[0].target_folder, "Work");

        for invalid in [
            "```json\n[{bad json}]\n```",
            "not json at all",
            "[]",
            r#"{"items": []}"#,
            r#"[{"kind":"task","title":"   "}]"#,
            r#"[{"kind":"unknown","title":"Valid title"}]"#,
            r#"[{"kind":"task","title":"Valid","priority":"urgent"}]"#,
        ] {
            let err = parse_tier2_json_response(invalid, now)
                .expect_err(&format!("Expected ParseError for {invalid}"));
            assert!(
                matches!(err, AppError::ParseError(_)),
                "Expected ParseError for {invalid}, got {err:?}"
            );
        }
    }

    #[test]
    fn test_parse_tier2_json_handles_multibyte_utf8_due_date_without_panic() {
        let now = Local.with_ymd_and_hms(2026, 12, 7, 10, 0, 0).unwrap();
        let payload = r#"[
  {"kind": "task", "title": "En-dash date", "dueDate": "2026–12–08"},
  {"kind": "task", "title": "Emoji mid-date", "dueDate": "2026-12-📅08"},
  {"kind": "task", "title": "Leading emoji", "dueDate": "📅2026-12-08"}
]"#;

        let items = parse_tier2_json_response(payload, now).unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].due_date.as_deref(), Some("2026–12–08"));
        assert_eq!(items[1].due_date.as_deref(), Some("2026-12-📅08"));
        assert_eq!(items[2].due_date.as_deref(), Some("📅2026-12-08"));
    }

    #[test]
    fn test_strip_markdown_code_fences_preserves_inner_backticks_and_strips_single_line() {
        let now = Local.with_ymd_and_hms(2026, 12, 7, 10, 0, 0).unwrap();

        // 1. Pretty-printed raw JSON whose title contains ``` must not be truncated
        let pretty_with_backticks = r#"[
  {
    "kind": "note",
    "title": "Document ```rust\nfn main() {}\n``` snippet",
    "dueDate": null,
    "reminderAt": null,
    "priority": null,
    "tags": ["docs"]
  }
]"#;
        let pretty_items = parse_tier2_json_response(pretty_with_backticks, now).unwrap();
        assert_eq!(pretty_items.len(), 1);
        assert_eq!(pretty_items[0].kind, SmartInputKind::Note);
        assert_eq!(
            pretty_items[0].title,
            "Document ```rust\nfn main() {}\n``` snippet"
        );

        // 2. Single-line fenced JSON variants
        for single_line in [
            r#"```json [{"kind":"task","title":"A"}]```"#,
            r#"```[{"kind":"task","title":"A"}]```"#,
            r#"```json[{"kind":"task","title":"A"}]```"#,
        ] {
            let items = parse_tier2_json_response(single_line, now).unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].kind, SmartInputKind::Task);
            assert_eq!(items[0].title, "A");
        }

        // 3. Fenced JSON whose title ALSO contains ```
        let fenced_with_inner_backticks = r#"```json
[
  {
    "kind": "note",
    "title": "Use ```markdown``` fence"
  }
]
```"#;
        let fenced_items = parse_tier2_json_response(fenced_with_inner_backticks, now).unwrap();
        assert_eq!(fenced_items.len(), 1);
        assert_eq!(fenced_items[0].title, "Use ```markdown``` fence");
    }

    #[test]
    fn test_ai_dto_serialization_and_fallback_secrets_store() {
        assert_eq!(
            serde_json::to_value(AiProvider::Gemini).unwrap(),
            json!("gemini")
        );
        assert_eq!(
            serde_json::to_value(AiProvider::OpenAi).unwrap(),
            json!("openai")
        );
        assert_eq!(
            serde_json::to_value(AiProvider::Ollama).unwrap(),
            json!("ollama")
        );

        let done = AiStreamEvent::Done {
            full_text: "hello world".to_string(),
        };
        assert_eq!(
            serde_json::to_value(&done).unwrap(),
            json!({ "event": "done", "data": { "fullText": "hello world" } })
        );

        let delta = AiStreamEvent::Delta {
            text: "hello".to_string(),
        };
        assert_eq!(
            serde_json::to_value(&delta).unwrap(),
            json!({ "event": "delta", "data": { "text": "hello" } })
        );

        let seq = AI_UNIT_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("nyatat-sec-test-{}-{seq}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = BrokenKeyringStore::new(&dir);

        assert_eq!(store.get_secret("ai-api-key-openai").unwrap(), None);
        store
            .set_secret("ai-api-key-openai", "sk-test-secret-123")
            .unwrap();
        assert!(dir.join("secrets.json").is_file());
        assert_eq!(
            store.get_secret("ai-api-key-openai").unwrap().as_deref(),
            Some("sk-test-secret-123")
        );
        store.delete_secret("ai-api-key-openai").unwrap();
        assert_eq!(store.get_secret("ai-api-key-openai").unwrap(), None);
        assert!(!dir.join("secrets.json").exists());

        let mem = MemorySecretStore::default();
        mem.set_secret("k", "v").unwrap();
        assert_eq!(mem.get_secret("k").unwrap().as_deref(), Some("v"));
        mem.delete_secret("k").unwrap();

        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn spawn_mock_http_server(raw_response: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream.write_all(raw_response.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    #[tokio::test]
    async fn test_provider_streaming_sse_and_ollama_ndjson() {
        // 1. Ollama NDJSON streaming
        let ollama_body = concat!(
            "{\"message\":{\"content\":\"Halo \"},\"done\":false}\n",
            "{\"message\":{\"content\":\"dunia\"},\"done\":true}\n"
        );
        let ollama_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            ollama_body.len(),
            ollama_body
        );
        let ollama_url = spawn_mock_http_server(ollama_resp).await;
        let mut chunks = Vec::new();
        let full = stream_completion(
            AiProvider::Ollama,
            &ollama_url,
            "llama3.2",
            None,
            true,
            "sys",
            "usr",
            |c| {
                chunks.push(c);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(chunks, vec!["Halo ", "dunia"]);
        assert_eq!(full, "Halo dunia");

        // 2. OpenAI SSE streaming
        let openai_body = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hi \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"there\"}}]}\n\n",
            "data: [DONE]\n\n"
        );
        let openai_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            openai_body.len(),
            openai_body
        );
        let openai_url = spawn_mock_http_server(openai_resp).await;
        let mut oa_chunks = Vec::new();
        let oa_full = stream_completion(
            AiProvider::OpenAi,
            &openai_url,
            "gpt-4o-mini",
            Some("sk-local"),
            true,
            "sys",
            "usr",
            |c| {
                oa_chunks.push(c);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(oa_chunks, vec!["Hi ", "there"]);
        assert_eq!(oa_full, "Hi there");

        // 3. Gemini SSE streaming (skips thinking part)
        let gemini_body = concat!(
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"thinking...\",\"thought\":true},{\"text\":\"Result \"}]}}]}\n\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"OK\"}]}}]}\n\n"
        );
        let gemini_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            gemini_body.len(),
            gemini_body
        );
        let gemini_url = spawn_mock_http_server(gemini_resp).await;
        let mut g_chunks = Vec::new();
        let g_full = stream_completion(
            AiProvider::Gemini,
            &gemini_url,
            "gemini-2.5-flash",
            Some("g-key"),
            true,
            "sys",
            "usr",
            |c| {
                g_chunks.push(c);
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(g_chunks, vec!["Result ", "OK"]);
        assert_eq!(g_full, "Result OK");
    }
}
