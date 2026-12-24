use super::{Candidate, JVal, JqFault, charge, timestamp::DateTime};
use crate::commands::coreutils::{civil_from_days, days_from_civil};
use std::rc::Rc;

fn duration(source: &str, subtract: bool) -> Result<i128, JqFault> {
    let text = if subtract {
        source
            .strip_prefix('-')
            .map_or_else(|| format!("-{source}"), str::to_owned)
    } else {
        source.to_owned()
    };
    let fail = |reason: &str| -> JqFault {
        format!(
            "unable to parse duration [{source}]: time: {reason} {}",
            JVal::Str((&text).to_owned()).to_json_string(true, false, 0)
        )
        .into()
    };
    let invalid = || fail("invalid duration");
    let bytes = text.as_bytes();
    let negative = text.starts_with('-');
    let mut at = usize::from(text.starts_with(['-', '+']));
    if &text[at..] == "0" {
        return Ok(0);
    }
    if at == bytes.len() {
        return Err(invalid());
    }
    let limit = 1u64 << 63;
    let mut total = 0u128;
    while at < bytes.len() {
        let start = at;
        let mut whole = 0u64;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            whole = whole
                .checked_mul(10)
                .and_then(|v| v.checked_add(u64::from(bytes[at] - b'0')))
                .filter(|v| *v <= limit)
                .ok_or_else(invalid)?;
            at += 1;
        }
        let pre = at != start;
        let (mut fraction, mut scale) = (0u64, 1f64);
        let (mut post, mut overflow) = (false, false);
        if bytes.get(at) == Some(&b'.') {
            at += 1;
            while bytes.get(at).is_some_and(u8::is_ascii_digit) {
                post = true;
                let next = fraction
                    .checked_mul(10)
                    .and_then(|v| v.checked_add(u64::from(bytes[at] - b'0')))
                    .filter(|v| *v <= limit);
                if let Some(next) = next.filter(|_| !overflow) {
                    fraction = next;
                    scale *= 10.;
                } else {
                    overflow = true;
                }
                at += 1;
            }
        }
        if !pre && !post {
            return Err(invalid());
        }
        let start = at;
        while bytes
            .get(at)
            .is_some_and(|b| *b != b'.' && !b.is_ascii_digit())
        {
            at += 1;
        }
        if start == at {
            return Err(fail("missing unit in duration"));
        }
        let unit = match &text[start..at] {
            "ns" => 1u64,
            "us" | "µs" | "μs" => 1_000,
            "ms" => 1_000_000,
            "s" => 1_000_000_000,
            "m" => 60_000_000_000,
            "h" => 3_600_000_000_000,
            unit => {
                return Err(fail(&format!(
                    "unknown unit {} in duration",
                    JVal::Str((unit).to_owned()).to_json_string(true, false, 0)
                )));
            }
        };
        total += u128::from(whole) * u128::from(unit)
            + (fraction as f64 * (unit as f64 / scale)) as u128;
        if total > u128::from(limit) {
            return Err(invalid());
        }
    }
    if !negative && total == u128::from(limit) {
        return Err(invalid());
    }
    Ok(if negative {
        -(total as i128)
    } else {
        total as i128
    })
}

fn shift(text: &str, delta: i128) -> Result<String, JqFault> {
    let DateTime {
        year,
        month,
        day,
        hour,
        minute,
        second,
        nanos,
        zone,
    } = DateTime::parse(text)?;
    let day = days_from_civil(year, month, day);
    let shifted = ((i128::from(day) * 86400 + hour * 3600 + minute * 60 + second) * 1_000_000_000
        + nanos
        + delta)
        .div_euclid(1_000_000_000);
    let (year, month, day) = civil_from_days(shifted.div_euclid(86400) as i64);
    let clock = shifted.rem_euclid(86400);
    Ok(format!(
        "{}{:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}{zone}",
        if year < 0 { "-" } else { "" },
        year.abs(),
        clock / 3600,
        clock / 60 % 60,
        clock % 60
    ))
}

pub(super) fn arithmetic(
    left: &Candidate,
    right: &Candidate,
    op: &str,
    max_bytes: usize,
) -> Result<Option<Candidate>, JqFault> {
    if !matches!(op, "+" | "-") || left.assignment_tag() != "!!timestamp" {
        return Ok(None);
    }
    if matches!(&*right.value, JVal::Array(_) | JVal::Object(_)) {
        return Err(if op == "+" {
            format!(
                "{} ({}) cannot be added to a !!timestamp ({})",
                right.assignment_tag(),
                right.nice_path(),
                left.nice_path()
            )
        } else {
            format!(
                "{} ({}) cannot be subtracted from !!timestamp",
                right.assignment_tag(),
                right.nice_path()
            )
        }
        .into());
    }
    let rhs = right
        .scalar_spelling()
        .map_or_else(|| right.value.to_raw_string(true, false), str::to_owned);
    let text = left
        .scalar_spelling()
        .map_or_else(|| left.value.to_raw_string(true, false), str::to_owned);
    let text = shift(&text, duration(&rhs, op == "-")?)?;
    let value = JVal::Str(text.clone());
    let mut remaining = max_bytes;
    charge(&value, &mut remaining)?;
    let mut style = left.style.as_deref().cloned().unwrap_or_default();
    style.bytes = style
        .bytes
        .saturating_sub(style.typed.as_ref().map_or(0, |(_, text)| text.len()))
        .saturating_sub(style.scalar_text.as_ref().map_or(0, |text| text.len()))
        .saturating_add(text.len());
    style.typed = Some(("!!timestamp", text));
    style.scalar_text = None;
    if style.bytes > remaining {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(Some(Candidate {
        source: None,
        value: Rc::new(value),
        style: Some(Rc::new(style)),
        scalar_text: None,
        root: false,
        ..left.clone()
    }))
}
