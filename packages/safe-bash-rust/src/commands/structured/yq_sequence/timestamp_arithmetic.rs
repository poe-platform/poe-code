use super::{Candidate, JVal, JqFault, charge, timestamp::is_timestamp};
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
    let fail_date = |rest: &str, layout: &str| -> JqFault {
        format!(
            "parsing time {} as \"2006-01-02\": cannot parse {} as {}",
            JVal::Str((text).to_owned()).to_json_string(true, false, 0),
            JVal::Str((rest).to_owned()).to_json_string(true, false, 0),
            JVal::Str((layout).to_owned()).to_json_string(true, false, 0)
        )
        .into()
    };
    let mut parts = Vec::<i64>::new();
    let mut at = 0;
    for layout in ["2006", "-", "01", "-", "02"] {
        let part = text.get(at..at + layout.len()).unwrap_or("");
        if if layout == "-" {
            part != "-"
        } else {
            part.len() != layout.len() || !part.bytes().all(|b| b.is_ascii_digit())
        } {
            return Err(fail_date(text.get(at..).unwrap_or(""), layout));
        }
        at += layout.len();
        if layout != "-" {
            parts.push(part.parse().unwrap());
        }
        if layout == "01" && !(1..=12).contains(&parts[1]) {
            return Err(format!(
                "parsing time {}: month out of range",
                JVal::Str(text.to_owned()).to_json_string(true, false, 0)
            )
            .into());
        }
    }
    let (mut hour, mut minute, mut second, mut nanos) = (0i128, 0i128, 0i128, 0i128);
    let mut zone = "Z".to_owned();
    if text.len() > 10 {
        let time = text.get(11..).unwrap_or("");
        let zone_at = time.find(['Z', '+', '-']).unwrap_or(time.len());
        let clock = time[..zone_at].replace(',', ".");
        let clock: Vec<_> = clock.split(':').collect();
        let seconds: Vec<_> = clock.get(2).copied().unwrap_or("").split('.').collect();
        if text.as_bytes()[10] != b'T'
            || !is_timestamp(text)
            || clock.get(1).is_none_or(|v| v.len() != 2)
            || seconds[0].len() != 2
        {
            return Err(format!(
                "parsing time {}: extra text: {}",
                JVal::Str((text).to_owned()).to_json_string(true, false, 0),
                JVal::Str((&text[10..]).to_owned()).to_json_string(true, false, 0)
            )
            .into());
        }
        hour = clock[0].parse().unwrap();
        minute = clock[1].parse().unwrap();
        second = seconds[0].parse().unwrap();
        if let Some(fraction) = seconds.get(1) {
            for b in fraction
                .bytes()
                .take(9)
                .chain(std::iter::repeat(b'0'))
                .take(9)
            {
                nanos = nanos * 10 + i128::from(b - b'0');
            }
        }
        zone = time[zone_at..].to_owned();
        if zone != "Z" {
            let offset =
                zone[1..3].parse::<u32>().unwrap() * 60 + zone[4..].parse::<u32>().unwrap();
            zone = if offset == 0 {
                "Z".to_owned()
            } else {
                format!("{}{:02}:{:02}", &zone[..1], offset / 60, offset % 60)
            };
        }
    }
    if !is_timestamp(&text[..10]) {
        return Err(format!(
            "parsing time {}: day out of range",
            JVal::Str(text.to_owned()).to_json_string(true, false, 0)
        )
        .into());
    }
    let day = days_from_civil(parts[0], parts[1], parts[2]);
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
