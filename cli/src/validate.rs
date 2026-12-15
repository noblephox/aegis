use std::collections::BTreeSet;

use crate::error::{AegisError, Result};

/// Maximum certificate / CA / CRL validity in days (~100 years) to prevent timestamp overflow.
pub const MAX_VALIDITY_DAYS: u32 = 36_500;

/// Validate a validity duration in days (`1..=36500`).
pub fn validate_days(flag_name: &str, days: u32) -> Result<()> {
    if days == 0 || days > MAX_VALIDITY_DAYS {
        return Err(AegisError::validation(format!(
            "{flag_name} must be between 1 and {MAX_VALIDITY_DAYS} days (got {days})"
        )));
    }
    Ok(())
}

/// Validate a scope name: `^[a-z0-9][a-z0-9._-]{0,62}$`
pub fn validate_scope(scope: &str) -> Result<()> {
    if scope.is_empty() || scope.len() > 63 {
        return Err(AegisError::validation(format!(
            "invalid scope name \"{scope}\": must be 1..=63 characters"
        )));
    }
    let bytes = scope.as_bytes();
    if !is_lower_alnum(bytes[0]) {
        return Err(AegisError::validation(format!(
            "invalid scope name \"{scope}\": must start with a lowercase letter or digit"
        )));
    }
    if !bytes
        .iter()
        .all(|&b| is_lower_alnum(b) || b == b'.' || b == b'_' || b == b'-')
    {
        return Err(AegisError::validation(format!(
            "invalid scope name \"{scope}\": allowed characters are a-z, 0-9, '.', '_', '-'"
        )));
    }
    if scope.contains("..") {
        return Err(AegisError::validation(format!(
            "invalid scope name \"{scope}\": must not contain \"..\""
        )));
    }
    Ok(())
}

/// Validate a username: `^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$`
pub fn validate_username(username: &str) -> Result<()> {
    if username.is_empty() || username.len() > 128 {
        return Err(AegisError::validation(format!(
            "invalid username \"{username}\": must be 1..=128 characters"
        )));
    }
    let bytes = username.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return Err(AegisError::validation(format!(
            "invalid username \"{username}\": must start with an ASCII letter or digit"
        )));
    }
    if !bytes
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'@' | b'-'))
    {
        return Err(AegisError::validation(format!(
            "invalid username \"{username}\": allowed characters are A-Z, a-z, 0-9, '.', '_', '@', '-'"
        )));
    }
    Ok(())
}

/// Normalize, validate, deduplicate, and sort a list of group specifications.
/// Supports both repeated flags (`--groups admin --groups ops`) and comma-separated (`--groups admin,ops`).
pub fn normalize_groups(raw_groups: &[String]) -> Result<Vec<String>> {
    let mut set = BTreeSet::new();
    for entry in raw_groups {
        for part in entry.split(',') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            validate_group(trimmed)?;
            set.insert(trimmed.to_string());
        }
    }
    Ok(set.into_iter().collect())
}

/// Validate a single group name: `^[a-z0-9][a-z0-9._-]{0,63}$`
pub fn validate_group(group: &str) -> Result<()> {
    if group.is_empty() || group.len() > 64 {
        return Err(AegisError::validation(format!(
            "invalid group \"{group}\": must be 1..=64 characters"
        )));
    }
    let bytes = group.as_bytes();
    if !is_lower_alnum(bytes[0]) {
        return Err(AegisError::validation(format!(
            "invalid group \"{group}\": must start with a lowercase letter or digit"
        )));
    }
    if !bytes
        .iter()
        .all(|&b| is_lower_alnum(b) || b == b'.' || b == b'_' || b == b'-')
    {
        return Err(AegisError::validation(format!(
            "invalid group \"{group}\": allowed characters are a-z, 0-9, '.', '_', '-'"
        )));
    }
    Ok(())
}

/// Validate a serial or serial prefix (hex, >= 6 chars; strips optional `0x`/`0X`).
pub fn validate_serial_query(query: &str) -> Result<String> {
    let lower = query.trim().to_ascii_lowercase();
    let normalized = lower.strip_prefix("0x").unwrap_or(&lower);
    if normalized.len() < 6 || normalized.len() > 32 {
        return Err(AegisError::validation(format!(
            "invalid serial \"{query}\": provide at least 6 hex characters (up to 32)"
        )));
    }
    if !normalized.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AegisError::validation(format!(
            "invalid serial \"{query}\": must contain only hexadecimal characters"
        )));
    }
    Ok(normalized.to_string())
}

/// Validate and normalize `--caddy-dir` interpolated into `aegis.caddy`.
pub fn normalize_caddy_dir(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AegisError::validation("--caddy-dir cannot be empty"));
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '{' | '}' | '"' | '\'' | '\\' | '#'))
    {
        return Err(AegisError::validation(format!(
            "invalid --caddy-dir \"{raw}\": must not contain whitespace, quotes, braces, '#', or backslashes"
        )));
    }
    let normalized = if trimmed == "/" {
        "/".to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    };
    if normalized.is_empty() {
        return Err(AegisError::validation("--caddy-dir cannot be empty"));
    }
    Ok(normalized)
}

fn is_lower_alnum(b: u8) -> bool {
    b.is_ascii_lowercase() || b.is_ascii_digit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_validation() {
        assert!(validate_scope("prod").is_ok());
        assert!(validate_scope("prod-eu_1.a").is_ok());
        assert!(validate_scope("").is_err());
        assert!(validate_scope("Prod").is_err());
        assert!(validate_scope("../etc").is_err());
        assert!(validate_scope("a..b").is_err());
        assert!(validate_scope(".hidden").is_err());
    }

    #[test]
    fn group_normalization() {
        let g = normalize_groups(&["ops, admin".into(), "dev".into(), "ops".into()]).unwrap();
        assert_eq!(g, vec!["admin", "dev", "ops"]);
        assert!(normalize_groups(&["BadGroup".into()]).is_err());
    }

    #[test]
    fn serial_strips_uppercase_0x() {
        assert_eq!(validate_serial_query("0XAbCdEf12").unwrap(), "abcdef12");
        assert_eq!(validate_serial_query("0xabcdef").unwrap(), "abcdef");
    }

    #[test]
    fn days_and_caddy_dir_validation() {
        assert!(validate_days("--days", 0).is_err());
        assert!(validate_days("--days", 100_000_000).is_err());
        assert!(validate_days("--days", 90).is_ok());
        assert_eq!(normalize_caddy_dir("/etc/aegis/").unwrap(), "/etc/aegis");
        assert!(normalize_caddy_dir("/etc/aegis\n}").is_err());
    }
}
