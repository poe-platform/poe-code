use super::{Budget, E, Result, Value};
use std::rc::Rc;
const DAY: f64 = 86_400_000.;
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
fn leap(y: i64) -> bool {
    y.rem_euclid(4) == 0 && (y.rem_euclid(100) != 0 || y.rem_euclid(400) == 0)
}
fn year_days(y: i64) -> i64 {
    365 * y + (y + 3).div_euclid(4) - (y + 99).div_euclid(100) + (y + 399).div_euclid(400)
}
fn month_days(y: i64, m: i64) -> i64 {
    match m {
        1 => {
            if leap(y) {
                29
            } else {
                28
            }
        }
        3 | 5 | 8 | 10 => 30,
        _ => 31,
    }
}
pub(crate) fn civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y + m.div_euclid(12);
    let m = m.rem_euclid(12);
    year_days(y) - year_days(1970) + (0..m).map(|m| month_days(y, m)).sum::<i64>() + d - 1
}
fn clip(ms: f64) -> f64 {
    if ms.is_finite() && ms.abs() <= 8.64e15 {
        ms.trunc() + 0.
    } else {
        f64::NAN
    }
}
fn make(args: &[f64]) -> f64 {
    if args.iter().any(|v| !v.is_finite()) {
        return f64::NAN;
    }
    let mut a = [0i64, 0, 1, 0, 0, 0, 0];
    for (i, v) in args.iter().take(7).enumerate() {
        if v.abs() > 1e12 {
            return f64::NAN;
        }
        a[i] = v.trunc() as i64
    }
    if (0..=99).contains(&a[0]) {
        a[0] += 1900
    }
    clip(
        civil(a[0], a[1], a[2]) as f64 * DAY
            + a[3] as f64 * 3_600_000.
            + a[4] as f64 * 60_000.
            + a[5] as f64 * 1000.
            + a[6] as f64,
    )
}
#[derive(Clone, Copy)]
pub(crate) struct Parts {
    pub(crate) y: i64,
    pub(crate) m: i64,
    pub(crate) d: i64,
    pub(crate) h: i64,
    pub(crate) min: i64,
    pub(crate) s: i64,
    pub(crate) ms: i64,
    pub(crate) days: i64,
}
pub(crate) fn parts(ms: f64) -> Option<Parts> {
    let ms = clip(ms);
    if ms.is_nan() {
        return None;
    }
    let days = (ms / DAY).floor() as i64;
    let mut lo = -300000i64;
    let mut hi = 300001i64;
    while lo + 1 < hi {
        let mid = (lo + hi).div_euclid(2);
        if civil(mid, 0, 1) <= days {
            lo = mid
        } else {
            hi = mid
        }
    }
    let y = lo;
    let mut ordinal = days - civil(y, 0, 1);
    let mut m = 0;
    while m < 11 && ordinal >= month_days(y, m) {
        ordinal -= month_days(y, m);
        m += 1
    }
    let time = (ms.rem_euclid(DAY)) as i64;
    Some(Parts {
        y,
        m,
        d: ordinal + 1,
        h: time / 3_600_000,
        min: time / 60_000 % 60,
        s: time / 1000 % 60,
        ms: time % 1000,
        days,
    })
}
pub(crate) fn timestamp(v: &E) -> f64 {
    match v {
        E::String(s) => {
            let s = String::from_utf16_lossy(s);
            let value = parse_iso(&s);
            if value.is_nan() {
                parse_legacy(&s)
            } else {
                value
            }
        }
        _ => clip(v.number()),
    }
}
fn parse_iso(s: &str) -> f64 {
    let s = s.trim();
    let (date, time) = s
        .split_once('T')
        .or_else(|| s.split_once(' '))
        .unwrap_or((s, ""));
    let mut fields = date.split('-');
    let Some(year) = fields.next().and_then(|s| s.parse::<i64>().ok()) else {
        return f64::NAN;
    };
    let month = fields.next().map_or(1, |s| s.parse::<i64>().unwrap_or(0));
    let day = fields.next().map_or(1, |s| s.parse::<i64>().unwrap_or(0));
    if fields.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return f64::NAN;
    }
    let mut time = time;
    let mut offset = 0.;
    if let Some(t) = time.strip_suffix('Z').or_else(|| time.strip_suffix('z')) {
        time = t
    } else if let Some(i) = time.find(['+', '-']) {
        let zone = &time[i + 1..];
        let digits = zone.replace(':', "");
        if digits.len() != 4 || !digits.bytes().all(|c| c.is_ascii_digit()) {
            return f64::NAN;
        }
        let h = digits[..2].parse::<f64>().unwrap();
        let m = digits[2..].parse::<f64>().unwrap();
        if h > 23. || m > 59. {
            return f64::NAN;
        }
        offset = (h * 60. + m) * 60_000. * if time.as_bytes()[i] == b'+' { 1. } else { -1. };
        time = &time[..i]
    }
    if !time
        .bytes()
        .all(|c| c.is_ascii_digit() || c == b':' || c == b'.')
    {
        return f64::NAN;
    }
    let mut t = time.split(':');
    let h = t
        .next()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.);
    let m = t.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.);
    let seconds = t.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.);
    if t.next().is_some()
        || h > 24.
        || m > 59.
        || seconds >= 60.
        || (h == 24. && (m != 0. || seconds != 0.))
    {
        return f64::NAN;
    }
    clip(
        civil(year, month - 1, day) as f64 * DAY + h * 3_600_000. + m * 60_000. + seconds * 1000.
            - offset,
    )
}
fn unit_specifier(units: &E, overrides: &E, budget: &mut Budget) -> Result<String> {
    const DEFAULTS: [(&str, &str); 16] = [
        ("year", "%Y "),
        ("quarter", "Q%q "),
        ("month", "%b "),
        ("week", "W%U "),
        ("isoweek", "W%V "),
        ("date", "%d "),
        ("day", "%a "),
        ("dayofyear", "%j "),
        ("hours", "%H:00"),
        ("minutes", "00:%M"),
        ("seconds", ":%S"),
        ("milliseconds", ".%L"),
        ("year-isoweek", "%G W%V "),
        ("year-month", "%Y-%m "),
        ("year-month-date", "%Y-%m-%d "),
        ("hours-minutes", "%H:%M"),
    ];
    let mut units = match units {
        E::Array(v) => v.borrow().values.iter().map(E::text).collect::<Vec<_>>(),
        E::Null | E::Undefined => vec![],
        v => vec![v.text()],
    };
    budget.charge(units.len().saturating_mul(units.len()).saturating_mul(16))?;
    if units.is_empty()
        || units
            .iter()
            .any(|u| !DEFAULTS[..12].iter().any(|(key, _)| key == u))
    {
        return Err("Invalid or missing time unit".into());
    }
    let has = |u: &str| units.iter().any(|v| v == u);
    let groups = usize::from(has("week") || has("isoweek") || has("day"))
        + usize::from(has("quarter") || has("month") || has("date"))
        + usize::from(has("dayofyear"));
    if groups > 1 || (has("week") && has("isoweek")) {
        return Err("Incompatible time units".into());
    }
    units.sort_by_key(|u| DEFAULTS.iter().position(|(key, _)| key == u).unwrap());
    let mut output = String::new();
    let mut start = 0;
    while start < units.len() {
        let mut found = false;
        for end in (start + 1..=units.len()).rev() {
            let key = units[start..end].join("-");
            let custom = if let E::Object(fields) = overrides {
                fields
                    .borrow()
                    .iter()
                    .find(|(k, _)| k.iter().copied().eq(key.encode_utf16()))
                    .map(|(_, v)| v.clone())
            } else {
                None
            };
            let value = match custom {
                Some(E::Null | E::Undefined) => None,
                Some(v) => Some(v.text()),
                None => DEFAULTS
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| (*v).to_owned()),
            };
            if let Some(value) = value {
                budget.charge(value.len())?;
                output.push_str(&value);
                start = end;
                found = true;
                break;
            }
        }
        if !found {
            return Err("Missing time unit format specifier".into());
        }
    }
    Ok(output.trim().into())
}

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "timeUnitSpecifier"
            | "utc"
            | "datetime"
            | "date"
            | "day"
            | "year"
            | "month"
            | "hours"
            | "minutes"
            | "seconds"
            | "milliseconds"
            | "time"
            | "timezoneoffset"
            | "utcdate"
            | "utcday"
            | "utcyear"
            | "utcmonth"
            | "utchours"
            | "utcminutes"
            | "utcseconds"
            | "utcmilliseconds"
            | "quarter"
            | "utcquarter"
            | "week"
            | "utcweek"
            | "dayofyear"
            | "utcdayofyear"
            | "isoweek"
            | "utcisoweek"
            | "timeOffset"
            | "utcOffset"
            | "timeSequence"
            | "utcSequence"
            | "timeFormat"
            | "utcFormat"
            | "timeParse"
            | "utcParse"
            | "monthFormat"
            | "monthAbbrevFormat"
            | "dayFormat"
            | "dayAbbrevFormat"
    )
}
pub(crate) fn call(name: &str, args: &[E], locale: &Value, budget: &mut Budget) -> Result<E> {
    let a = args.first().unwrap_or(&E::Undefined);
    let b = args.get(1).unwrap_or(&E::Undefined);
    if name == "timeUnitSpecifier" {
        return unit_specifier(a, b, budget).map(E::string);
    }
    if name == "utc" || name == "datetime" {
        let ms = if name == "datetime" && args.len() == 1 {
            match a {
                E::Array(_) => timestamp(&E::string(a.text())),
                _ => timestamp(a),
            }
        } else if args.is_empty() {
            f64::NAN
        } else {
            make(&args.iter().take(7).map(E::number).collect::<Vec<_>>())
        };
        return Ok(if name == "datetime" {
            E::Date(Rc::new(std::cell::Cell::new(ms)))
        } else {
            E::Number(ms)
        });
    }
    if matches!(
        name,
        "monthFormat" | "monthAbbrevFormat" | "dayFormat" | "dayAbbrevFormat"
    ) {
        let values = if name.starts_with("month") {
            MONTHS.as_slice()
        } else {
            DAYS.as_slice()
        };
        let n = a.number();
        if !n.is_finite() {
            return Ok(E::string(""));
        }
        let value = values[(n as i64).rem_euclid(values.len() as i64) as usize];
        return Ok(E::string(if name.contains("Abbrev") {
            &value[..3]
        } else {
            value
        }));
    }
    if name == "timeOffset" || name == "utcOffset" {
        return Ok(E::Date(Rc::new(std::cell::Cell::new(offset(
            &a.text(),
            timestamp(b),
            args.get(2).map_or(1., E::number),
        )?))));
    }
    if name == "timeSequence" || name == "utcSequence" {
        let unit = a.text();
        let start = timestamp(b);
        let stop = timestamp(args.get(2).unwrap_or(&E::Undefined));
        let step = args.get(3).map_or(1., E::number).floor();
        if !step.is_finite() || step <= 0. {
            return Err("Time sequence step must be positive".into());
        }
        let mut current = ceil(&unit, start)?;
        let mut values = Vec::new();
        while current < stop {
            budget.charge(1)?;
            budget.items(values.len() + 1)?;
            values.push(E::Date(Rc::new(std::cell::Cell::new(current))));
            let next = offset(&unit, current, step)?;
            if next <= current {
                return Err("Time sequence did not advance".into());
            }
            current = next
        }
        return Ok(E::array(values));
    }
    if name == "timeFormat" || name == "utcFormat" {
        return Ok(E::string(format_time(
            timestamp(a),
            &b.text(),
            locale,
            budget,
        )?));
    }
    if name == "timeParse" || name == "utcParse" {
        return Ok(
            match parse_time(&a.text(), &expand_pattern(&b.text(), locale, 0)?, locale) {
                Some(v) => E::Date(Rc::new(std::cell::Cell::new(v))),
                None => E::Null,
            },
        );
    }
    let ms = timestamp(a);
    if name == "time" {
        return Ok(E::Number(ms));
    }
    let Some(p) = parts(ms) else {
        return Ok(E::Number(f64::NAN));
    };
    let weekday = (p.days + 4).rem_euclid(7);
    let ordinal = p.days - civil(p.y, 0, 1) + 1;
    Ok(E::Number(match name {
        "date" | "utcdate" => p.d,
        "day" | "utcday" => weekday,
        "year" | "utcyear" => p.y,
        "month" | "utcmonth" => p.m,
        "hours" | "utchours" => p.h,
        "minutes" | "utcminutes" => p.min,
        "seconds" | "utcseconds" => p.s,
        "milliseconds" | "utcmilliseconds" => p.ms,
        "timezoneoffset" => 0,
        "quarter" | "utcquarter" => p.m / 3 + 1,
        "dayofyear" | "utcdayofyear" => ordinal,
        "week" | "utcweek" => (ordinal + 6 - weekday) / 7,
        "isoweek" | "utcisoweek" => iso_week(p).1,
        _ => return Err(format!("Unsupported date function: {name}")),
    } as f64))
}
pub(crate) fn offset(unit: &str, time: f64, step: f64) -> Result<f64> {
    let step = step.floor();
    let Some(p) = parts(time) else {
        return Ok(f64::NAN);
    };
    if !step.is_finite() || step.abs() > 1e9 {
        return Err("Invalid time offset".into());
    }
    Ok(clip(match unit {
        "millisecond" => time + step,
        "second" => time + step * 1000.,
        "minute" => time + step * 60000.,
        "hour" => time + step * 3600000.,
        "day" | "date" => time + step * DAY,
        "week" => time + step * 7. * DAY,
        "month" | "quarter" | "year" => {
            let months = step as i64
                * match unit {
                    "quarter" => 3,
                    "year" => 12,
                    _ => 1,
                };
            civil(p.y, p.m + months, p.d) as f64 * DAY + time.rem_euclid(DAY)
        }
        _ => return Err(format!("Unrecognized time interval: {unit}")),
    }))
}
pub(crate) fn ceil(unit: &str, time: f64) -> Result<f64> {
    let Some(p) = parts(time) else {
        return Ok(f64::NAN);
    };
    let floor = match unit {
        "millisecond" => time.floor(),
        "second" => (time / 1000.).floor() * 1000.,
        "minute" => (time / 60000.).floor() * 60000.,
        "hour" => (time / 3600000.).floor() * 3600000.,
        "day" | "date" => p.days as f64 * DAY,
        "week" => (p.days - (p.days + 4).rem_euclid(7)) as f64 * DAY,
        "month" => civil(p.y, p.m, 1) as f64 * DAY,
        "quarter" => civil(p.y, p.m / 3 * 3, 1) as f64 * DAY,
        "year" => civil(p.y, 0, 1) as f64 * DAY,
        _ => return Err(format!("Unrecognized time interval: {unit}")),
    };
    if floor < time {
        offset(unit, floor, 1.)
    } else {
        Ok(floor)
    }
}
pub(crate) fn iso_week(p: Parts) -> (i64, i64) {
    let weekday = (p.days + 3).rem_euclid(7);
    let thursday = p.days + 3 - weekday;
    let year = parts(thursday as f64 * DAY).unwrap().y;
    let jan4 = civil(year, 0, 4);
    let first = jan4 - (jan4 + 3).rem_euclid(7);
    (year, (p.days - first).div_euclid(7) + 1)
}
fn format_time(time: f64, pattern: &str, locale: &Value, budget: &mut Budget) -> Result<String> {
    let expanded = expand_pattern(pattern, locale, 0)?;
    let pattern = expanded.as_str();
    let Some(p) = parts(time) else {
        return Ok("Invalid Date".into());
    };
    let mut out = String::new();
    let mut chars = pattern.chars();
    let weekday = (p.days + 4).rem_euclid(7);
    let ordinal = p.days - civil(p.y, 0, 1) + 1;
    while let Some(c) = chars.next() {
        budget.charge(1)?;
        if c != '%' {
            out.push(c);
            continue;
        }
        let Some(mut c) = chars.next() else { break };
        let mut padding = '0';
        if matches!(c, '-' | '_' | '0') {
            padding = if c == '_' {
                ' '
            } else if c == '-' {
                '\0'
            } else {
                '0'
            };
            c = chars.next().unwrap_or('%')
        }
        let (number, width) = match c {
            'Y' => (p.y, 4),
            'y' => (p.y.rem_euclid(100), 2),
            'm' => (p.m + 1, 2),
            'd' => (p.d, 2),
            'e' => {
                if padding == '0' {
                    padding = ' '
                }
                (p.d, 2)
            }
            'H' => (p.h, 2),
            'I' => ((p.h + 11) % 12 + 1, 2),
            'M' => (p.min, 2),
            'S' => (p.s, 2),
            'L' => (p.ms, 3),
            'f' => (p.ms * 1000, 6),
            'j' => (ordinal, 3),
            'w' => (weekday, 1),
            'u' => ((weekday + 6) % 7 + 1, 1),
            'U' => ((ordinal + 6 - weekday) / 7, 2),
            'W' => ((ordinal + 6 - (weekday + 6) % 7) / 7, 2),
            'V' => (iso_week(p).1, 2),
            'G' => (iso_week(p).0, 4),
            'g' => (iso_week(p).0.rem_euclid(100), 2),
            'Q' => (time as i64, 0),
            's' => ((time / 1000.).floor() as i64, 0),
            _ => {
                let value = match c {
                    'a' => locale_names(locale, 'a')[weekday as usize].clone(),
                    'A' => locale_names(locale, 'A')[weekday as usize].clone(),
                    'b' => locale_names(locale, 'b')[p.m as usize].clone(),
                    'B' => locale_names(locale, 'B')[p.m as usize].clone(),
                    'p' => locale_names(locale, 'p')[usize::from(p.h >= 12)].clone(),
                    'Z' => "+0000".into(),
                    'c' => format_time(time, "%x, %X", locale, budget)?,
                    'x' => format_time(time, "%-m/%-d/%Y", locale, budget)?,
                    'X' => format_time(time, "%-I:%M:%S %p", locale, budget)?,
                    '%' => "%".into(),
                    _ => c.to_string(),
                };
                out.push_str(&value);
                continue;
            }
        };
        let value = number.to_string();
        if padding != '\0' && value.len() < width {
            out.extend(std::iter::repeat_n(padding, width - value.len()))
        }
        out.push_str(&value)
    }
    budget.charge(out.len())?;
    Ok(out)
}
fn parse_time(text: &str, pattern: &str, locale: &Value) -> Option<f64> {
    let mut pos = 0;
    let mut chars = pattern.chars();
    let mut values = [1900., 0., 1., 0., 0., 0., 0.];
    let mut afternoon = None;
    let mut epoch = None;
    while let Some(c) = chars.next() {
        if c != '%' {
            if !text[pos..].starts_with(c) {
                return None;
            }
            pos += c.len_utf8();
            continue;
        }
        let mut c = chars.next()?;
        if matches!(c, '-' | '_' | '0') {
            c = chars.next()?
        }
        if c == '%' {
            if text.as_bytes().get(pos) != Some(&b'%') {
                return None;
            }
            pos += 1;
            continue;
        }
        if matches!(c, 'b' | 'B' | 'a' | 'A' | 'p') {
            let choices = locale_names(locale, c);
            let (index, word) = choices.iter().enumerate().find(|(_, v)| {
                text[pos..]
                    .get(..v.len())
                    .is_some_and(|s| s.to_lowercase() == v.to_lowercase())
            })?;
            pos += word.len();
            if c == 'b' || c == 'B' {
                values[1] = index as f64
            } else if c == 'p' {
                afternoon = Some(index == 1)
            }
            continue;
        }
        let max = match c {
            'Y' => 4,
            'y' | 'm' | 'd' | 'e' | 'H' | 'I' | 'M' | 'S' => 2,
            'L' | 'j' => 3,
            'f' => 6,
            'Q' | 's' => 20,
            _ => return None,
        };
        while text.as_bytes().get(pos) == Some(&b' ') {
            pos += 1
        }
        let start = pos;
        if (c == 'Q' || c == 's') && text.as_bytes().get(pos) == Some(&b'-') {
            pos += 1
        }
        let digits = pos;
        while pos - digits < max && text.as_bytes().get(pos).is_some_and(u8::is_ascii_digit) {
            pos += 1
        }
        if pos == digits {
            return None;
        }
        let n = text[start..pos].parse::<f64>().ok()?;
        match c {
            'Y' => values[0] = n,
            'y' => values[0] = n + if n >= 69. { 1900. } else { 2000. },
            'm' => values[1] = n - 1.,
            'd' | 'e' => values[2] = n,
            'j' => {
                values[1] = 0.;
                values[2] = n
            }
            'H' | 'I' => values[3] = n,
            'M' => values[4] = n,
            'S' => values[5] = n,
            'L' => values[6] = n,
            'f' => values[6] = (n / 1000.).floor(),
            'Q' => epoch = Some(n),
            's' => epoch = Some(n * 1000.),
            _ => return None,
        }
    }
    if pos != text.len() {
        return None;
    }
    if let Some(pm) = afternoon {
        values[3] = values[3] % 12. + if pm { 12. } else { 0. }
    }
    Some(epoch.unwrap_or_else(|| {
        let year = values[0];
        let mut time = make(&values);
        if (0. ..100.).contains(&year) {
            time += (civil(year as i64, 0, 1) - civil(year as i64 + 1900, 0, 1)) as f64 * DAY
        }
        time
    }))
}

