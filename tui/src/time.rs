//! Just enough of dates: the daemon's RFC 3339 timestamps, shown in UTC.

use std::time::{SystemTime, UNIX_EPOCH};

pub const DAY: i64 = 86_400;

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0))
}

/// Seconds since 1970 of `2026-12-28T01:02:03.456+02:00`.
pub fn parse(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if !s.is_ascii()
        || b.len() < 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let num = |from: usize, to: usize| s.get(from..to)?.parse::<u32>().ok().map(i64::from);
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    let zone = s[19..].trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let offset = match zone.as_bytes() {
        [b'Z' | b'z'] => 0,
        [sign @ (b'+' | b'-'), _, _, b':', _, _] => {
            let mins = zone[1..3].parse::<i64>().ok()? * 60 + zone[4..6].parse::<i64>().ok()?;
            if *sign == b'-' { -mins } else { mins }
        }
        _ => return None,
    };
    // Days since 1970, counting years from March so that leap days come last.
    let (y, m) = if mo > 2 { (y, mo - 3) } else { (y - 1, mo + 9) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d - 1 - 719_468;
    Some(days * DAY + h * 3600 + mi * 60 + sec - offset * 60)
}

fn civil(secs: i64) -> (i64, i64, i64) {
    let z = secs.div_euclid(DAY) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (
        yoe + era * 400 + i64::from(m <= 2),
        m,
        doy - (153 * mp + 2) / 5 + 1,
    )
}

/// `2026-12-28`, or the text itself when it is no timestamp.
pub fn date(s: &str) -> String {
    parse(s).map_or_else(|| s.to_string(), date_of)
}

pub fn date_of(secs: i64) -> String {
    let (y, m, d) = civil(secs);
    format!("{y:04}-{m:02}-{d:02}")
}

/// `2026-12-28 01:02 UTC`.
pub fn minute(s: &str) -> String {
    parse(s).map_or_else(
        || s.to_string(),
        |t| {
            let rest = t.rem_euclid(DAY);
            format!(
                "{} {:02}:{:02} UTC",
                date_of(t),
                rest / 3600,
                rest / 60 % 60
            )
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_timestamps() {
        assert_eq!(parse("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse("2024-02-29T12:00:00Z"), Some(1_709_208_000));
        assert_eq!(
            minute("2026-12-28T01:02:03.123456789Z"),
            "2026-12-28 01:02 UTC"
        );
        assert_eq!(minute("2026-12-28T01:02:03+02:00"), "2026-12-27 23:02 UTC");
        assert_eq!(date("2028-02-29T00:00:00Z"), "2028-02-29");
        assert_eq!(date("2100-03-01T00:00:00Z"), "2100-03-01");
        for broken in ["", "never", "2026-13-01T00:00:00Z", "2026-12-28T01:02:03"] {
            assert_eq!(parse(broken), None, "{broken}");
            assert_eq!(date(broken), broken);
        }
    }
}
