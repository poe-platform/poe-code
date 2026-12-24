use super::{SQL_NULL, sql_text_bytes, sql_text_characters, sql_text_value, sql_value_text};
use crate::{ExecutionBudget, ShellLimits};

pub(super) fn format(
    fmt: &str,
    args: &[String],
    budget: Option<&ExecutionBudget>,
) -> Result<String, String> {
    if fmt == SQL_NULL {
        return Ok(SQL_NULL.to_string());
    }
    let limits = budget.map(|b| b.limits.clone()).unwrap_or_default();
    let (limit_name, limit) = if limits.max_output_bytes < limits.max_memory_bytes {
        ("maxOutputBytes", limits.max_output_bytes)
    } else {
        ("maxMemoryBytes", limits.max_memory_bytes)
    };
    let check = |size: usize| {
        if size > limit {
            let error = ShellLimits::limit_error(limit_name, limit);
            return Err(if let Some(budget) = budget {
                budget.record_exceeded(error)
            } else {
                error
            });
        }
        Ok(())
    };
    let fmt = sql_text_bytes(fmt);
    let fmt = fmt.split(|b| *b == 0).next().unwrap_or_default();
    let mut out = Vec::new();
    let mut i = 0;
    let mut args = args.iter();
    while i < fmt.len() {
        if let Some(budget) = budget {
            budget.check_cancelled()?;
        }
        if fmt[i] != b'%' {
            check(out.len().saturating_add(1))?;
            out.push(fmt[i]);
            i += 1;
            continue;
        }
        i += 1;
        let mut left_align = false;
        let mut zero_pad = false;
        let mut characters = false;
        let mut positive_sign = None;
        let mut grouping = false;
        let mut alternate = false;
        while i < fmt.len() && b"-+ #0!,".contains(&fmt[i]) {
            left_align |= fmt[i] == b'-';
            zero_pad |= fmt[i] == b'0';
            characters |= fmt[i] == b'!';
            if matches!(fmt[i], b'+' | b' ') {
                positive_sign = Some(fmt[i]);
            }
            grouping |= fmt[i] == b',';
            alternate |= fmt[i] == b'#';
            i += 1;
        }
        let (width, negative) = field(fmt, &mut i, &mut args);
        left_align |= negative;
        let prec = if fmt.get(i) == Some(&b'.') {
            i += 1;
            Some(field(fmt, &mut i, &mut args).0)
        } else {
            None
        };
        while fmt.get(i) == Some(&b'l') {
            i += 1;
        }
        let Some(&spec) = fmt.get(i) else { break };
        i += 1;
        if spec == b'%' {
            check(out.len().saturating_add(1))?;
            out.push(b'%');
            continue;
        }
        let arg = args.next().map(String::as_str).unwrap_or(SQL_NULL);
        if spec == b'c' {
            let bytes = if arg == SQL_NULL {
                Vec::new()
            } else {
                sql_text_bytes(arg)
            };
            // SQL %c copies at most four bytes and preserves malformed UTF-8.
            let first = sql_text_characters(&bytes).next().unwrap_or(b"\0");
            let first = &first[..first.len().min(4)];
            let count = prec.unwrap_or(1).max(1);
            let mut remaining_width = width.saturating_sub(count - 1);
            let leading = if count > 1 && remaining_width > 1 && !left_align {
                let padding = remaining_width - 1;
                remaining_width = 0;
                padding
            } else {
                0
            };
            // SQLite adjusts only the last copy for continuation bytes,
            // including a stray continuation byte at the start.
            if remaining_width > 0 {
                remaining_width = remaining_width
                    .saturating_add(first.iter().filter(|&&b| b & 0xc0 == 0x80).count());
            }
            let padding = remaining_width.saturating_sub(first.len());
            let size = first
                .len()
                .checked_mul(count)
                .and_then(|n| n.checked_add(leading))
                .and_then(|n| n.checked_add(padding))
                .and_then(|n| n.checked_add(out.len()))
                .ok_or("Error: printf character result is too large\n")?;
            check(size)?;
            out.resize(out.len() + leading, b' ');
            for _ in 1..count {
                out.extend_from_slice(first);
            }
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            out.extend_from_slice(first);
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if b"szqQw".contains(&spec) {
            let quoted = spec == b'Q' && arg != SQL_NULL;
            let bytes = if arg == SQL_NULL {
                match spec {
                    b'Q' => b"NULL".to_vec(),
                    b'q' | b'w' => b"(NULL)".to_vec(),
                    _ => Vec::new(),
                }
            } else {
                sql_text_bytes(arg)
            };
            let bytes = bytes.split(|b| *b == 0).next().unwrap_or_default();
            let end = if characters {
                sql_text_characters(bytes)
                    .take(prec.unwrap_or(usize::MAX))
                    .map(<[u8]>::len)
                    .sum()
            } else {
                bytes.len().min(prec.unwrap_or(usize::MAX))
            };
            let bytes = &bytes[..end];
            let quote = match spec {
                b'q' | b'Q' => Some(b'\''),
                b'w' => Some(b'"'),
                _ => None,
            };
            let escapes = bytes.iter().filter(|b| Some(**b) == quote).count();
            let size = bytes
                .len()
                .saturating_add(escapes)
                .saturating_add(if quoted { 2 } else { 0 });
            let length = if characters {
                size - bytes.iter().filter(|b| **b & 0xc0 == 0x80).count()
            } else {
                size
            };
            let padding = width.saturating_sub(length);
            check(out.len().saturating_add(size).saturating_add(padding))?;
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            if quoted {
                out.push(b'\'');
            }
            for &byte in bytes {
                out.push(byte);
                if Some(byte) == quote {
                    out.push(byte);
                }
            }
            if quoted {
                out.push(b'\'');
            }
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if b"xXop".contains(&spec) {
            let value = integer(arg) as u64;
            let digits = match spec {
                b'o' => format!("{value:o}"),
                b'x' => format!("{value:x}"),
                _ => format!("{value:X}"),
            };
            let zeros = prec
                .unwrap_or(0)
                .max(if zero_pad { width } else { 0 })
                .saturating_sub(digits.len());
            // SQLite pads the digits before adding the alternate prefix, even
            // when '-' and '0' are both present. %p uses uppercase digits and 0x.
            let prefix: &[u8] = if alternate && value != 0 {
                match spec {
                    b'o' => b"0",
                    b'X' => b"0X",
                    _ => b"0x",
                }
            } else {
                b""
            };
            let size = prefix
                .len()
                .saturating_add(zeros)
                .saturating_add(digits.len());
            let padding = width.saturating_sub(size);
            check(out.len().saturating_add(size).saturating_add(padding))?;
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            out.extend_from_slice(prefix);
            out.resize(out.len() + zeros, b'0');
            out.extend_from_slice(digits.as_bytes());
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if matches!(spec, b'd' | b'i' | b'u') {
            let number = integer(arg);
            let sign = if spec == b'u' {
                None
            } else if number < 0 {
                Some(b'-')
            } else {
                positive_sign
            };
            let digits = if spec == b'u' {
                number as u64
            } else {
                number.unsigned_abs()
            }
            .to_string();
            let sign_size = usize::from(sign.is_some());
            // SQLite applies precision and zero padding before grouping the digits.
            let length = digits.len().max(prec.unwrap_or(0)).max(if zero_pad {
                width.saturating_sub(sign_size)
            } else {
                0
            });
            let commas = if grouping { (length - 1) / 3 } else { 0 };
            let size = length.saturating_add(commas).saturating_add(sign_size);
            let padding = width.saturating_sub(size);
            check(out.len().saturating_add(size).saturating_add(padding))?;
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            if let Some(sign) = sign {
                out.push(sign);
            }
            let zeros = length - digits.len();
            for index in 0..length {
                if grouping && index > 0 && (length - index).is_multiple_of(3) {
                    out.push(b',');
                }
                out.push(if index < zeros {
                    b'0'
                } else {
                    digits.as_bytes()[index - zeros]
                });
            }
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if b"eEgG".contains(&spec) {
            let precision = prec.unwrap_or(6);
            check(out.len().saturating_add(width.max(precision)))?;
            let value = real(arg);
            let formatted = super::sqlite_real::scientific(
                value,
                spec as char,
                precision,
                alternate,
                characters,
                zero_pad,
            );
            let sign = if value.is_nan() {
                None
            } else if value < 0.0 {
                Some(b'-')
            } else {
                positive_sign
            };
            let size = formatted.len().saturating_add(usize::from(sign.is_some()));
            let padding = width.saturating_sub(size);
            check(out.len().saturating_add(size).saturating_add(padding))?;
            if !left_align && !zero_pad {
                out.resize(out.len() + padding, b' ');
            }
            if let Some(sign) = sign {
                out.push(sign);
            }
            if !left_align && zero_pad {
                out.resize(out.len() + padding, b'0');
            }
            out.extend_from_slice(formatted.as_bytes());
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if spec == b'f' {
            let precision = prec.unwrap_or(6);
            check(out.len().saturating_add(width.max(precision)))?;
            let value = real(arg);
            let float_prefix = match positive_sign {
                Some(b'+') => "+",
                Some(_) => " ",
                None => "",
            };
            let mut sign = if value < 0.0 { "-" } else { float_prefix };
            let mut formatted;
            if !value.is_finite() && !zero_pad {
                formatted = if value.is_nan() {
                    "NaN".into()
                } else {
                    format!("{sign}Inf")
                };
            } else if value.is_nan() {
                formatted = "null".into();
            } else {
                let (mut digits, exponent) = if value == 0.0 {
                    ("0".into(), 0)
                } else if !value.is_finite() {
                    ("9".into(), 999)
                } else {
                    super::sqlite_real::decode(value)
                };
                let mut point = digits.len() as i32 + exponent;
                let mut round = i64::from(point).saturating_add(precision as i64);
                if round == 0 && digits.as_bytes()[0] >= b'5' {
                    digits.insert(0, '0');
                    point += 1;
                    round = 1;
                }
                let maximum = if characters { 26 } else { 16 };
                if round > 0 && (round < digits.len() as i64 || digits.len() > maximum) {
                    let round = (round as usize).min(maximum);
                    let up = u64::from(digits.as_bytes().get(round).is_some_and(|b| *b >= b'5'));
                    digits = (digits[..round].parse::<u64>().unwrap() + up).to_string();
                    if digits.len() > round {
                        point += 1;
                    }
                }
                if alternate && float_prefix.is_empty() && i64::from(point) <= -(precision as i64) {
                    sign = "";
                }
                let integer_length = point.max(1) as usize;
                let commas = if grouping {
                    (integer_length - 1) / 3
                } else {
                    0
                };
                let decimal = precision > 0 || alternate || characters;
                let size = sign
                    .len()
                    .saturating_add(integer_length)
                    .saturating_add(commas)
                    .saturating_add(if decimal {
                        1usize.saturating_add(precision.max(usize::from(characters)))
                    } else {
                        0
                    });
                check(out.len().saturating_add(size.max(width)))?;
                formatted = String::with_capacity(size.max(width));
                for index in 0..integer_length {
                    if grouping && index > 0 && (integer_length - index).is_multiple_of(3) {
                        formatted.push(',');
                    }
                    formatted.push(if point > 0 {
                        digits.as_bytes().get(index).copied().unwrap_or(b'0') as char
                    } else {
                        '0'
                    });
                }
                if decimal {
                    formatted.push('.');
                    for index in 0..precision {
                        let position = i64::from(point) + index as i64;
                        formatted.push(if position < 0 {
                            '0'
                        } else {
                            digits
                                .as_bytes()
                                .get(position as usize)
                                .copied()
                                .unwrap_or(b'0') as char
                        });
                    }
                }
                if characters {
                    while formatted.ends_with('0') {
                        formatted.pop();
                    }
                    if formatted.ends_with('.') {
                        formatted.push('0');
                    }
                }
                let zeros = if zero_pad && !left_align {
                    width.saturating_sub(sign.len() + formatted.len())
                } else {
                    0
                };
                formatted = format!("{sign}{}{formatted}", "0".repeat(zeros));
            }
            let padding = width.saturating_sub(formatted.len());
            check(
                out.len()
                    .saturating_add(formatted.len())
                    .saturating_add(padding),
            )?;
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            out.extend_from_slice(formatted.as_bytes());
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else if matches!(spec, b'e' | b'E' | b'g' | b'G') {
            let precision = prec.unwrap_or(6);
            check(
                out.len()
                    .saturating_add(width.max(precision))
                    .saturating_add(32),
            )?;
            let value = real(arg);
            let sign = if value < 0.0 {
                "-"
            } else {
                match positive_sign {
                    Some(b'+') => "+",
                    Some(_) => " ",
                    None => "",
                }
            };
            let number = scientific(
                value,
                spec as char,
                precision,
                alternate,
                characters,
                zero_pad,
            );
            let padding = width.saturating_sub(sign.len() + number.len());
            if !left_align && !zero_pad {
                out.resize(out.len() + padding, b' ');
            }
            out.extend_from_slice(sign.as_bytes());
            if !left_align && zero_pad {
                out.resize(out.len() + padding, b'0');
            }
            out.extend_from_slice(number.as_bytes());
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        } else {
            check(out.len().saturating_add(width))?;
            let text = sql_value_text(arg);
            let padding = width.saturating_sub(text.len());
            check(out.len().saturating_add(text.len()).saturating_add(padding))?;
            if !left_align {
                out.resize(out.len() + padding, b' ');
            }
            out.extend_from_slice(text.as_bytes());
            if left_align {
                out.resize(out.len() + padding, b' ');
            }
        }
    }
    Ok(sql_text_value(&crate::vfs::bytes_to_stream_string(&out)))
}

fn field(fmt: &[u8], i: &mut usize, args: &mut std::slice::Iter<'_, String>) -> (usize, bool) {
    if fmt.get(*i) == Some(&b'*') {
        *i += 1;
        let number = integer(args.next().map(String::as_str).unwrap_or(SQL_NULL)) as i32;
        (number.unsigned_abs() as usize, number < 0)
    } else {
        let mut value = 0usize;
        while *i < fmt.len() && fmt[*i].is_ascii_digit() {
            value = value
                .saturating_mul(10)
                .saturating_add((fmt[*i] - b'0') as usize);
            *i += 1;
        }
        (value, false)
    }
}

// Preserve integer storage exactly; only REAL storage uses floating point.
pub(super) fn integer(value: &str) -> i64 {
    if let Ok(integer) = value.parse::<i64>() {
        return integer;
    }
    if !value.starts_with(super::SQL_TEXT_PREFIX)
        && let Ok(real) = value.parse::<f64>()
    {
        return real as i64;
    }
    let bytes = sql_text_bytes(value);
    let mut bytes = bytes.as_slice();
    while bytes
        .first()
        .is_some_and(|b| b" \t\n\x0b\x0c\r".contains(b))
    {
        bytes = &bytes[1..];
    }
    let negative = bytes.first() == Some(&b'-');
    if matches!(bytes.first(), Some(b'+' | b'-')) {
        bytes = &bytes[1..];
    }
    let mut magnitude = 0u64;
    for &digit in bytes.iter().take_while(|b| b.is_ascii_digit()) {
        magnitude = magnitude
            .saturating_mul(10)
            .saturating_add((digit - b'0') as u64);
    }
    if negative {
        -(magnitude.min(i64::MAX as u64) as i64) - i64::from(magnitude > i64::MAX as u64)
    } else {
        magnitude.min(i64::MAX as u64) as i64
    }
}

// Numeric storage preserves infinities; text/blob storage consumes a numeric prefix.
pub(super) fn real(value: &str) -> f64 {
    if !value.starts_with(super::SQL_TEXT_PREFIX)
        && let Ok(number) = value.parse::<f64>()
    {
        return number;
    }
    let bytes = sql_text_bytes(value);
    let bytes = bytes.trim_ascii_start();
    let mut end = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    let mut count = 0;
    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
        count += 1;
    }
    if bytes.get(end) == Some(&b'.') {
        end += 1;
        while bytes.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
            count += 1;
        }
    }
    if count == 0 {
        return 0.0;
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let mut exponent = end + 1;
        if matches!(bytes.get(exponent), Some(b'+' | b'-')) {
            exponent += 1;
        }
        let start = exponent;
        while bytes.get(exponent).is_some_and(u8::is_ascii_digit) {
            exponent += 1;
        }
        if exponent > start {
            end = exponent;
        }
    }
    std::str::from_utf8(&bytes[..end])
        .unwrap()
        .parse()
        .unwrap_or(0.0)
}

// SQL printf's e/E/g/G use SQLite's shared decimal decoding and rounding.
fn scientific(
    value: f64,
    spec: char,
    precision: usize,
    alternate: bool,
    alternate_float: bool,
    zero_pad: bool,
) -> String {
    if !value.is_finite() && !zero_pad {
        return if value.is_nan() { "NaN" } else { "Inf" }.into();
    }
    let general = matches!(spec, 'g' | 'G');
    let significant = if general {
        precision.max(1)
    } else {
        precision + 1
    };
    let magnitude = if value.is_infinite() {
        9.0
    } else if value.is_nan() {
        0.0
    } else {
        value.abs()
    };
    let decoded = super::sqlite_real::format(
        magnitude,
        significant.min(if alternate_float { 26 } else { 16 }),
    );
    let (coefficient, power) = decoded.split_once('e').unwrap_or((&decoded, "0"));
    let mut exponent = power.parse::<i32>().unwrap()
        + coefficient.find('.').unwrap_or(coefficient.len()) as i32
        - 1;
    let mut digits = coefficient.replace('.', "");
    let leading = digits.bytes().take_while(|&b| b == b'0').count();
    if leading == digits.len() {
        digits = "0".into();
        exponent = 0;
    } else {
        digits.drain(..leading);
        exponent -= leading as i32;
        while digits.len() > 1 && digits.ends_with('0') {
            digits.pop();
        }
    }
    if value.is_infinite() {
        exponent = 999;
    }
    let scientific = !general || exponent < -4 || exponent >= significant as i32;
    if (!general && !alternate_float) || (general && alternate) {
        digits.extend(std::iter::repeat_n(
            '0',
            significant.saturating_sub(digits.len()),
        ));
    }
    let point = if scientific { 1 } else { exponent + 1 };
    let mut result = if point <= 0 {
        format!("0.{}{digits}", "0".repeat(-point as usize))
    } else if point as usize >= digits.len() {
        format!("{digits}{}", "0".repeat(point as usize - digits.len()))
    } else {
        format!(
            "{}.{}",
            &digits[..point as usize],
            &digits[point as usize..]
        )
    };
    if !result.contains('.') {
        if alternate_float {
            result.push_str(".0");
        } else if alternate {
            result.push('.');
        }
    }
    if scientific {
        let marker = if matches!(spec, 'E' | 'G') { 'E' } else { 'e' };
        result.push_str(&format!("{marker}{exponent:+03}"));
    }
    result
}
