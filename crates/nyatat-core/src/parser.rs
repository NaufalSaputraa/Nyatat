use std::collections::HashSet;
use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::models::Priority;

/// A flattened frontmatter property extracted for SQLite indexing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedProperty {
    pub key: String,
    pub value: String,
    pub prop_type: String,
}

/// An inline markdown checklist task (`- [ ] ...` or `- [x] ...`) outside fenced code blocks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedInlineTask {
    /// 0-based line index in the full LF-normalized note (including frontmatter lines).
    pub line_index: usize,
    pub raw_text: String,
    pub title: String,
    pub is_done: bool,
    pub due_date: Option<String>,
    pub reminder_at: Option<String>,
    pub priority: Option<Priority>,
    pub tags: Vec<String>,
}

/// A `[[Wiki-link]]` extracted from markdown body outside code blocks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedLink {
    pub target_raw: String,
    pub link_type: String,
    pub heading_anchor: Option<String>,
    pub alias: Option<String>,
    pub context_line: String,
}

/// Result of parsing an LF-normalized Markdown note.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedNote {
    /// Exact raw frontmatter block (`---\n...\n---\n`) if delimiters were present, preserved verbatim.
    pub raw_frontmatter: Option<String>,
    pub frontmatter: serde_json::Map<String, serde_json::Value>,
    pub has_frontmatter: bool,
    pub body_markdown: String,
    pub plain_text: String,
    pub title: String,
    pub icon: Option<String>,
    pub is_pinned: bool,
    pub properties: Vec<ParsedProperty>,
    pub tasks: Vec<ParsedInlineTask>,
    pub links: Vec<ParsedLink>,
}

fn due_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"@due\((\d{4}-\d{2}-\d{2})\)").expect("valid due regex"))
}

fn remind_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"@remind\(([^)\s]+)\)").expect("valid remind regex"))
}

fn priority_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|\s)(!high|!medium|!low)(?:\s|$)").expect("valid priority regex")
    })
}

fn tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:^|\s)#([A-Za-z0-9_\-/]+)").expect("valid tag regex"))
}

fn md_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[([^\]]*)\]\([^)]+\)").expect("valid markdown link regex"))
}

fn html_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)</?(?:details|summary)(?:\s[^>]*)?>").expect("valid toggle tag regex")
    })
}

pub(crate) struct FrontmatterSplit<'a> {
    pub(crate) raw_frontmatter: Option<&'a str>,
    pub(crate) inner_yaml: Option<&'a str>,
    pub(crate) body_markdown: &'a str,
    pub(crate) body_start_line: usize,
}

pub(crate) fn split_frontmatter(normalized_lf: &str) -> FrontmatterSplit<'_> {
    if !normalized_lf.starts_with("---\n") {
        return FrontmatterSplit {
            raw_frontmatter: None,
            inner_yaml: None,
            body_markdown: normalized_lf,
            body_start_line: 0,
        };
    }

    let bytes = normalized_lf.as_bytes();
    let mut pos = 4; // right after "---\n"
    let mut line_idx = 1usize;

    while pos <= bytes.len() {
        let line_start = pos;
        let line_end = match normalized_lf[pos..].find('\n') {
            Some(rel_nl) => pos + rel_nl,
            None => bytes.len(),
        };
        let line = &normalized_lf[line_start..line_end];

        if line == "---" {
            let fm_end = if line_end < bytes.len() && bytes[line_end] == b'\n' {
                line_end + 1
            } else {
                line_end
            };
            return FrontmatterSplit {
                raw_frontmatter: Some(&normalized_lf[..fm_end]),
                inner_yaml: Some(&normalized_lf[4..line_start]),
                body_markdown: &normalized_lf[fm_end..],
                body_start_line: line_idx + 1,
            };
        }

        if line_end == bytes.len() {
            break;
        }
        pos = line_end + 1;
        line_idx += 1;
    }

    FrontmatterSplit {
        raw_frontmatter: None,
        inner_yaml: None,
        body_markdown: normalized_lf,
        body_start_line: 0,
    }
}

