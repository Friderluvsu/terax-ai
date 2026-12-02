use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::modules::control::constant_time_eq;

pub const TOKEN_SERVICE: &str = "terax-ai";
pub const TOKEN_ACCOUNT: &str = "telegram-bot-token";
const MAX_INIT_DATA_BYTES: usize = 8 * 1024;
const MAX_CLOCK_SKEW_SECS: u64 = 60;
const BLOCK: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub enum TgAuthError {
    Malformed,
    MissingHash,
    BadSignature,
    Expired,
    MissingUser,
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
pub struct TelegramUser {
    pub id: i64,
    #[allow(dead_code)]
    pub username: Option<String>,
    #[allow(dead_code)]
    pub first_name: Option<String>,
}

pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut block = [0_u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let inner = Sha256::new()
        .chain_update(block.map(|byte| byte ^ 0x36))
        .chain_update(message)
        .finalize();
    Sha256::new()
        .chain_update(block.map(|byte| byte ^ 0x5c))
        .chain_update(inner)
        .finalize()
        .into()
}

pub fn secret_key(bot_token: &str) -> [u8; 32] {
    hmac_sha256(b"WebAppData", bot_token.as_bytes())
}

pub fn is_valid_bot_token(token: &str) -> bool {
    let Some((id, secret)) = token.split_once(':') else {
        return false;
    };
    (5..=12).contains(&id.len())
        && id.bytes().all(|byte| byte.is_ascii_digit())
        && (30..=64).contains(&secret.len())
        && secret
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

#[cfg(test)]
pub fn verify_init_data(
    init_data: &str,
    bot_token: &str,
    now_secs: u64,
    max_age_secs: u64,
) -> Result<TelegramUser, TgAuthError> {
    verify_with_secret(init_data, &secret_key(bot_token), now_secs, max_age_secs)
}

pub fn verify_with_secret(
    init_data: &str,
    secret: &[u8; 32],
    now_secs: u64,
    max_age_secs: u64,
) -> Result<TelegramUser, TgAuthError> {
    if init_data.len() > MAX_INIT_DATA_BYTES {
        return Err(TgAuthError::Malformed);
    }
    let mut pairs = parse_query(init_data)?;
    let hash_index = pairs
        .iter()
        .position(|(key, _)| key == "hash")
        .ok_or(TgAuthError::MissingHash)?;
    let (_, hash) = pairs.swap_remove(hash_index);
    pairs.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let check = pairs
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("\n");
    let expected = hex(&hmac_sha256(secret, check.as_bytes()));
    if !constant_time_eq(expected.as_bytes(), hash.to_ascii_lowercase().as_bytes()) {
        return Err(TgAuthError::BadSignature);
    }

    let value = |name: &str| {
        pairs
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    let auth_date = value("auth_date")
        .and_then(|date| date.parse::<u64>().ok())
        .ok_or(TgAuthError::Malformed)?;
    if auth_date > now_secs.saturating_add(MAX_CLOCK_SKEW_SECS)
        || now_secs.saturating_sub(auth_date) > max_age_secs
    {
        return Err(TgAuthError::Expired);
    }
    let user = value("user").ok_or(TgAuthError::MissingUser)?;
    serde_json::from_str(user).map_err(|_| TgAuthError::MissingUser)
}

fn parse_query(query: &str) -> Result<Vec<(String, String)>, TgAuthError> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for segment in query.split('&').filter(|segment| !segment.is_empty()) {
        let (key, value) = segment.split_once('=').unwrap_or((segment, ""));
        let key = percent_decode(key).ok_or(TgAuthError::Malformed)?;
        if pairs.iter().any(|(existing, _)| *existing == key) {
            return Err(TgAuthError::Malformed);
        }
        let value = percent_decode(value).ok_or(TgAuthError::Malformed)?;
        pairs.push((key, value));
    }
    Ok(pairs)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let high = hex_value(*bytes.get(index + 1)?)?;
                let low = hex_value(*bytes.get(index + 2)?)?;
                out.push(high << 4 | low);
                index += 3;
            }
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    (byte as char).to_digit(16).map(|digit| digit as u8)
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ";
    const NOW: u64 = 1_790_000_000;
    const DAY: u64 = 86_400;
    const USER: &str = r#"{"id":279058397,"first_name":"Vlad Ø","username":"vdkfrost","language_code":"ru","allows_write_to_pm":true}"#;

    fn encode(value: &str) -> String {
        value
            .bytes()
            .map(|byte| match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (byte as char).to_string()
                }
                _ => format!("%{byte:02X}"),
            })
            .collect()
    }

    fn fields(auth_date: &str) -> Vec<(&'static str, String)> {
        vec![
            ("query_id", "AAHdF6IQAAAAAN0XohDhrOrc".into()),
            ("user", USER.into()),
            ("auth_date", auth_date.into()),
            (
                "signature",
                "6fbdaab833d39f54518bd5c3eb3f511d03e8de6ab3b8e4e15f3d2a3cc5a2a1b4c0a9a1d2f3e4b5a6"
                    .into(),
            ),
        ]
    }

    fn sign(fields: &[(&str, String)], token: &str) -> String {
        let mut sorted = fields.to_vec();
        sorted.sort_by(|a, b| a.0.cmp(b.0));
        let check = sorted
            .iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>()
            .join("\n");
        let hash = hex(&hmac_sha256(&secret_key(token), check.as_bytes()));
        fields
            .iter()
            .map(|(key, value)| format!("{key}={}", encode(value)))
            .chain(std::iter::once(format!("hash={hash}")))
            .collect::<Vec<_>>()
            .join("&")
    }

    #[test]
    fn hmac_matches_rfc_4231() {
        let cases: [(&[u8], &[u8], &str); 5] = [
            (
                &[0x0b; 20],
                b"Hi There",
                "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
            ),
            (
                b"Jefe",
                b"what do ya want for nothing?",
                "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
            ),
            (
                &[0xaa; 20],
                &[0xdd; 50],
                "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
            ),
            (
                &[0xaa; 131],
                b"Test Using Larger Than Block-Size Key - Hash Key First",
                "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
            ),
            (
                &[0xaa; 131],
                b"This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.",
                "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
            ),
        ];
        for (key, message, expected) in cases {
            assert_eq!(hex(&hmac_sha256(key, message)), expected);
        }
    }

    #[test]
    fn accepts_signed_init_data_including_signature_field() {
        let init = sign(&fields(&(NOW - 10).to_string()), TOKEN);
        let user = verify_init_data(&init, TOKEN, NOW, DAY).expect("valid init data");
        assert_eq!(
            user,
            TelegramUser {
                id: 279058397,
                username: Some("vdkfrost".into()),
                first_name: Some("Vlad \u{d8}".into()),
            }
        );
        let (head, hash) = init.split_at(init.find("hash=").expect("hash") + 5);
        let upper = format!("{head}{}", hash.to_ascii_uppercase());
        assert!(verify_init_data(&upper, TOKEN, NOW, DAY).is_ok());
    }

    #[test]
    fn signature_field_is_part_of_the_check_string() {
        let init = sign(&fields(&NOW.to_string()), TOKEN);
        let without_signature = init
            .split('&')
            .filter(|pair| !pair.starts_with("signature="))
            .collect::<Vec<_>>()
            .join("&");
        assert_eq!(
            verify_init_data(&without_signature, TOKEN, NOW, DAY),
            Err(TgAuthError::BadSignature)
        );
    }

    #[test]
    fn rejects_tampering_and_wrong_token() {
        let init = sign(&fields(&NOW.to_string()), TOKEN);
        let tampered = init.replace("279058397", "279058398");
        assert_eq!(
            verify_init_data(&tampered, TOKEN, NOW, DAY),
            Err(TgAuthError::BadSignature)
        );
        assert_eq!(
            verify_init_data(&format!("{init}&extra=1"), TOKEN, NOW, DAY),
            Err(TgAuthError::BadSignature)
        );
        assert_eq!(
            verify_init_data(
                &init,
                "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawR",
                NOW,
                DAY
            ),
            Err(TgAuthError::BadSignature)
        );
    }

    #[test]
    fn rejects_stale_and_future_auth_dates() {
        let stale = sign(&fields(&(NOW - DAY - 1).to_string()), TOKEN);
        assert_eq!(
            verify_init_data(&stale, TOKEN, NOW, DAY),
            Err(TgAuthError::Expired)
        );
        let edge = sign(&fields(&(NOW - DAY).to_string()), TOKEN);
        assert!(verify_init_data(&edge, TOKEN, NOW, DAY).is_ok());
        let skewed = sign(&fields(&(NOW + 60).to_string()), TOKEN);
        assert!(verify_init_data(&skewed, TOKEN, NOW, DAY).is_ok());
        let future = sign(&fields(&(NOW + 61).to_string()), TOKEN);
        assert_eq!(
            verify_init_data(&future, TOKEN, NOW, DAY),
            Err(TgAuthError::Expired)
        );
        let bad_date = sign(&fields("soon"), TOKEN);
        assert_eq!(
            verify_init_data(&bad_date, TOKEN, NOW, DAY),
            Err(TgAuthError::Malformed)
        );
    }

    #[test]
    fn rejects_missing_hash_user_and_malformed_queries() {
        let init = sign(&fields(&NOW.to_string()), TOKEN);
        let without_hash = &init[..init.find("&hash=").expect("hash")];
        assert_eq!(
            verify_init_data(without_hash, TOKEN, NOW, DAY),
            Err(TgAuthError::MissingHash)
        );
        let no_user = sign(&[("auth_date", NOW.to_string())], TOKEN);
        assert_eq!(
            verify_init_data(&no_user, TOKEN, NOW, DAY),
            Err(TgAuthError::MissingUser)
        );
        let bad_user = sign(
            &[
                ("auth_date", NOW.to_string()),
                ("user", r#"{"name":"x"}"#.into()),
            ],
            TOKEN,
        );
        assert_eq!(
            verify_init_data(&bad_user, TOKEN, NOW, DAY),
            Err(TgAuthError::MissingUser)
        );
        for query in [
            "a=%zz&hash=00",
            "a=%4&hash=00",
            "a=%FF&hash=00",
            "a=1&a=2&hash=00",
        ] {
            assert_eq!(
                verify_init_data(query, TOKEN, NOW, DAY),
                Err(TgAuthError::Malformed),
                "{query}"
            );
        }
        assert_eq!(
            verify_init_data(&"a".repeat(MAX_INIT_DATA_BYTES + 1), TOKEN, NOW, DAY),
            Err(TgAuthError::Malformed)
        );
    }

    #[test]
    fn plus_decodes_to_space_like_url_search_params() {
        let init = sign(
            &[
                ("auth_date", NOW.to_string()),
                ("user", r#"{"id":1,"first_name":"A B"}"#.into()),
            ],
            TOKEN,
        )
        .replace("A%20B", "A+B");
        assert_eq!(
            verify_init_data(&init, TOKEN, NOW, DAY)
                .expect("plus as space")
                .first_name
                .as_deref(),
            Some("A B")
        );
    }

    #[test]
    fn validates_bot_token_shape() {
        assert!(is_valid_bot_token(TOKEN));
        assert!(is_valid_bot_token(&format!("12345:{}", "a".repeat(30))));
        assert!(is_valid_bot_token(&format!(
            "123456789012:{}",
            "_-".repeat(32)
        )));
        for token in [
            "",
            "1234567890",
            "1234:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ",
            "1234567890123:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ",
            "12345abc:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ",
            "1234567890:short",
            "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw=",
            " 1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ",
        ] {
            assert!(!is_valid_bot_token(token), "{token:?}");
        }
        assert!(!is_valid_bot_token(&format!("12345:{}", "a".repeat(65))));
    }
}
