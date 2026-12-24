use super::JVal;

// Match go-yaml's four Go time layouts without normalizing invalid fields.
pub(in super::super) fn is_timestamp(text: &str) -> bool {
    fn digits(bytes: &[u8], at: &mut usize, min: usize, max: usize) -> Option<u32> {
        let start = *at;
        let mut value = 0;
        while *at - start < max && bytes.get(*at).is_some_and(u8::is_ascii_digit) {
            value = value * 10 + u32::from(bytes[*at] - b'0');
            *at += 1;
        }
        (*at - start >= min).then_some(value)
    }
    fn take(bytes: &[u8], at: &mut usize, ch: u8) -> bool {
        if bytes.get(*at) != Some(&ch) {
            return false;
        }
        *at += 1;
        true
    }
    let bytes = text.as_bytes();
    let mut at = 0;
    let Some(year) = digits(bytes, &mut at, 4, 4) else {
        return false;
    };
    if !take(bytes, &mut at, b'-') {
        return false;
    }
    let Some(month @ 1..=12) = digits(bytes, &mut at, 1, 2) else {
        return false;
    };
    if !take(bytes, &mut at, b'-') {
        return false;
    }
    let Some(day) = digits(bytes, &mut at, 1, 2) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if day == 0 || day > days[month as usize - 1] {
        return false;
    }
    if at == bytes.len() {
        return true;
    }
    let zoned = take(bytes, &mut at, b'T') || take(bytes, &mut at, b't');
    if !zoned {
        if !take(bytes, &mut at, b' ') {
            return false;
        }
        while take(bytes, &mut at, b' ') {}
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=23)) || !take(bytes, &mut at, b':') {
        return false;
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=59)) || !take(bytes, &mut at, b':') {
        return false;
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=59)) {
        return false;
    }
    if take(bytes, &mut at, b'.') || take(bytes, &mut at, b',') {
        let start = at;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        if at == start {
            return false;
        }
    }
    if zoned && !take(bytes, &mut at, b'Z') {
        if !take(bytes, &mut at, b'+') && !take(bytes, &mut at, b'-') {
            return false;
        }
        if !matches!(digits(bytes, &mut at, 2, 2), Some(0..=24)) || !take(bytes, &mut at, b':') {
            return false;
        }
        if !matches!(digits(bytes, &mut at, 2, 2), Some(0..=60)) {
            return false;
        }
    }
    at == bytes.len()
}

pub(super) struct DateTime {
    pub(super) year: i64,
    pub(super) month: i64,
    pub(super) day: i64,
    pub(super) hour: i128,
    pub(super) minute: i128,
    pub(super) second: i128,
    pub(super) nanos: i128,
    pub(super) zone: String,
}

impl DateTime {
    pub(super) fn parse(text: &str) -> Result<Self, String> {
        let fail_date = |rest: &str, layout: &str| -> String {
            format!(
                "parsing time {} as \"2006-01-02\": cannot parse {} as {}",
                JVal::Str((text).to_owned()).to_json_string(true, false, 0),
                JVal::Str((rest).to_owned()).to_json_string(true, false, 0),
                JVal::Str((layout).to_owned()).to_json_string(true, false, 0)
            )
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
                ));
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
                ));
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
            ));
        }
        Ok(Self {
            year: parts[0],
            month: parts[1],
            day: parts[2],
            hour,
            minute,
            second,
            nanos,
            zone,
        })
    }
}
