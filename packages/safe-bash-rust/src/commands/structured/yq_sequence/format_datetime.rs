use super::{Candidate, JVal, JqFault, JqScope, charge, timestamp::DateTime};
use crate::commands::coreutils::days_from_civil;
use std::{borrow::Cow, rc::Rc};

fn scalar_text(candidate: &Candidate) -> Cow<'_, str> {
    candidate
        .style
        .as_ref()
        .and_then(|style| style.alias.as_ref().map(|alias| alias.name.as_str()))
        .or_else(|| candidate.scalar_spelling())
        .map(Cow::Borrowed)
        .unwrap_or_else(|| match &*candidate.value {
            JVal::Array(_) | JVal::Object(_) => Cow::Borrowed(""),
            JVal::Str(text) => Cow::Borrowed(text),
            value => Cow::Owned(value.to_raw_string(true, false)),
        })
}

pub(super) fn apply(
    input: &Candidate,
    layout: &Candidate,
    vars: &JqScope<'_>,
) -> Result<Candidate, JqFault> {
    let source = scalar_text(input);
    let layout = scalar_text(layout);
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(source.len().saturating_add(layout.len()).max(1))
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let date = DateTime::parse(&source).map_err(|error| {
        format!(
            "could not parse datetime of [{}]: {error}",
            input
                .native_path()
                .iter()
                .map(|part| part.to_raw_string(true, false))
                .collect::<Vec<_>>()
                .join(" ")
        )
    })?;
    let day = days_from_civil(date.year, date.month, date.day);
    let year_day = day - days_from_civil(date.year, 1, 1) + 1;
    let month = [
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
    ][date.month as usize - 1];
    let weekday = [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
    ][(day + 4).rem_euclid(7) as usize];
    let mut remaining = vars.max_value_bytes;
    charge(&JVal::Null, &mut remaining)?;
    let mut text = String::new();
    let mut rest = layout.as_ref();
    while !rest.is_empty() {
        let mut consumed = 0;
        let mut part = String::new();
        // Go fractions use a run of zeroes (fixed) or nines (trimmed), up to nanos.
        let bytes = rest.as_bytes();
        if matches!(bytes[0], b'.' | b',') && matches!(bytes.get(1), Some(b'0' | b'9')) {
            let count = bytes[1..].iter().take_while(|&&b| b == bytes[1]).count();
            if !bytes.get(count + 1).is_some_and(u8::is_ascii_digit) {
                let fraction = format!("{:09}", date.nanos);
                let fraction = &fraction[..count.min(9)];
                let fraction = if bytes[1] == b'9' {
                    fraction.trim_end_matches('0')
                } else {
                    fraction
                };
                if !fraction.is_empty() {
                    part.push(bytes[0] as char);
                    part.push_str(fraction);
                }
                consumed = count + 1;
            }
        }
        if consumed == 0 {
            let token = [
                "January",
                "Monday",
                "Z07:00:00",
                "-07:00:00",
                "Z070000",
                "-070000",
                "Z07:00",
                "-07:00",
                "2006",
                "Z0700",
                "-0700",
                "__2",
                "002",
                "Jan",
                "Mon",
                "MST",
                "Z07",
                "-07",
                "01",
                "02",
                "03",
                "04",
                "05",
                "06",
                "15",
                "_2",
                "PM",
                "pm",
                "1",
                "2",
                "3",
                "4",
                "5",
            ]
            .into_iter()
            .find(|token| {
                rest.starts_with(token)
                    && !(matches!(*token, "Jan" | "Mon")
                        && rest
                            .as_bytes()
                            .get(token.len())
                            .is_some_and(u8::is_ascii_lowercase))
                    && !(*token == "_2" && rest.starts_with("_2006"))
            });
            if let Some(token) = token {
                consumed = token.len();
                part = match token {
                    "2006" => format!("{:04}", date.year),
                    "06" => format!("{:02}", date.year % 100),
                    "January" => month.to_owned(),
                    "Jan" => month[..3].to_owned(),
                    "Monday" => weekday.to_owned(),
                    "Mon" => weekday[..3].to_owned(),
                    "01" => format!("{:02}", date.month),
                    "1" => date.month.to_string(),
                    "02" => format!("{:02}", date.day),
                    "2" => date.day.to_string(),
                    "_2" => format!("{:2}", date.day),
                    "002" => format!("{year_day:03}"),
                    "__2" => format!("{year_day:3}"),
                    "15" => format!("{:02}", date.hour),
                    "03" => format!("{:02}", (date.hour + 11) % 12 + 1),
                    "3" => ((date.hour + 11) % 12 + 1).to_string(),
                    "04" => format!("{:02}", date.minute),
                    "4" => date.minute.to_string(),
                    "05" => format!("{:02}", date.second),
                    "5" => date.second.to_string(),
                    "PM" => if date.hour < 12 { "AM" } else { "PM" }.to_owned(),
                    "pm" => if date.hour < 12 { "am" } else { "pm" }.to_owned(),
                    "MST" => {
                        if date.zone == "Z" {
                            "UTC".to_owned()
                        } else {
                            date.zone.replace(':', "")
                        }
                    }
                    _ if token.starts_with('Z') && date.zone == "Z" => "Z".to_owned(),
                    _ => {
                        let zone = if date.zone == "Z" {
                            "+00:00"
                        } else {
                            &date.zone
                        };
                        let separator = if token.contains(':') { ":" } else { "" };
                        let mut result = zone[..3].to_owned();
                        if token.len() > 3 {
                            result.push_str(separator);
                            result.push_str(&zone[4..]);
                        }
                        if token.len() > 6 {
                            result.push_str(separator);
                            result.push_str("00");
                        }
                        result
                    }
                };
            } else {
                let ch = rest.chars().next().unwrap();
                part.push(ch);
                consumed = ch.len_utf8();
            }
        }
        remaining = remaining
            .checked_sub(part.len())
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        text.push_str(&part);
        rest = &rest[consumed..];
    }
    let mut result = Candidate {
        source: None,
        value: Rc::new(JVal::Str(text)),
        path: input.replacement_path(),
        key_node: None,
        parsed_children: false,
        style: None,
        scalar_text: None,
        missing: false,
        root: false,
        ..input.clone()
    };
    let JVal::Str(text) = &*result.value else {
        unreachable!()
    };
    let tag = if text.is_empty() {
        "!!null".to_owned()
    } else {
        result.guessed_tag(text, "").into_owned()
    };
    result.set_tag(&tag);
    if result
        .style
        .as_ref()
        .is_some_and(|style| style.bytes > remaining)
    {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(result)
}