fn yaml_key_to_string(key: &serde_yaml_ng::Value) -> Option<String> {
    match key {
        serde_yaml_ng::Value::String(s) => Some(s.clone()),
        serde_yaml_ng::Value::Bool(b) => Some(b.to_string()),
        serde_yaml_ng::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn yaml_value_to_json(val: serde_yaml_ng::Value) -> serde_json::Value {
    match val {
        serde_yaml_ng::Value::Null => serde_json::Value::Null,
        serde_yaml_ng::Value::Bool(b) => serde_json::Value::Bool(b),
        serde_yaml_ng::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                serde_json::Value::Number(i.into())
            } else if let Some(u) = n.as_u64() {
                serde_json::Value::Number(u.into())
            } else if let Some(f) = n.as_f64() {
                serde_json::Number::from_f64(f)
                    .map(serde_json::Value::Number)
                    .unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            }
        }
        serde_yaml_ng::Value::String(s) => serde_json::Value::String(s),
        serde_yaml_ng::Value::Sequence(seq) => {
            serde_json::Value::Array(seq.into_iter().map(yaml_value_to_json).collect())
        }
        serde_yaml_ng::Value::Mapping(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if let Some(ks) = yaml_key_to_string(&k) {
                    out.insert(ks, yaml_value_to_json(v));
                }
            }
            serde_json::Value::Object(out)
        }
        serde_yaml_ng::Value::Tagged(tagged) => yaml_value_to_json(tagged.value),
    }
}

fn json_value_to_yaml(val: &serde_json::Value) -> Result<serde_yaml_ng::Value, AppError> {
    match val {
        serde_json::Value::Null => Ok(serde_yaml_ng::Value::Null),
        serde_json::Value::Bool(b) => Ok(serde_yaml_ng::Value::Bool(*b)),
        serde_json::Value::Number(n) => serde_yaml_ng::to_value(n)
            .map_err(|e| AppError::ParseError(format!("Failed to convert number to YAML: {e}"))),
        serde_json::Value::String(s) => Ok(serde_yaml_ng::Value::String(s.clone())),
        serde_json::Value::Array(arr) => {
            let seq = arr
                .iter()
                .map(json_value_to_yaml)
                .collect::<Result<Vec<_>, _>>()?;
            Ok(serde_yaml_ng::Value::Sequence(seq))
        }
        serde_json::Value::Object(obj) => {
            let mut map = serde_yaml_ng::Mapping::new();
            for (k, v) in obj {
                map.insert(
                    serde_yaml_ng::Value::String(k.clone()),
                    json_value_to_yaml(v)?,
                );
            }
            Ok(serde_yaml_ng::Value::Mapping(map))
        }
    }
}

fn parse_yaml_frontmatter(inner_yaml: &str) -> (serde_json::Map<String, serde_json::Value>, bool) {
    if inner_yaml.trim().is_empty() {
        return (serde_json::Map::new(), false);
    }
    match serde_yaml_ng::from_str::<serde_yaml_ng::Value>(inner_yaml) {
        Ok(serde_yaml_ng::Value::Mapping(map)) => {
            let mut json_map = serde_json::Map::new();
            for (k, v) in map {
                if let Some(ks) = yaml_key_to_string(&k) {
                    json_map.insert(ks, yaml_value_to_json(v));
                }
            }
            let has_fm = !json_map.is_empty();
            (json_map, has_fm)
        }
        // Empty/comments-only or malformed YAML degrades gracefully without panicking.
        _ => (serde_json::Map::new(), false),
    }
}

fn extract_properties(frontmatter: &serde_json::Map<String, serde_json::Value>) -> Vec<ParsedProperty> {
    let mut props = Vec::new();
    let mut seen = HashSet::new();

    for (key, val) in frontmatter {
        match val {
            serde_json::Value::Null => {}
            serde_json::Value::String(s) => {
                if seen.insert((key.clone(), s.clone())) {
                    props.push(ParsedProperty {
                        key: key.clone(),
                        value: s.clone(),
                        prop_type: "string".to_string(),
                    });
                }
            }
            serde_json::Value::Number(n) => {
                let s = n.to_string();
                if seen.insert((key.clone(), s.clone())) {
                    props.push(ParsedProperty {
                        key: key.clone(),
                        value: s,
                        prop_type: "number".to_string(),
                    });
                }
            }
            serde_json::Value::Bool(b) => {
                let s = b.to_string();
                if seen.insert((key.clone(), s.clone())) {
                    props.push(ParsedProperty {
                        key: key.clone(),
                        value: s,
                        prop_type: "boolean".to_string(),
                    });
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    let s = match item {
                        serde_json::Value::Null => continue,
                        serde_json::Value::String(s) => s.clone(),
                        serde_json::Value::Number(n) => n.to_string(),
                        serde_json::Value::Bool(b) => b.to_string(),
                        other => serde_json::to_string(other).unwrap_or_default(),
                    };
                    if seen.insert((key.clone(), s.clone())) {
                        props.push(ParsedProperty {
                            key: key.clone(),
                            value: s,
                            prop_type: "array".to_string(),
                        });
                    }
                }
            }
            serde_json::Value::Object(_) => {
                let s = serde_json::to_string(val).unwrap_or_default();
                if seen.insert((key.clone(), s.clone())) {
                    props.push(ParsedProperty {
                        key: key.clone(),
                        value: s,
                        prop_type: "object".to_string(),
                    });
                }
            }
        }
    }

    props
}

