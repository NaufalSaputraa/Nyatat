use std::collections::HashSet;

use chrono::{DateTime, Days, Local, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, TimeZone, Utc};

use crate::models::{Priority, SmartInputKind, SmartInputPreview};

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
    }
}

fn parse_plus_days(token: &str) -> Option<u64> {
    let rest = token.strip_prefix('+')?;
    let digits = rest
        .strip_suffix('d')
        .or_else(|| rest.strip_suffix('D'))?;
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u64>().ok()
}

fn parse_hour_min_digits(token: &str) -> Option<(u32, u32, bool)> {
    if let Some((h_str, m_str)) = token.split_once(':').or_else(|| token.split_once('.')) {
        if h_str.is_empty()
            || m_str.len() != 2
            || !h_str.chars().all(|c| c.is_ascii_digit())
            || !m_str.chars().all(|c| c.is_ascii_digit())
        {
            return None;
        }
        let h: u32 = h_str.parse().ok()?;
        let m: u32 = m_str.parse().ok()?;
        if h <= 23 && m <= 59 {
            return Some((h, m, true));
        }
        return None;
    }

    if !token.is_empty() && token.chars().all(|c| c.is_ascii_digit()) {
        let h: u32 = token.parse().ok()?;
        if h <= 23 {
            return Some((h, 0, false));
        }
    }
    None
}

