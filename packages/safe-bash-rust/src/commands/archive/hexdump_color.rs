#[derive(Clone)]
enum Value {
    Number(u64),
    Text(Vec<u8>),
}

#[derive(Clone)]
pub(super) struct Color {
    sequence: &'static str,
    invert: bool,
    value: Option<Value>,
    start: Option<usize>,
    end: Option<usize>,
}

pub(super) fn parse(text: &str, bytes: usize) -> Result<Vec<Color>, String> {
    let fail = || format!("bad color unit: {text}");
    let integer = |value: &str, radix: u32| {
        if value.is_empty() || !value.chars().all(|ch| ch.is_digit(radix)) {
            return Err(fail());
        }
        u64::from_str_radix(value, radix).map_err(|_| fail())
    };
    let offset = |value| usize::try_from(integer(value, 10)?).map_err(|_| fail());
    let mut colors = Vec::new();
    for unit in text.split(',') {
        let invert = unit.starts_with('!');
        let unit = unit.strip_prefix('!').unwrap_or(unit);
        let (condition, range) = unit
            .rsplit_once('@')
            .map_or((unit, None), |(a, b)| (a, Some(b)));
        let (name, value) = condition
            .split_once(':')
            .map_or((condition, None), |(a, b)| (a, Some(b)));
        let sequence = match name {
            "black" => "\x1b[30m",
            "red" => "\x1b[31m",
            "green" => "\x1b[32m",
            "yellow" => "\x1b[33m",
            "blue" => "\x1b[34m",
            "magenta" => "\x1b[35m",
            "cyan" => "\x1b[36m",
            "white" => "\x1b[37m",
            // util-linux ignores the whole list if a color is unknown.
            _ => return Ok(Vec::new()),
        };
        let value = value
            .map(|value| {
                if let Some(hex) = value
                    .strip_prefix("0x")
                    .or_else(|| value.strip_prefix("0X"))
                {
                    integer(hex, 16).map(Value::Number)
                } else if value.starts_with('0') {
                    integer(value, 8).map(Value::Number)
                } else {
                    Ok(Value::Text(value.as_bytes().to_vec()))
                }
            })
            .transpose()?;
        let (start, end) = if let Some(range) = range {
            if let Some((start, end)) = range.split_once('-') {
                let (start, end) = (offset(start)?, offset(end)?);
                if end < start || bytes == 0 {
                    return Err(fail());
                }
                (Some(start), Some(end))
            } else {
                (Some(offset(range)?), None)
            }
        } else {
            (None, None)
        };
        let count = end.map_or(bytes, |end| (end - start.unwrap()) % bytes + 1);
        if let Some(Value::Text(value)) = &value
            && value.len() != count
        {
            return Err(fail());
        }
        colors.push(Color {
            sequence,
            invert,
            value,
            start,
            end,
        });
    }
    Ok(colors)
}

pub(super) fn sequence(
    colors: &[Color],
    block: &[u8],
    position: usize,
    used: usize,
    address: usize,
    bytes: usize,
) -> &'static str {
    let current = address + position;
    for color in colors {
        let mut start = color.start.unwrap_or(current);
        let mut count = bytes;
        if let Some(end) = color.end {
            // Select one aligned range arithmetically, even for huge ranges.
            if start < current {
                let advance = (bytes - (current - start) % bytes) % bytes;
                let Some(aligned) = current.checked_add(advance) else {
                    continue;
                };
                start = aligned;
            }
            if start > end {
                continue;
            }
            count = bytes.min(end.saturating_sub(start).saturating_add(1));
        }
        if start < current || start - current > bytes || count > bytes - (start - current) {
            continue;
        }
        let Some(value) = &color.value else {
            return color.sequence;
        };
        let matches = if bytes == 0 {
            matches!(value, Value::Number(number) if *number == current as u64)
        } else {
            let offset = position + start - current;
            match value {
                Value::Text(value) => {
                    value.len() >= count
                        && value.iter().take(count).enumerate().all(|(index, byte)| {
                            *byte
                                == if offset + index < used {
                                    block[offset + index]
                                } else {
                                    0
                                }
                        })
                }
                Value::Number(number) => {
                    let mut actual = 0u64;
                    for index in (0..count.min(8)).rev() {
                        actual = (actual << 8)
                            | u64::from(if offset + index < used {
                                block[offset + index]
                            } else {
                                0
                            });
                    }
                    count <= 8 && actual == *number
                }
            }
        };
        if matches != color.invert {
            return color.sequence;
        }
    }
    ""
}