#[derive(Default)]
pub(crate) struct FenceTracker {
    active: Option<(char, usize)>,
}

impl FenceTracker {
    /// Updates fence state for `line` and returns `true` if `line` is a fence delimiter
    /// or lies inside a fenced code block.
    pub(crate) fn process_line(&mut self, line: &str) -> bool {
        let trimmed = line.trim_start();
        if let Some((fc, flen)) = self.active {
            let run = trimmed.chars().take_while(|&c| c == fc).count();
            if run >= flen {
                let after = &trimmed[fc.len_utf8() * run..];
                if after.trim().is_empty() {
                    self.active = None;
                    return true;
                }
            }
            return true;
        }

        let Some(first) = trimmed.chars().next() else {
            return false;
        };
        if matches!(first, '`' | '~') {
            let run = trimmed.chars().take_while(|&c| c == first).count();
            if run >= 3 {
                let info = &trimmed[first.len_utf8() * run..];
                // CommonMark: backtick fence info string cannot contain backticks,
                // so single-line inline spans like ```[[A]]``` stay inline.
                if first == '`' && info.contains('`') {
                    return false;
                }
                self.active = Some((first, run));
                return true;
            }
        }
        false
    }
}

/// Returns byte ranges in `line` that lie outside inline backtick code spans.
pub(crate) fn non_code_ranges(line: &str) -> Vec<(usize, usize)> {
    let bytes = line.as_bytes();
    let mut ranges = Vec::new();
    let mut seg_start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run_start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - run_start;

            // Search for matching closing backtick run of exact length `tick_len`
            let mut j = i;
            let mut found_close = None;
            while j < bytes.len() {
                if bytes[j] == b'`' {
                    let close_start = j;
                    while j < bytes.len() && bytes[j] == b'`' {
                        j += 1;
                    }
                    if j - close_start == tick_len {
                        found_close = Some(j);
                        break;
                    }
                } else {
                    j += 1;
                }
            }

            if let Some(close_end) = found_close {
                if seg_start < run_start {
                    ranges.push((seg_start, run_start));
                }
                i = close_end;
                seg_start = close_end;
            }
        } else {
            i += 1;
        }
    }

    if seg_start < bytes.len() {
        ranges.push((seg_start, bytes.len()));
    }
    ranges
}

pub(crate) fn extract_inline_task_display(raw_text: &str) -> (String, Vec<String>) {
    let mut tags = Vec::new();
    let mut seen_tags = HashSet::new();
    for cap in tag_regex().captures_iter(raw_text) {
        if let Some(m) = cap.get(1) {
            let tag = m.as_str().to_string();
            if seen_tags.insert(tag.to_ascii_lowercase()) {
                tags.push(tag);
            }
        }
    }

    // Strip serialized metadata tokens from human-readable title while keeping prose & tags.
    let without_due = due_regex().replace_all(raw_text, " ");
    let without_remind = remind_regex().replace_all(&without_due, " ");
    let without_prio = priority_regex().replace_all(&without_remind, " ");
    let clean_title = without_prio
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    (clean_title, tags)
}

fn parse_inline_task_line(line: &str, line_index: usize) -> Option<ParsedInlineTask> {
    let trimmed = line.trim_start();
    let (is_done, after_box) = if let Some(rest) = trimmed.strip_prefix("- [ ] ") {
        (false, rest)
    } else {
        let rest = trimmed
            .strip_prefix("- [x] ")
            .or_else(|| trimmed.strip_prefix("- [X] "))?;
        (true, rest)
    };

    let raw_text = after_box.trim_end().to_string();
    let due_date = due_regex()
        .captures(&raw_text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());
    let reminder_at = remind_regex()
        .captures(&raw_text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());

    let mut priority = None;
    for cap in priority_regex().captures_iter(&raw_text) {
        if let Some(m) = cap.get(1) {
            priority = match m.as_str().to_ascii_lowercase().as_str() {
                "!high" => Some(Priority::High),
                "!medium" => Some(Priority::Medium),
                "!low" => Some(Priority::Low),
                _ => priority,
            };
        }
    }

    let (clean_title, tags) = extract_inline_task_display(&raw_text);

    Some(ParsedInlineTask {
        line_index,
        raw_text,
        title: clean_title,
        is_done,
        due_date,
        reminder_at,
        priority,
        tags,
    })
}