fn apply_indonesian_period(hour: u32, period: &str) -> Option<u32> {
    match period.to_ascii_lowercase().as_str() {
        "pagi" => {
            if hour == 12 {
                Some(0)
            } else if hour <= 11 {
                Some(hour)
            } else {
                None
            }
        }
        "siang" => {
            if (1..=10).contains(&hour) {
                Some(hour + 12)
            } else if (11..=12).contains(&hour) {
                Some(hour)
            } else {
                None
            }
        }
        "sore" => {
            if (1..=11).contains(&hour) {
                Some(hour + 12)
            } else if hour == 12 {
                Some(12)
            } else {
                None
            }
        }
        "malam" => {
            if hour == 12 {
                Some(0)
            } else if (1..=11).contains(&hour) {
                Some(hour + 12)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn parse_ampm_time(token: &str) -> Option<NaiveTime> {
    let lower = token.to_ascii_lowercase();
    let (body, is_pm) = if let Some(b) = lower.strip_suffix("pm") {
        (b, true)
    } else {
        let b = lower.strip_suffix("am")?;
        (b, false)
    };

    let (h, m, _) = parse_hour_min_digits(body)?;
    if !(1..=12).contains(&h) {
        return None;
    }
    let h24 = match (h, is_pm) {
        (12, false) => 0,
        (12, true) => 12,
        (_, true) => h + 12,
        (_, false) => h,
    };
    NaiveTime::from_hms_opt(h24, m, 0)
}

fn parse_24h_colon_time(token: &str) -> Option<NaiveTime> {
    let (h_str, m_str) = token.split_once(':')?;
    if h_str.is_empty()
        || h_str.len() > 2
        || m_str.len() != 2
        || !h_str.chars().all(|c| c.is_ascii_digit())
        || !m_str.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let h: u32 = h_str.parse().ok()?;
    let m: u32 = m_str.parse().ok()?;
    NaiveTime::from_hms_opt(h, m, 0)
}

fn strip_leading_kind_prefix(trimmed: &str) -> (Option<SmartInputKind>, &str) {
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("r:") {
        return (Some(SmartInputKind::Reminder), trimmed[2..].trim_start());
    }
    if lower.starts_with("t:") {
        return (Some(SmartInputKind::Task), trimmed[2..].trim_start());
    }
    if lower.starts_with("note:") {
        return (Some(SmartInputKind::Note), trimmed[5..].trim_start());
    }
    if lower.starts_with("n:") {
        return (Some(SmartInputKind::Note), trimmed[2..].trim_start());
    }
    (None, trimmed)
}

fn local_naive_to_utc_rfc3339(naive_dt: NaiveDateTime, now_local: DateTime<Local>) -> String {
    let tz = now_local.timezone();
    let local_dt = tz
        .from_local_datetime(&naive_dt)
        .earliest()
        .or_else(|| tz.from_local_datetime(&naive_dt).latest());
    match local_dt {
        Some(dt) => dt
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Secs, true),
        None => Utc
            .from_utc_datetime(&naive_dt)
            .to_rfc3339_opts(SecondsFormat::Secs, true),
    }
}

/// Deterministic Tier-1 Indonesian + English natural language parser for Smart Input.
pub fn parse_smart_input(input: &str, now_local: DateTime<Local>) -> SmartInputPreview {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return SmartInputPreview {
            kind: SmartInputKind::Task,
            title: String::new(),
            due_date: None,
            reminder_at: None,
            priority: None,
            recurrence: None,
            tags: Vec::new(),
            target_folder: "Tasks".to_string(),
        };
    }

    let (explicit_kind, after_prefix) = strip_leading_kind_prefix(trimmed);
    let tokens: Vec<&str> = after_prefix.split_whitespace().collect();
    let today = now_local.date_naive();

    let mut has_reminder_keyword = false;
    let mut parsed_date: Option<NaiveDate> = None;
    let mut parsed_time: Option<NaiveTime> = None;
    let mut parsed_recurrence: Option<String> = None;
    let mut priority: Option<Priority> = None;
    let mut tags: Vec<String> = Vec::new();
    let mut seen_tags = HashSet::new();
    let mut explicit_folder: Option<String> = None;
    let mut title_tokens: Vec<&str> = Vec::new();

    let mut i = 0usize;
    while i < tokens.len() {
        let tok = tokens[i];
        let lower = tok.to_ascii_lowercase();

        // 1. Reminder keywords
        if matches!(lower.as_str(), "ingatkan" | "remind" | "reminder" | "alarm") {
            has_reminder_keyword = true;
            i += 1;
            continue;
        }

        // 1.5 Recurrence phrases (ID + EN)
        if matches!(lower.as_str(), "setiap" | "tiap" | "every") && i + 1 < tokens.len() {
            let next_lower = tokens[i + 1].to_ascii_lowercase();
            let matched_rule = match next_lower.as_str() {
                "hari" | "day" => Some("daily"),
                "minggu" | "pekan" | "week" => Some("weekly"),
                "bulan" | "month" => Some("monthly"),
                "weekday" | "weekdays" => Some("weekdays"),
                _ => None,
            };
            if let Some(rule) = matched_rule {
                parsed_recurrence = Some(rule.to_string());
                i += 2;
                continue;
            }
        }
        if lower == "hari"
            && i + 1 < tokens.len()
            && tokens[i + 1].eq_ignore_ascii_case("kerja")
        {
            parsed_recurrence = Some("weekdays".to_string());
            i += 2;
            continue;
        }
        if matches!(lower.as_str(), "daily" | "weekly" | "monthly" | "weekdays") {
            let has_explicit_phrase_ahead = tokens[i + 1..]
                .windows(2)
                .any(|w| {
                    matches!(w[0].to_ascii_lowercase().as_str(), "setiap" | "tiap" | "every")
                        && matches!(
                            w[1].to_ascii_lowercase().as_str(),
                            "hari" | "day" | "minggu" | "pekan" | "week" | "bulan" | "month" | "weekday" | "weekdays"
                        )
                });
            if parsed_recurrence.is_none() && !(i == 0 && has_explicit_phrase_ahead) {
                parsed_recurrence = Some(lower.clone());
                i += 1;
                continue;
            }
        }

        // 2. Multi-word date ("hari ini")
        if lower == "hari"
            && i + 1 < tokens.len()
            && tokens[i + 1].eq_ignore_ascii_case("ini")
        {
            parsed_date = Some(today);
            i += 2;
            continue;
        }

        // 3. Single-token dates
        if matches!(lower.as_str(), "today") {
            parsed_date = Some(today);
            i += 1;
            continue;
        }
        if matches!(lower.as_str(), "besok" | "tomorrow") {
            if let Some(d) = today.checked_add_days(Days::new(1)) {
                parsed_date = Some(d);
            }
            i += 1;
            continue;
        }
        if lower == "lusa" {
            if let Some(d) = today.checked_add_days(Days::new(2)) {
                parsed_date = Some(d);
            }
            i += 1;
            continue;
        }
        if let Some(days) = parse_plus_days(tok) {
            if let Some(d) = today.checked_add_days(Days::new(days)) {
                parsed_date = Some(d);
                i += 1;
                continue;
            }
        }
        if tok.len() == 10 {
            if let Ok(d) = NaiveDate::parse_from_str(tok, "%Y-%m-%d") {
                parsed_date = Some(d);
                i += 1;
                continue;
            }
        }

        // 4. Indonesian time expressions: `jam ...` / `pukul ...`
        if matches!(lower.as_str(), "jam" | "pukul") && i + 1 < tokens.len() {
            if let Some((h, m, _has_sep)) = parse_hour_min_digits(tokens[i + 1]) {
                if i + 2 < tokens.len() {
                    if let Some(adj_h) = apply_indonesian_period(h, tokens[i + 2]) {
                        if let Some(t) = NaiveTime::from_hms_opt(adj_h, m, 0) {
                            parsed_time = Some(t);
                            i += 3;
                            continue;
                        }
                    }
                }
                if let Some(t) = NaiveTime::from_hms_opt(h, m, 0) {
                    parsed_time = Some(t);
                    i += 2;
                    continue;
                }
            }
        }

        // 5. English / 24h time expressions
        if let Some(t) = parse_ampm_time(tok).or_else(|| parse_24h_colon_time(tok)) {
            parsed_time = Some(t);
            i += 1;
            continue;
        }

        // 6. Priority tokens
        if tok == "!!!" || lower == "!high" {
            priority = Some(Priority::High);
            i += 1;
            continue;
        }
        if tok == "!!" || lower == "!medium" {
            priority = Some(Priority::Medium);
            i += 1;
            continue;
        }
        if tok == "!" || lower == "!low" {
            priority = Some(Priority::Low);
            i += 1;
            continue;
        }

        // 7. Hashtags
        if let Some(tag) = tok.strip_prefix('#') {
            if !tag.is_empty() {
                if seen_tags.insert(tag.to_ascii_lowercase()) {
                    tags.push(tag.to_string());
                }
                i += 1;
                continue;
            }
        }

        // 8. Target folder
        if let Some(folder) = tok.strip_prefix('@') {
            if !folder.is_empty() {
                explicit_folder = Some(folder.to_string());
                i += 1;
                continue;
            }
        }

        title_tokens.push(tok);
        i += 1;
    }

    let kind = explicit_kind.unwrap_or_else(|| {
        if has_reminder_keyword || parsed_time.is_some() {
            SmartInputKind::Reminder
        } else {
            SmartInputKind::Task
        }
    });

    let target_folder = explicit_folder.unwrap_or_else(|| match kind {
        SmartInputKind::Note => "Inbox".to_string(),
        SmartInputKind::Task | SmartInputKind::Reminder => "Tasks".to_string(),
    });

    let (due_date, reminder_at) = match parsed_time {
        Some(time) => {
            let date = parsed_date.unwrap_or_else(|| {
                if time <= now_local.time() {
                    today.checked_add_days(Days::new(1)).unwrap_or(today)
                } else {
                    today
                }
            });
            let naive_dt = NaiveDateTime::new(date, time);
            (
                Some(date.format("%Y-%m-%d").to_string()),
                Some(local_naive_to_utc_rfc3339(naive_dt, now_local)),
            )
        }
        None => (
            parsed_date.map(|d| d.format("%Y-%m-%d").to_string()),
            None,
        ),
    };

    let raw_title = title_tokens.join(" ");
    let clean_title = if raw_title.trim().is_empty() {
        capitalize_first(if after_prefix.is_empty() {
            trimmed
        } else {
            after_prefix
        })
    } else {
        capitalize_first(raw_title.trim())
    };

    SmartInputPreview {
        kind,
        title: clean_title,
        due_date,
        reminder_at,
        priority,
        recurrence: parsed_recurrence,
        tags,
        target_folder,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn test_smart_input_indonesian_reminder() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();
        let preview = parse_smart_input("ingatkan bayar kos besok jam 09:00 !!! #keuangan", now);

        assert_eq!(preview.kind, SmartInputKind::Reminder);
        assert_eq!(preview.title, "Bayar kos");
        assert_eq!(preview.priority, Some(Priority::High));
        assert_eq!(preview.tags, vec!["keuangan"]);
        assert_eq!(preview.due_date.as_deref(), Some("2026-12-02"));
        assert_eq!(preview.target_folder, "Tasks");

        let expected_utc = Local
            .with_ymd_and_hms(2026, 12, 2, 9, 0, 0)
            .unwrap()
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Secs, true);
        assert_eq!(preview.reminder_at.as_deref(), Some(expected_utc.as_str()));
    }

    #[test]
    fn test_smart_input_english_task_and_folder() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();
        let preview = parse_smart_input("Fix login bug !medium tomorrow @Work #dev", now);

        assert_eq!(preview.kind, SmartInputKind::Task);
        assert_eq!(preview.title, "Fix login bug");
        assert_eq!(preview.priority, Some(Priority::Medium));
        assert_eq!(preview.target_folder, "Work");
        assert_eq!(preview.tags, vec!["dev"]);
        assert_eq!(preview.due_date.as_deref(), Some("2026-12-02"));
        assert_eq!(preview.reminder_at, None);
    }

    #[test]
    fn test_smart_input_preserves_meaningful_title() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();
        let preview = parse_smart_input("beli kopi jam 2 siang", now);

        assert_eq!(preview.kind, SmartInputKind::Reminder);
        assert_eq!(preview.title, "Beli kopi");

        let expected_utc = Local
            .with_ymd_and_hms(2026, 12, 1, 14, 0, 0)
            .unwrap()
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Secs, true);
        assert_eq!(preview.reminder_at.as_deref(), Some(expected_utc.as_str()));
    }

    #[test]
    fn test_smart_input_prefixes_and_relative_dates() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();

        let note = parse_smart_input("n: ide arsitektur baru #design", now);
        assert_eq!(note.kind, SmartInputKind::Note);
        assert_eq!(note.target_folder, "Inbox");
        assert_eq!(note.title, "Ide arsitektur baru");
        assert_eq!(note.tags, vec!["design"]);

        let task_plus = parse_smart_input("t: kirim invoice +3d !", now);
        assert_eq!(task_plus.kind, SmartInputKind::Task);
        assert_eq!(task_plus.due_date.as_deref(), Some("2026-12-04"));
        assert_eq!(task_plus.priority, Some(Priority::Low));

        let lusa_ampm = parse_smart_input("r: sync team lusa 2:30pm", now);
        assert_eq!(lusa_ampm.kind, SmartInputKind::Reminder);
        assert_eq!(lusa_ampm.due_date.as_deref(), Some("2026-12-03"));
        assert_eq!(lusa_ampm.title, "Sync team");

        let hari_ini = parse_smart_input("check email hari ini 9am", now);
        assert_eq!(hari_ini.due_date.as_deref(), Some("2026-12-01"));
        assert_eq!(hari_ini.title, "Check email");
    }

    #[test]
    fn test_smart_input_oversized_plus_days_does_not_panic() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();
        let preview = parse_smart_input("check +999999999999d and +999999999999999999999d", now);
        assert_eq!(preview.kind, SmartInputKind::Task);
        assert_eq!(preview.due_date, None);
        assert_eq!(
            preview.title,
            "Check +999999999999d and +999999999999999999999d"
        );
    }

    #[test]
    fn test_smart_input_parses_recurrence_id_and_en() {
        let now = Local.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();

        let kos = parse_smart_input(
            "ingatkan bayar kos setiap bulan besok jam 09:00 !!! #keuangan",
            now,
        );
        assert_eq!(kos.title, "Bayar kos");
        assert_eq!(kos.recurrence.as_deref(), Some("monthly"));
        assert_eq!(kos.due_date.as_deref(), Some("2026-12-02"));

        let standup = parse_smart_input("Standup team weekdays 9am", now);
        assert_eq!(standup.title, "Standup team");
        assert_eq!(standup.recurrence.as_deref(), Some("weekdays"));

        let review = parse_smart_input("Weekly review setiap minggu", now);
        assert_eq!(review.title, "Weekly review");
        assert_eq!(review.recurrence.as_deref(), Some("weekly"));

        let retro = parse_smart_input("Weekly sprint retro every week tomorrow 10:00", now);
        assert_eq!(retro.title, "Weekly sprint retro");
        assert_eq!(retro.recurrence.as_deref(), Some("weekly"));
        assert_eq!(retro.due_date.as_deref(), Some("2026-12-02"));
    }
}