fn locale_names(locale: &Value, kind: char) -> Vec<String> {
    let (name, defaults, short) = match kind {
        'a' => ("shortDays", DAYS.as_slice(), true),
        'A' => ("days", DAYS.as_slice(), false),
        'b' => ("shortMonths", MONTHS.as_slice(), true),
        'B' => ("months", MONTHS.as_slice(), false),
        _ => ("periods", ["AM", "PM"].as_slice(), false),
    };
    if let Some(Value::Array(values)) = locale.get(name)
        && values.len() == defaults.len()
    {
        return values.iter().map(crate::value::text).collect();
    }
    defaults
        .iter()
        .map(|s| {
            if short {
                s[..3].to_string()
            } else {
                (*s).to_string()
            }
        })
        .collect()
}
fn expand_pattern(pattern: &str, locale: &Value, depth: usize) -> Result<String> {
    if depth > 16 {
        return Err("Recursive time locale format".into());
    }
    let mut chars = pattern.chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        let Some(c) = chars.next() else {
            out.push('%');
            break;
        };
        let choice = match c {
            'c' => Some(("dateTime", "%x, %X")),
            'x' => Some(("date", "%-m/%-d/%Y")),
            'X' => Some(("time", "%-I:%M:%S %p")),
            _ => None,
        };
        if let Some((key, default)) = choice {
            let child = locale
                .get(key)
                .map(crate::value::text)
                .unwrap_or_else(|| default.into());
            out.push_str(&expand_pattern(&child, locale, depth + 1)?)
        } else {
            out.push('%');
            out.push(c)
        }
    }
    Ok(out)
}