fn parse_wikilink_inner(inner: &str) -> Option<(String, Option<String>, Option<String>)> {
    let trimmed = inner.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some((before_pipe, after_pipe)) = trimmed.split_once('|') {
        if let Some((target, heading)) = before_pipe.split_once('#') {
            let target_t = target.trim();
            if target_t.is_empty() {
                return None;
            }
            let heading_t = heading.trim();
            let alias_t = after_pipe.trim();
            return Some((
                target_t.to_string(),
                (!heading_t.is_empty()).then(|| heading_t.to_string()),
                (!alias_t.is_empty()).then(|| alias_t.to_string()),
            ));
        }

        let target_t = before_pipe.trim();
        if target_t.is_empty() {
            return None;
        }
        if let Some((alias, heading)) = after_pipe.split_once('#') {
            let alias_t = alias.trim();
            let heading_t = heading.trim();
            return Some((
                target_t.to_string(),
                (!heading_t.is_empty()).then(|| heading_t.to_string()),
                (!alias_t.is_empty()).then(|| alias_t.to_string()),
            ));
        }
        let alias_t = after_pipe.trim();
        return Some((
            target_t.to_string(),
            None,
            (!alias_t.is_empty()).then(|| alias_t.to_string()),
        ));
    }

    if let Some((target, heading)) = trimmed.split_once('#') {
        let target_t = target.trim();
        if target_t.is_empty() {
            return None;
        }
        let heading_t = heading.trim();
        return Some((
            target_t.to_string(),
            (!heading_t.is_empty()).then(|| heading_t.to_string()),
            None,
        ));
    }

    Some((trimmed.to_string(), None, None))
}

fn extract_wikilinks_in_line(line: &str, out: &mut Vec<ParsedLink>) {
    let context_line = line.trim().to_string();
    for (start, end) in non_code_ranges(line) {
        let slice = &line[start..end];
        let mut cursor = 0usize;
        while let Some(open_rel) = slice[cursor..].find("[[") {
            let inner_start = cursor + open_rel + 2;
            let Some(close_rel) = slice[inner_start..].find("]]") else {
                break;
            };
            let inner_end = inner_start + close_rel;
            let inner = &slice[inner_start..inner_end];
            if !inner.contains("[[") {
                if let Some((target_raw, heading_anchor, alias)) = parse_wikilink_inner(inner) {
                    out.push(ParsedLink {
                        target_raw,
                        link_type: "wikilink".to_string(),
                        heading_anchor,
                        alias,
                        context_line: context_line.clone(),
                    });
                }
            }
            cursor = inner_end + 2;
        }
    }
}

fn strip_markdown_line_for_plain_text(line: &str, in_fence: bool) -> String {
    if in_fence {
        return line.trim().to_string();
    }

    let mut s = line.trim_start();
    // Strip ATX heading markers (`# `, `## `, etc.)
    let hashes = s.bytes().take_while(|&b| b == b'#').count();
    if hashes > 0 && hashes <= 6 && s.as_bytes().get(hashes) == Some(&b' ') {
        s = s[hashes + 1..].trim_start();
    }
    // Strip blockquote marker
    while let Some(rest) = s.strip_prefix("> ") {
        s = rest.trim_start();
    }
    // Strip task or bullet prefix
    if let Some(rest) = s
        .strip_prefix("- [ ] ")
        .or_else(|| s.strip_prefix("- [x] "))
        .or_else(|| s.strip_prefix("- [X] "))
        .or_else(|| s.strip_prefix("- "))
        .or_else(|| s.strip_prefix("* "))
        .or_else(|| s.strip_prefix("+ "))
    {
        s = rest;
    }

    // Replace [label](url) / ![alt](url) -> label/alt
    let replaced_links = md_link_regex().replace_all(s, "$1");
    // Replace [[Target|Alias]] or [[Target#H]] -> Alias or Target
    let mut out = String::with_capacity(replaced_links.len());
    let mut cursor = 0usize;
    while let Some(open_rel) = replaced_links[cursor..].find("[[") {
        let open_abs = cursor + open_rel;
        out.push_str(&replaced_links[cursor..open_abs]);
        if let Some(close_rel) = replaced_links[open_abs + 2..].find("]]") {
            let inner = &replaced_links[open_abs + 2..open_abs + 2 + close_rel];
            if let Some((target, _heading, alias)) = parse_wikilink_inner(inner) {
                out.push_str(alias.as_deref().unwrap_or(&target));
            }
            cursor = open_abs + 2 + close_rel + 2;
        } else {
            out.push_str("[[");
            cursor = open_abs + 2;
        }
    }
    out.push_str(&replaced_links[cursor..]);

    // Strip simple HTML tags (e.g. <details>, <summary>, </summary>) so FTS5 snippets stay clean
    let no_html = html_tag_regex().replace_all(&out, "");

    no_html
        .replace("**", "")
        .replace("__", "")
        .replace("~~", "")
        .replace('`', "")
        .trim()
        .to_string()
}

