use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::relay;

const API_ORIGIN: &str = "https://api.telegram.org";
const MAX_TEXT_CHARS: usize = 1000;
const MIN_GAP: Duration = Duration::from_secs(2);
const WINDOW: Duration = Duration::from_secs(60);
const MAX_PER_WINDOW: usize = 20;
const SEND_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REPLY_BYTES: usize = 4 * 1024;
const MAX_DESCRIPTION_CHARS: usize = 200;

pub fn cap_text(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let capped: String = text.chars().take(MAX_TEXT_CHARS).collect();
    Some(capped.trim_end().to_string())
}

/// Mini App button target. The leaf travels in the query because Telegram
/// appends its launch data to the fragment.
pub fn button_url(public_url: &str, open_leaf: Option<u32>) -> Option<String> {
    let origin = relay::normalize_public_url(public_url)?;
    Some(match open_leaf {
        Some(leaf) => format!("{origin}/?leaf={leaf}"),
        None => format!("{origin}/"),
    })
}

pub fn payload(chat_id: i64, text: &str, button_url: Option<&str>) -> Value {
    let mut payload = json!({ "chat_id": chat_id, "text": text });
    if let Some(url) = button_url {
        payload["reply_markup"] = json!({
            "inline_keyboard": [[{ "text": "Open Terax", "web_app": { "url": url } }]]
        });
    }
    payload
}

#[derive(Default)]
pub struct RateLimiter {
    sent: VecDeque<Instant>,
    dropped: u64,
}

impl RateLimiter {
    /// `Some(n)` admits the message and reports how many were dropped since
    /// the previous admitted one; `None` drops it.
    pub fn admit(&mut self, now: Instant) -> Option<u64> {
        while self
            .sent
            .front()
            .is_some_and(|sent| now.saturating_duration_since(*sent) >= WINDOW)
        {
            self.sent.pop_front();
        }
        let too_soon = self
            .sent
            .back()
            .is_some_and(|sent| now.saturating_duration_since(*sent) < MIN_GAP);
        if too_soon || self.sent.len() >= MAX_PER_WINDOW {
            self.dropped += 1;
            return None;
        }
        self.sent.push_back(now);
        Some(std::mem::take(&mut self.dropped))
    }
}

/// Telegram's `description` from an error reply, never the request URL.
pub fn describe_failure(body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|reply| reply.get("description")?.as_str().map(str::to_owned))
        .map(|text| text.chars().take(MAX_DESCRIPTION_CHARS).collect())
        .unwrap_or_default()
}

pub async fn read_capped(mut response: reqwest::Response, cap: usize) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > cap {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

/// Errors drop the URL: it carries the bot token.
pub async fn send(token: &str, body: String) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(SEND_TIMEOUT)
        .build()
        .map_err(|error| error.without_url().to_string())?;
    let response = client
        .post(format!("{API_ORIGIN}/bot{token}/sendMessage"))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let status = response.status();
    if status.is_success() {
        return Ok(());
    }
    let reply = read_capped(response, MAX_REPLY_BYTES)
        .await
        .unwrap_or_default();
    Err(format!(
        "HTTP {} {}",
        status.as_u16(),
        describe_failure(&reply)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_trimmed_and_capped_by_characters() {
        assert_eq!(cap_text("  \n "), None);
        assert_eq!(cap_text("  done\n").as_deref(), Some("done"));
        let long = "\u{44f}".repeat(1500);
        let capped = cap_text(&long).expect("text");
        assert_eq!(capped.chars().count(), 1000);
        let spaced = format!("{} tail", "a".repeat(999));
        assert_eq!(cap_text(&spaced).expect("text"), "a".repeat(999));
    }

    #[test]
    fn button_points_at_the_validated_origin() {
        assert_eq!(
            button_url("https://term.svvs.dev/", None).as_deref(),
            Some("https://term.svvs.dev/")
        );
        assert_eq!(
            button_url("https://term.svvs.dev", Some(7)).as_deref(),
            Some("https://term.svvs.dev/?leaf=7")
        );
        for url in [
            "http://term.svvs.dev",
            "https://term.svvs.dev/path",
            "https://term.svvs.dev#x",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(button_url(url, Some(1)), None, "{url:?}");
        }
    }

    #[test]
    fn payload_is_plain_text_with_an_optional_web_app_button() {
        let plain = payload(279058397, "Claude needs input", None);
        assert_eq!(
            plain,
            json!({ "chat_id": 279058397, "text": "Claude needs input" })
        );
        assert!(plain.get("parse_mode").is_none());
        let with_button = payload(1, "<b>x</b>", Some("https://term.svvs.dev/?leaf=2"));
        assert_eq!(with_button["text"], "<b>x</b>");
        assert_eq!(
            with_button["reply_markup"],
            json!({ "inline_keyboard": [[{
                "text": "Open Terax",
                "web_app": { "url": "https://term.svvs.dev/?leaf=2" }
            }]] })
        );
    }

    #[test]
    fn rate_limit_spaces_messages_and_caps_each_minute() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut limit = RateLimiter::default();
        assert_eq!(limit.admit(at(0)), Some(0));
        assert_eq!(limit.admit(at(1999)), None);
        assert_eq!(limit.admit(at(1000)), None);
        assert_eq!(limit.admit(at(2000)), Some(2));
        for index in 2..20 {
            assert_eq!(limit.admit(at(index * 2000)), Some(0), "{index}");
        }
        assert_eq!(limit.admit(at(40_000)), None);
        assert_eq!(limit.admit(at(59_999)), None);
        assert_eq!(limit.admit(at(60_000)), Some(2));
    }

    #[test]
    fn failures_report_only_the_description() {
        assert_eq!(
            describe_failure(br#"{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}"#),
            "Forbidden: bot was blocked by the user"
        );
        assert_eq!(describe_failure(b"<html>"), "");
        let long = format!(r#"{{"description":"{}"}}"#, "x".repeat(500));
        assert_eq!(describe_failure(long.as_bytes()).len(), 200);
    }
}