fn parse_legacy(source: &str) -> f64 {
    let mut cleaned = String::new();
    let mut comments = 0usize;
    for ch in source.chars() {
        match ch {
            '(' => comments += 1,
            ')' if comments > 0 => comments -= 1,
            _ if comments == 0 => cleaned.push(ch),
            _ => {}
        }
    }
    let tokens = cleaned
        .split(|c: char| c.is_whitespace() || c == ',' || c == '/')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let mut date = Vec::new();
    let mut month = None;
    let mut time = [0., 0., 0.];
    let mut have_time = false;
    let mut offset = 0.;
    let mut period = None;
    for token in tokens {
        let token = token.to_ascii_lowercase();
        if let Some(i) = MONTHS
            .iter()
            .position(|m| token.len() >= 3 && m.to_ascii_lowercase().starts_with(&token))
        {
            if month.replace(i as i64 + 1).is_some() {
                return f64::NAN;
            }
            continue;
        }
        if DAYS
            .iter()
            .any(|d| token.len() >= 3 && d.to_ascii_lowercase().starts_with(&token))
        {
            continue;
        }
        if token == "am" || token == "pm" {
            period = Some(token == "pm");
            continue;
        }
        let named_offset = match token.as_str() {
            "ut" | "utc" | "gmt" | "z" => Some(0.),
            "est" => Some(-300.),
            "edt" => Some(-240.),
            "cst" => Some(-360.),
            "cdt" => Some(-300.),
            "mst" => Some(-420.),
            "mdt" => Some(-360.),
            "pst" => Some(-480.),
            "pdt" => Some(-420.),
            _ => None,
        };
        if let Some(value) = named_offset {
            offset = value;
            continue;
        }
        let zone = token
            .strip_prefix("gmt")
            .or_else(|| token.strip_prefix("utc"))
            .unwrap_or(&token);
        if zone.starts_with('+') || zone.starts_with('-') {
            let sign = if zone.starts_with('-') { -1. } else { 1. };
            let digits = zone[1..].replace(':', "");
            if !digits.bytes().all(|b| b.is_ascii_digit()) || digits.len() > 4 {
                return f64::NAN;
            }
            let value = digits.parse::<i64>().unwrap_or(-1);
            if value < 0 {
                return f64::NAN;
            }
            let (hours, minutes) = if digits.len() <= 2 {
                (value, 0)
            } else {
                (value / 100, value % 100)
            };
            if hours > 23 || minutes > 59 {
                return f64::NAN;
            }
            offset = sign * (hours * 60 + minutes) as f64;
            continue;
        }
        if token.contains(':') {
            if have_time {
                return f64::NAN;
            }
            let parts = token.split(':').collect::<Vec<_>>();
            if !(2..=3).contains(&parts.len()) {
                return f64::NAN;
            }
            for (i, part) in parts.iter().enumerate() {
                let Ok(value) = part.parse::<f64>() else {
                    return f64::NAN;
                };
                time[i] = value;
            }
            have_time = true;
            continue;
        }
        for component in token.split('-') {
            let Ok(value) = component.parse::<i64>() else {
                return f64::NAN;
            };
            date.push(value);
        }
    }
    let (mut year, month, day) = if let Some(month) = month {
        if date.len() != 2 {
            return f64::NAN;
        }
        if date[0] > 31 {
            (date[0], month, date[1])
        } else {
            (date[1], month, date[0])
        }
    } else {
        if date.len() != 3 {
            return f64::NAN;
        }
        if date[0] > 31 {
            (date[0], date[1], date[2])
        } else {
            (date[2], date[0], date[1])
        }
    };
    if (0..100).contains(&year) {
        year += if year < 50 { 2000 } else { 1900 };
    }
    if let Some(pm) = period {
        if time[0] < 1. || time[0] > 12. {
            return f64::NAN;
        }
        time[0] = time[0] % 12. + if pm { 12. } else { 0. };
    }
    if !(-300000..=300000).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0. ..24.).contains(&time[0])
        || !(0. ..60.).contains(&time[1])
        || !(0. ..60.).contains(&time[2])
    {
        return f64::NAN;
    }
    clip(
        civil(year, month - 1, day) as f64 * DAY
            + time[0] * 3600000.
            + time[1] * 60000.
            + time[2] * 1000.
            - offset * 60000.,
    )
}