fn fallback_title_from_rel_path(rel_path: &str) -> String {
    Path::new(rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled")
        .to_string()
}

/// Parses an LF-normalized markdown note into frontmatter, properties, inline tasks,
/// wikilinks, and searchable plain text while preserving raw frontmatter verbatim.
pub fn parse_note_content(rel_path: &str, normalized_lf: &str) -> ParsedNote {
    let split = split_frontmatter(normalized_lf);
    let (frontmatter, has_frontmatter) = match split.inner_yaml {
        Some(inner) => parse_yaml_frontmatter(inner),
        None => (serde_json::Map::new(), false),
    };

    let title = frontmatter
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| fallback_title_from_rel_path(rel_path));

    let icon = frontmatter
        .get("icon")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let is_pinned = frontmatter
        .get("pinned")
        .or_else(|| frontmatter.get("is_pinned"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let properties = extract_properties(&frontmatter);

    let mut tasks = Vec::new();
    let mut links = Vec::new();
    let mut plain_lines = Vec::new();
    let mut fence = FenceTracker::default();

    for (line_index, line) in normalized_lf.split('\n').enumerate() {
        if line_index < split.body_start_line {
            continue;
        }
        let in_fence = fence.process_line(line);
        if !in_fence {
            if let Some(task) = parse_inline_task_line(line, line_index) {
                tasks.push(task);
            }
            extract_wikilinks_in_line(line, &mut links);
        }
        let plain = strip_markdown_line_for_plain_text(line, in_fence);
        if !plain.is_empty() {
            plain_lines.push(plain);
        }
    }

    ParsedNote {
        raw_frontmatter: split.raw_frontmatter.map(str::to_string),
        frontmatter,
        has_frontmatter,
        body_markdown: split.body_markdown.to_string(),
        plain_text: plain_lines.join("\n"),
        title,
        icon,
        is_pinned,
        properties,
        tasks,
        links,
    }
}

/// Re-attaches `existing_raw_frontmatter` verbatim to `new_body_markdown`.
/// When `existing_raw_frontmatter` is `None`, never injects `---` delimiters.
pub fn stitch_doc_save(existing_raw_frontmatter: Option<&str>, new_body_markdown: &str) -> String {
    let Some(raw) = existing_raw_frontmatter else {
        return new_body_markdown.to_string();
    };
    if raw.ends_with('\n') || new_body_markdown.is_empty() {
        format!("{raw}{new_body_markdown}")
    } else {
        format!("{raw}\n{new_body_markdown}")
    }
}

/// Applies JSON property updates/removals to `existing_raw` YAML frontmatter using `serde_yaml_ng`,
/// preserving foreign keys while rejecting malformed non-empty YAML with `AppError::ParseError`.
pub fn apply_frontmatter_patch(
    existing_raw: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
) -> Result<String, AppError> {
    let inner = if existing_raw.is_empty() {
        ""
    } else if existing_raw.starts_with("---\n") {
        let split = split_frontmatter(existing_raw);
        match (split.inner_yaml, split.body_markdown) {
            (Some(yaml), "") => yaml,
            _ => {
                return Err(AppError::ParseError(
                    "Invalid frontmatter delimiter block".to_string(),
                ));
            }
        }
    } else {
        existing_raw
    };

    let mut mapping = if inner.trim().is_empty() {
        serde_yaml_ng::Mapping::new()
    } else {
        match serde_yaml_ng::from_str::<serde_yaml_ng::Value>(inner) {
            Ok(serde_yaml_ng::Value::Mapping(map)) => map,
            Ok(serde_yaml_ng::Value::Null) => serde_yaml_ng::Mapping::new(),
            Ok(_) => {
                return Err(AppError::ParseError(
                    "Frontmatter root must be a YAML mapping".to_string(),
                ));
            }
            Err(e) => {
                return Err(AppError::ParseError(format!(
                    "Malformed YAML frontmatter: {e}"
                )));
            }
        }
    };

    for (key, value) in patch {
        let yaml_key = serde_yaml_ng::Value::String(key.clone());
        if value.is_null() {
            mapping.remove(&yaml_key);
        } else {
            mapping.insert(yaml_key, json_value_to_yaml(value)?);
        }
    }

    if mapping.is_empty() {
        if existing_raw.is_empty() {
            return Ok(String::new());
        }
        return Ok("---\n---\n".to_string());
    }

    let serialized = serde_yaml_ng::to_string(&serde_yaml_ng::Value::Mapping(mapping))
        .map_err(|e| AppError::ParseError(format!("Failed to serialize YAML: {e}")))?;
    let body = serialized.strip_prefix("---\n").unwrap_or(&serialized);
    if body.ends_with('\n') {
        Ok(format!("---\n{body}---\n"))
    } else {
        Ok(format!("---\n{body}\n---\n"))
    }
}

/// Toggles `- [ ] ` <-> `- [x] ` / `- [X] ` at 0-based `line_index` in `normalized_lf`.
/// Rejects out-of-bounds lines, frontmatter lines, fenced code block lines, and non-task lines.
pub fn flip_inline_task_line(
    normalized_lf: &str,
    line_index: usize,
) -> Result<(String, bool), AppError> {
    let split = split_frontmatter(normalized_lf);
    let mut lines: Vec<String> = normalized_lf.split('\n').map(str::to_string).collect();

    if line_index >= lines.len() {
        return Err(AppError::InvalidLineTask(format!(
            "Line index {line_index} out of bounds ({} lines)",
            lines.len()
        )));
    }
    if line_index < split.body_start_line {
        return Err(AppError::InvalidLineTask(format!(
            "Line index {line_index} is inside frontmatter"
        )));
    }

    let mut fence = FenceTracker::default();
    for (idx, line) in lines.iter().enumerate() {
        if idx < split.body_start_line {
            continue;
        }
        let in_fence = fence.process_line(line);
        if idx == line_index {
            if in_fence {
                return Err(AppError::InvalidLineTask(format!(
                    "Line {line_index} is inside a fenced code block"
                )));
            }
            break;
        }
    }

    let target_line = &lines[line_index];
    let indent_len = target_line.len() - target_line.trim_start().len();
    let indent = &target_line[..indent_len];
    let rest = &target_line[indent_len..];

    let (new_line, new_is_done) = if let Some(after) = rest.strip_prefix("- [ ] ") {
        (format!("{indent}- [x] {after}"), true)
    } else if let Some(after) = rest
        .strip_prefix("- [x] ")
        .or_else(|| rest.strip_prefix("- [X] "))
    {
        (format!("{indent}- [ ] {after}"), false)
    } else {
        return Err(AppError::InvalidLineTask(format!(
            "Line {line_index} does not start with '- [ ] ' or '- [x] '"
        )));
    };

    lines[line_index] = new_line;
    Ok((lines.join("\n"), new_is_done))
}

pub(crate) fn strip_md_suffix_ci(s: &str) -> &str {
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        &s[..bytes.len() - 3]
    } else {
        s
    }
}

fn target_matches_note(target_trimmed: &str, old_stem: &str, old_rel_no_ext: &str) -> bool {
    let target_no_ext = strip_md_suffix_ci(target_trimmed);
    if target_no_ext.contains('/') {
        !old_rel_no_ext.is_empty() && target_no_ext.eq_ignore_ascii_case(old_rel_no_ext)
    } else {
        !old_stem.is_empty() && target_no_ext.eq_ignore_ascii_case(old_stem)
    }
}

fn rewrite_wikilinks_in_line(
    line: &str,
    old_stem: &str,
    old_rel_no_ext: &str,
    new_target: &str,
) -> (String, usize) {
    let ranges = non_code_ranges(line);
    let mut out = String::with_capacity(line.len());
    let mut last_copied = 0usize;
    let mut count = 0usize;

    for (start, end) in ranges {
        out.push_str(&line[last_copied..start]);
        let slice = &line[start..end];
        let mut cursor = 0usize;

        while let Some(open_rel) = slice[cursor..].find("[[") {
            let open_abs = cursor + open_rel;
            let inner_start = open_abs + 2;
            let Some(close_rel) = slice[inner_start..].find("]]") else {
                break;
            };
            let inner_end = inner_start + close_rel;
            let inner = &slice[inner_start..inner_end];

            if !inner.contains("[[") {
                let split_idx = inner.find(['|', '#']).unwrap_or(inner.len());
                let (target_part, suffix) = inner.split_at(split_idx);
                if target_matches_note(target_part.trim(), old_stem, old_rel_no_ext) {
                    out.push_str(&slice[cursor..open_abs]);
                    out.push_str("[[");
                    out.push_str(new_target);
                    out.push_str(suffix);
                    out.push_str("]]");
                    count += 1;
                    cursor = inner_end + 2;
                    continue;
                }
            }

            out.push_str(&slice[cursor..inner_end + 2]);
            cursor = inner_end + 2;
        }

        out.push_str(&slice[cursor..]);
        last_copied = end;
    }

    out.push_str(&line[last_copied..]);
    (out, count)
}

/// Rewrites `[[Wiki-links]]` matching `old_stem` or `old_rel` to `new_target`,
/// preserving `#heading` and `|alias` suffixes while skipping frontmatter and code spans/blocks.
pub fn rewrite_wikilinks_in_markdown(
    content: &str,
    old_stem: &str,
    old_rel: &str,
    new_target: &str,
) -> (String, usize) {
    let split = split_frontmatter(content);
    let old_rel_no_ext = strip_md_suffix_ci(old_rel);
    let mut fence = FenceTracker::default();
    let mut total_count = 0usize;
    let mut out_lines = Vec::new();

    for (idx, line) in content.split('\n').enumerate() {
        if idx < split.body_start_line {
            out_lines.push(line.to_string());
            continue;
        }
        let in_fence = fence.process_line(line);
        if in_fence {
            out_lines.push(line.to_string());
        } else {
            let (rewritten, count) =
                rewrite_wikilinks_in_line(line, old_stem, old_rel_no_ext, new_target);
            total_count += count;
            out_lines.push(rewritten);
        }
    }

    (out_lines.join("\n"), total_count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_plain_file_stitch_never_injects_frontmatter() {
        let stitched = stitch_doc_save(None, "# Hello\n");
        assert_eq!(stitched, "# Hello\n");
        assert!(!stitched.contains("---"));
    }

    #[test]
    fn test_raw_frontmatter_byte_identical_preservation() {
        let raw_doc = "---\n# Keep this YAML comment intact\ncustom_agent_id: 99\naliases:\n  - abc\nstatus: To Do\n---\nOld body\n";
        let parsed = parse_note_content("Notes/Agent.md", raw_doc);
        assert!(parsed.has_frontmatter);
        assert_eq!(parsed.body_markdown, "Old body\n");
        assert_eq!(
            parsed
                .frontmatter
                .get("custom_agent_id")
                .and_then(|v| v.as_i64()),
            Some(99)
        );

        let stitched = stitch_doc_save(parsed.raw_frontmatter.as_deref(), "Updated body\n");
        assert_eq!(
            stitched,
            "---\n# Keep this YAML comment intact\ncustom_agent_id: 99\naliases:\n  - abc\nstatus: To Do\n---\nUpdated body\n"
        );

        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), serde_json::json!("Done"));
        let patched_raw =
            apply_frontmatter_patch(parsed.raw_frontmatter.as_deref().unwrap(), &patch).unwrap();
        let reparsed = parse_note_content(
            "Notes/Agent.md",
            &stitch_doc_save(Some(&patched_raw), "Updated body\n"),
        );
        assert_eq!(
            reparsed.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("Done")
        );
        assert_eq!(
            reparsed
                .frontmatter
                .get("custom_agent_id")
                .and_then(|v| v.as_i64()),
            Some(99)
        );
        assert_eq!(
            reparsed.frontmatter.get("aliases"),
            Some(&serde_json::json!(["abc"]))
        );
    }

    #[test]
    fn test_malformed_or_empty_yaml_graceful() {
        let malformed = "---\n: bad: [yaml\n---\nBody\n";
        let parsed_bad = parse_note_content("Broken.md", malformed);
        assert!(!parsed_bad.has_frontmatter);
        assert!(parsed_bad.raw_frontmatter.is_some());
        assert_eq!(parsed_bad.body_markdown, "Body\n");
        assert_eq!(
            stitch_doc_save(parsed_bad.raw_frontmatter.as_deref(), "Body\n"),
            malformed
        );

        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), serde_json::json!("Done"));
        assert!(matches!(
            apply_frontmatter_patch(parsed_bad.raw_frontmatter.as_deref().unwrap(), &patch),
            Err(AppError::ParseError(_))
        ));

        let empty_fm = "---\n---\nBody\n";
        let parsed_empty = parse_note_content("Empty.md", empty_fm);
        assert!(!parsed_empty.has_frontmatter);
        assert!(parsed_empty.raw_frontmatter.is_some());
        assert_eq!(parsed_empty.body_markdown, "Body\n");
        assert_eq!(
            stitch_doc_save(parsed_empty.raw_frontmatter.as_deref(), "Body\n"),
            empty_fm
        );
    }

    #[test]
    fn test_extracts_wikilinks_and_inline_tasks_ignoring_code_blocks() {
        let content = "\
---
title: Daily
---
Intro linking [[Project Alpha#Scope|Alpha]]

```markdown
- [ ] fake task inside fence @due(2026-12-01)
[[FakeLink]]
```

- [ ] Pay @due(2026-12-01) @remind(2026-12-01T09:00) !high #finance
  - [x] Done subtask !low
";
        let parsed = parse_note_content("Daily/2026-12-01.md", content);
        assert_eq!(parsed.tasks.len(), 2);

        let t0 = &parsed.tasks[0];
        assert_eq!(t0.line_index, 10);
        assert!(!t0.is_done);
        assert_eq!(t0.title, "Pay #finance");
        assert_eq!(t0.due_date.as_deref(), Some("2026-12-01"));
        assert_eq!(t0.reminder_at.as_deref(), Some("2026-12-01T09:00"));
        assert_eq!(t0.priority, Some(Priority::High));
        assert_eq!(t0.tags, vec!["finance"]);

        let t1 = &parsed.tasks[1];
        assert_eq!(t1.line_index, 11);
        assert!(t1.is_done);
        assert_eq!(t1.priority, Some(Priority::Low));

        assert_eq!(parsed.links.len(), 1);
        assert_eq!(parsed.links[0].target_raw, "Project Alpha");
        assert_eq!(parsed.links[0].heading_anchor.as_deref(), Some("Scope"));
        assert_eq!(parsed.links[0].alias.as_deref(), Some("Alpha"));

        let (flipped, is_done) = flip_inline_task_line(content, 10).unwrap();
        assert!(is_done);
        assert!(flipped.contains("- [x] Pay @due(2026-12-01)"));

        // Non-task line and line inside fenced code block must fail
        assert!(matches!(
            flip_inline_task_line(content, 3),
            Err(AppError::InvalidLineTask(_))
        ));
        assert!(matches!(
            flip_inline_task_line(content, 6),
            Err(AppError::InvalidLineTask(_))
        ));
    }

    #[test]
    fn test_safe_rename_wikilink_rewrite() {
        let content =
            "See [[A|Alias#Bab1]] and [[A#Intro]] and `[[A]]` and ```[[A]]```.\n\n```\n[[A]]\n```\n";
        let (rewritten, count) = rewrite_wikilinks_in_markdown(content, "A", "A.md", "A-Baru");
        assert_eq!(count, 2);
        assert_eq!(
            rewritten,
            "See [[A-Baru|Alias#Bab1]] and [[A-Baru#Intro]] and `[[A]]` and ```[[A]]```.\n\n```\n[[A]]\n```\n"
        );
    }

    #[test]
    fn test_patch_null_removes_key_and_tilde_fence_ignored() {
        let raw = "---\ntitle: Note\nstatus: To Do\nextra: 123\n---\n";
        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), serde_json::Value::Null);
        let patched = apply_frontmatter_patch(raw, &patch).unwrap();
        let parsed = parse_note_content("Note.md", &patched);
        assert!(!parsed.frontmatter.contains_key("status"));
        assert_eq!(
            parsed.frontmatter.get("extra").and_then(|v| v.as_i64()),
            Some(123)
        );

        let md = "~~~text\n- [ ] Not a task\n[[NoLink]]\n~~~\n- [ ] Real task\n";
        let parsed_md = parse_note_content("Tilde.md", md);
        assert_eq!(parsed_md.tasks.len(), 1);
        assert_eq!(parsed_md.tasks[0].line_index, 4);
        assert!(parsed_md.links.is_empty());
    }

    #[test]
    fn test_horizontal_rule_not_treated_as_frontmatter() {
        let md = "---\n\nJust a divider above text\n- [ ] Task on line 3\n";
        let parsed = parse_note_content("Divider.md", md);
        assert!(!parsed.has_frontmatter);
        assert_eq!(parsed.raw_frontmatter, None);
        assert_eq!(parsed.body_markdown, md);
        assert_eq!(parsed.tasks.len(), 1);
        assert_eq!(parsed.tasks[0].line_index, 3);
    }

    #[test]
    fn test_wikilink_rewrite_handles_multibyte_utf8_and_emoji() {
        let content = "Lihat [[Catatan 💡]], [[éé]], dan [[ab日本]] lalu [[Catatan 💡|Ide]].\n";
        let (rewritten, count) =
            rewrite_wikilinks_in_markdown(content, "Catatan 💡", "Catatan 💡.md", "Catatan Baru");
        assert_eq!(count, 2);
        assert_eq!(
            rewritten,
            "Lihat [[Catatan Baru]], [[éé]], dan [[ab日本]] lalu [[Catatan Baru|Ide]].\n"
        );
    }

    #[test]
    fn test_plain_text_strips_details_and_summary_html_tags() {
        let md = "<details>\n<summary>Click to expand details</summary>\n\nHidden toggle content.\n\n</details>\n";
        let parsed = parse_note_content("Toggle.md", md);
        assert!(!parsed.plain_text.contains("<details>"));
        assert!(!parsed.plain_text.contains("</details>"));
        assert!(!parsed.plain_text.contains("<summary>"));
        assert!(!parsed.plain_text.contains("</summary>"));
        assert!(parsed.plain_text.contains("Click to expand details"));
        assert!(parsed.plain_text.contains("Hidden toggle content."));
    }
}