#[cfg(test)]
mod unit_specifier_tests {
    use super::*;
    #[test]
    fn unit_specifiers_match_upstream_longest_patterns_and_overrides() {
        for (units, custom, expected) in [
            (vec!["date", "year", "month"], vec![], "%Y-%m-%d"),
            (vec!["year", "isoweek"], vec![], "%G W%V"),
            (
                vec!["hours", "minutes", "seconds", "milliseconds"],
                vec![],
                "%H:%M:%S.%L",
            ),
            (vec!["hours"], vec![("hours", "%H")], "%H"),
            (
                vec!["year", "month", "date"],
                vec![("year-month-date", "%d/%m/%Y")],
                "%d/%m/%Y",
            ),
            (vec!["day", "hours"], vec![], "%a %H:00"),
        ] {
            assert!(supports("timeUnitSpecifier"));
            let args = [
                E::array(units.into_iter().map(E::string).collect()),
                E::Object(Rc::new(std::cell::RefCell::new(
                    custom
                        .into_iter()
                        .map(|(k, v)| (k.encode_utf16().collect(), E::string(v)))
                        .collect(),
                ))),
            ];
            let result = call(
                "timeUnitSpecifier",
                &args,
                &Value::Null,
                &mut Budget::new(10000, 100),
            )
            .unwrap();
            assert_eq!(result.text(), expected);
        }
        for units in [
            vec![],
            vec!["bogus"],
            vec!["month", "week"],
            vec!["week", "isoweek"],
        ] {
            let args = [E::array(units.into_iter().map(E::string).collect())];
            assert!(
                call(
                    "timeUnitSpecifier",
                    &args,
                    &Value::Null,
                    &mut Budget::new(10000, 100)
                )
                .is_err()
            );
        }
    }
}
