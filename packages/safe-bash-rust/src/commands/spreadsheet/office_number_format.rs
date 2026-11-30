pub(in crate::commands) fn logical(format: &str) -> bool {
    let format = format
        .strip_prefix("[$-")
        .and_then(|s| s.split_once(']'))
        .filter(|(locale, _)| !locale.is_empty() && locale.bytes().all(|b| b.is_ascii_hexdigit()))
        .map_or(format, |(_, body)| body);
    format.eq_ignore_ascii_case("BOOLEAN") || format == r#""TRUE";"TRUE";"FALSE""#
}

pub(in crate::commands) fn number(n: f64, input_line: bool) -> String {
    if !n.is_finite() {
        return if n.is_nan() {
            "NaN"
        } else if n < 0. {
            "-INF"
        } else {
            "INF"
        }
        .into();
    }
    if n == 0. {
        return "0".into();
    }
    let scientific = format!("{:e}", n.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap();
    let mut exponent: i32 = exponent.parse().unwrap();
    let mut digits = mantissa.replace('.', "");
    // Calc preserves exact integers below 2^53; other input-line numbers use
    // 15 significant decimal digits, rounded from their shortest decimal form.
    if exponent + 1 >= digits.len() as i32 && n.abs() < 9007199254740992. {
        return n.to_string();
    }
    let exponential = if input_line {
        !(-14..15).contains(&exponent)
    } else {
        !(-4..17).contains(&exponent)
    };
    let precision = if n.abs().to_bits() >= f64::MAX.to_bits() - 4 {
        17
    } else {
        15
    };
    if digits.len() > precision {
        let divisor = 10u64.pow((digits.len() - precision) as u32);
        let rounded = (digits.parse::<u64>().unwrap() + divisor / 2) / divisor;
        digits = rounded.to_string();
        if digits.len() > precision {
            exponent += 1;
        }
    }
    let digits = digits.trim_end_matches('0');
    let sign = if n < 0. { "-" } else { "" };
    if exponential {
        let fraction = if digits.len() > 1 {
            format!(".{}", &digits[1..])
        } else {
            String::new()
        };
        format!(
            "{sign}{}{fraction}E{}{:03}",
            &digits[..1],
            if exponent < 0 { "-" } else { "+" },
            exponent.unsigned_abs()
        )
    } else {
        let point = exponent + 1;
        if point <= 0 {
            format!("{sign}0.{}{digits}", "0".repeat((-point) as usize))
        } else if point as usize >= digits.len() {
            format!(
                "{sign}{digits}{}",
                "0".repeat(point as usize - digits.len())
            )
        } else {
            let (whole, fraction) = digits.split_at(point as usize);
            format!("{sign}{whole}.{fraction}")
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum FormatKind {
    Number,
    Literal,
    Text,
    Date,
    Time,
    DateTime,
}

pub(super) fn format_kind(tokens: &[super::dates::Token<'_>], currency: bool) -> FormatKind {
    if tokens.iter().any(|t| !t.escaped && t.text == "@") {
        return FormatKind::Text;
    }
    let time = tokens.iter().any(|t| {
        !t.literal
            && (t
                .text
                .chars()
                .any(|c| "hs".contains(c.to_ascii_lowercase()))
                || t.text.starts_with("[m")
                || t.text.eq_ignore_ascii_case("AM/PM")
                || t.text.eq_ignore_ascii_case("A/P"))
    });
    let date = super::dates::has_date(tokens);
    if (date || time)
        && (currency
            || tokens
                .iter()
                .any(|t| !t.escaped && matches!(t.text, "0" | "#" | "?"))
            || tokens
                .iter()
                .filter(|t| !t.literal && t.text.starts_with('['))
                .count()
                > 1)
    {
        return FormatKind::Number;
    }
    match (date, time) {
        (true, true) => FormatKind::DateTime,
        (true, false) => FormatKind::Date,
        (false, true) => FormatKind::Time,
        _ if !tokens.is_empty() && tokens.iter().all(|t| t.literal && t.escaped) => {
            FormatKind::Literal
        }
        _ => FormatKind::Number,
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(in crate::commands) enum Mode {
    Edit,
    Filter,
    Display,
    ExcelDisplay,
}

// Calc compares numeric cells using their input-line string with filtering
// enabled. CSV uses the edit format instead, which removes numeric decoration.
pub(in crate::commands) fn text(
    n: f64,
    format: &str,
    date1904: bool,
    mode: Mode,
    work: &mut usize,
) -> Option<String> {
    use super::dates;
    let filtering = mode != Mode::Edit;
    *work = work.checked_sub(format.len().checked_mul(32)?.checked_add(512)?)?;
    if n.is_finite() && logical(format) {
        return Some(if n == 0. { "FALSE" } else { "TRUE" }.into());
    }
    let sections = match dates::sections(format, true) {
        Ok(sections) => sections,
        Err(_) => return Some(number(n, true)),
    };
    let (pattern, magnitude) = if filtering {
        dates::select(&sections, n)
            .map(|(s, magnitude)| (s.pattern.as_str(), magnitude))
            .unwrap_or(("", false))
    } else {
        (sections.first()?.pattern.as_str(), false)
    };
    let tokens = dates::tokens(pattern, work).ok()?;
    let kind = format_kind(&tokens, sections.first()?.currency);
    if !n.is_finite() {
        return Some(if n.is_nan() && kind == FormatKind::Time {
            "00:00.NaN".into()
        } else {
            number(n, true)
        });
    }
    if !filtering && kind == FormatKind::Literal {
        let value = number(n, true);
        return Some(if let Some((body, exponent)) = value.split_once("E-") {
            format!("{body}E-{:02}", exponent.parse::<u32>().ok()?)
        } else {
            value
        });
    }
    if !filtering && kind == FormatKind::Text {
        return Some(if n.abs() > 1e15 {
            let s = format!("{n:.14e}");
            let (body, exponent) = s.split_once('e')?;
            let exponent: i32 = exponent.parse().ok()?;
            format!(
                "{body}E{}{exponent:02}",
                if exponent < 0 { "-" } else { "+" },
                exponent = exponent.abs()
            )
        } else {
            let precision = if n == 0. {
                0
            } else {
                (14. - n.abs().log10().floor()).max(0.) as usize
            };
            let value = fixed(n.abs(), precision);
            format!(
                "{}{}",
                if n < 0. { "-" } else { "" },
                if precision == 0 {
                    &value
                } else {
                    value.trim_end_matches('0').trim_end_matches('.')
                }
            )
        });
    }
    if matches!(
        kind,
        FormatKind::Date | FormatKind::Time | FormatKind::DateTime
    ) {
        let has_time = kind != FormatKind::Date;
        let has_date = kind != FormatKind::Time;
        let mut mixed = false;
        if !filtering {
            for section in sections.iter().take(3) {
                let tokens = dates::tokens(&section.pattern, work).ok()?;
                mixed |= format_kind(&tokens, section.currency) != kind;
            }
        }
        let pattern = if filtering {
            format
        } else if has_date {
            let iso = !mixed
                && tokens.get(..5).is_some_and(|t| {
                    !t[0].literal
                        && matches!(t[0].text, "yy" | "yyyy")
                        && t[1].text == "-"
                        && !t[2].literal
                        && matches!(t[2].text, "m" | "mm")
                        && t[3].text == "-"
                        && !t[4].literal
                        && matches!(t[4].text, "d" | "dd")
                });
            if iso && has_time && pattern.eq_ignore_ascii_case("yyyy-mm-dd hh:mm:ss.000") {
                "yyyy-mm-dd hh:mm:ss.000"
            } else if n.fract() == 0. && !has_time {
                if iso { "yyyy-mm-dd" } else { "mm/dd/yyyy" }
            } else if iso {
                "yyyy-mm-dd hh:mm:ss"
            } else {
                "mm/dd/yyyy hh:mm:ss"
            }
        } else {
            let duration = !(0. ..1.).contains(&n) || pattern.eq_ignore_ascii_case("[hh]:mm:ss");
            let seconds = n.abs() * 86400.;
            if duration && n.abs() * 24. >= 32767. {
                "mm/dd/yyyy hh:mm:ss"
            } else if (seconds + 0.5).floor() * 100. != (seconds * 100. + 0.5).floor() {
                if duration || seconds >= 3600. {
                    "[hh]:mm:ss.0000000"
                } else {
                    "mm:ss.0000000"
                }
            } else if duration {
                "[hh]:mm:ss"
            } else {
                "hh:mm:ss AM/PM"
            }
        };
        if mode == Mode::ExcelDisplay && n < 0. && !date1904 {
            return Some("######".into());
        }
        let mut result = dates::text(
            &n.to_string(),
            pattern,
            date1904,
            mode != Mode::ExcelDisplay,
            *work,
            work,
        )
        .ok()?
        .unwrap_or_else(|| number(n, true));
        if !filtering
            && pattern.ends_with(".0000000")
            && let Some(point) = result.find('.')
        {
            while result.len() > point + 3 && result.ends_with('0') {
                result.pop();
            }
        }
        return Some(result);
    }
    let percent = tokens.iter().any(|t| !t.escaped && t.text == "%");
    if percent && n.abs() >= 1.7e306 {
        return Some(number(n, true));
    }
    let scaled = if percent { n * 100. } else { n };
    if !filtering
        || matches!(pattern, "General" | "@")
        || mode == Mode::Filter && matches!(pattern, "0.00E+00" | "0%" | "0.00%")
    {
        let mut s = number(scaled, true);
        if matches!(mode, Mode::Display | Mode::ExcelDisplay)
            && pattern == "General"
            && let Some((body, exponent)) = s.split_once("E-")
        {
            s = format!("{body}E-{:02}", exponent.parse::<u32>().ok()?);
        }
        if percent && (n * 100.).is_finite() {
            s.push('%');
        }
        return Some(s);
    }
    let mut parts = Vec::new();
    for token in &tokens {
        for c in token.text.chars() {
            parts.push((c, token.escaped));
        }
    }
    let first = parts
        .iter()
        .position(|(c, literal)| !literal && matches!(c, '0' | '#' | '?'));
    let Some(first) = first else {
        return Some(parts.iter().map(|(c, _)| *c).collect());
    };
    // A slash between numeric fields denotes a fraction, not an integer
    // mask containing a separator. Quoted and escaped slashes stay literal.
    if let Some(slash) = parts.iter().position(|part| *part == ('/', false)) {
        let numerator_end = parts[..slash]
            .iter()
            .rposition(|(c, _)| *c != ' ')
            .map_or(0, |i| i + 1);
        let numerator_start = parts[..numerator_end]
            .iter()
            .rposition(|part| !placeholder(part))
            .map_or(0, |i| i + 1);
        let denominator_start = slash
            + 1
            + parts[slash + 1..]
                .iter()
                .take_while(|(c, _)| *c == ' ')
                .count();
        let denominator_end = denominator_start
            + parts[denominator_start..]
                .iter()
                .take_while(|(c, escaped)| {
                    !escaped && (c.is_ascii_digit() || matches!(c, '#' | '?'))
                })
                .count();
        if numerator_start < numerator_end && denominator_start < denominator_end {
            *work = work.checked_sub(parts.len().checked_mul(4)?.checked_add(512)?)?;
            let numerator_mask = &parts[numerator_start..numerator_end];
            let denominator_mask = &parts[denominator_start..denominator_end];
            let whole_end = parts[..numerator_start]
                .iter()
                .rposition(placeholder)
                .map(|i| i + 1);
            let value = if magnitude { scaled.abs() } else { scaled };
            let mut whole = value.abs().floor();
            let remainder = value.abs() - whole;
            let explicit = denominator_mask.iter().any(|(c, _)| matches!(c, '1'..='9'));
            let (mut numerator, denominator) = if explicit {
                let denominator: String = denominator_mask.iter().map(|(c, _)| *c).collect();
                let denominator: f64 = denominator.parse().ok()?;
                if !denominator.is_finite() || denominator == 0. {
                    return Some(number(value, true));
                }
                ((remainder * denominator).round(), denominator)
            } else {
                // Continued fractions bound the work by the number of digits,
                // rather than scanning every possible denominator.
                let maximum = (10f64.powi(denominator_mask.len().min(15) as i32) - 1.).max(1.);
                let (mut p0, mut q0, mut p1, mut q1) = (0., 1., 1., 0.);
                let mut x = remainder;
                loop {
                    *work = work.checked_sub(1)?;
                    let quotient = x.floor();
                    let (p2, q2) = (quotient * p1 + p0, quotient * q1 + q0);
                    if q2 > maximum || !q2.is_finite() {
                        break;
                    }
                    (p0, q0, p1, q1) = (p1, q1, p2, q2);
                    let rest = x - quotient;
                    if rest <= f64::EPSILON {
                        break;
                    }
                    x = 1. / rest;
                }
                (p1, q1)
            };
            if whole_end.is_some() && numerator == denominator {
                whole += 1.;
                numerator = 0.;
            } else if whole_end.is_none() {
                numerator += whole * denominator;
            }
            if !numerator.is_finite() {
                return Some(number(value, true));
            }
            let blank =
                whole_end.is_some() && numerator == 0. && !numerator_mask.contains(&('0', false));
            let mut result = String::new();
            if value < 0. && (whole != 0. || numerator != 0.) {
                result.push('-');
            }
            result.extend(parts[..first].iter().map(|(c, _)| *c));
            if let Some(end) = whole_end {
                result.push_str(&fraction_digits(
                    whole,
                    &parts[first..end],
                    whole == 0. && !blank,
                ));
                result.extend(parts[end..numerator_start].iter().map(|(c, _)| *c));
            }
            let mut fraction = fraction_digits(numerator, numerator_mask, false);
            fraction.extend(
                parts[numerator_end..denominator_start]
                    .iter()
                    .map(|(c, _)| *c),
            );
            if explicit {
                fraction.extend(denominator_mask.iter().map(|(c, _)| *c));
            } else {
                fraction.push_str(&fraction_digits(denominator, denominator_mask, false));
            }
            if blank {
                result.extend(std::iter::repeat_n(' ', fraction.chars().count()));
            } else {
                result.push_str(&fraction);
            }
            result.extend(parts[denominator_end..].iter().map(|(c, _)| *c));
            return Some(result);
        }
    }
    let last = parts
        .iter()
        .rposition(|(c, literal)| !literal && matches!(c, '0' | '#' | '?'))?;
    let numeric = &parts[first..=last];
    let exponent = numeric
        .iter()
        .position(|(c, literal)| !literal && matches!(c, 'E' | 'e'));
    let mantissa = &numeric[..exponent.unwrap_or(numeric.len())];
    let point = mantissa
        .iter()
        .position(|(c, literal)| !literal && *c == '.')
        .unwrap_or(mantissa.len());
    let whole_end = mantissa[..point]
        .iter()
        .rposition(|(c, escaped)| !escaped && matches!(c, '0' | '#' | '?'))
        .map_or(0, |index| index + 1);
    // Commas after the whole-number placeholders or the numeric mask scale
    // by thousands; only commas between whole-number placeholders group digits.
    let scaled = mantissa[whole_end..point]
        .iter()
        .chain(&parts[last + 1..])
        .filter(|(c, escaped)| !escaped && *c == ',')
        .fold(scaled, |value, _| value / 1000.);
    let integers = mantissa[..point]
        .iter()
        .filter(|(c, l)| !l && *c == '0')
        .count();
    let fraction = if point < mantissa.len() {
        &mantissa[point + 1..]
    } else {
        &[]
    };
    let precision = fraction
        .iter()
        .filter(|(c, l)| !l && matches!(c, '0' | '#' | '?'))
        .count();
    let required = fraction.iter().filter(|(c, l)| !l && *c == '0').count();
    *work = work.checked_sub(
        integers
            .checked_add(precision)?
            .checked_add(parts.len())?
            .checked_mul(4)?,
    )?;
    let value = if magnitude { scaled.abs() } else { scaled };
    let mut number = if exponent.is_some() {
        // Shortest round-trip strings have very few significant digits for
        // subnormals (e.g. 1.5e-323). Preserve the mantissa before mask rounding.
        format!("{:.16e}", value.abs())
    } else {
        fixed(value.abs(), precision)
    };
    let exp = if let Some(index) = exponent {
        let (body, power) = number.split_once('e')?;
        let mut power: i32 = power.parse().ok()?;
        let mut body = fixed(body.parse().ok()?, precision);
        if body.starts_with("10") {
            power += 1;
            body = fixed(1., precision);
        }
        let width = numeric[index + 1..]
            .iter()
            .filter(|(c, l)| !l && *c == '0')
            .count();
        let suffix = format!(
            "E{}{:0width$}",
            if power < 0 { "-" } else { "+" },
            power.unsigned_abs()
        );
        number = body;
        suffix
    } else {
        String::new()
    };
    let negative = value < 0. && number.bytes().any(|b| matches!(b, b'1'..=b'9'));
    if let Some(point) = number.find('.') {
        while number.len() > point + 1 + required && number.ends_with('0') {
            number.pop();
        }
        if number.ends_with('.') {
            number.pop();
        }
    }
    let count = number.find('.').unwrap_or(number.len());
    if count < integers {
        number.insert_str(0, &"0".repeat(integers - count));
    }
    if mantissa[..whole_end].iter().any(|(c, l)| !l && *c == ',') {
        // Group the ASCII digits before inserting Unicode mask literals. A
        // forward pass avoids shifting the buffer once for every separator.
        let count = number.find('.').unwrap_or(number.len());
        let size = number.len().checked_add(count.saturating_sub(1) / 3)?;
        *work = work.checked_sub(size)?;
        let mut grouped = String::with_capacity(size);
        for (index, c) in number.char_indices() {
            if index > 0 && index < count && (count - index) % 3 == 0 {
                grouped.push(',');
            }
            grouped.push(c);
        }
        number = grouped;
    }
    // Integer masks can place literal separators between digit placeholders.
    // Fill from the right while preserving every literal, including Unicode.
    if exponent.is_none()
        && point == mantissa.len()
        && numeric
            .iter()
            .any(|(c, escaped)| *escaped || !matches!(c, '0' | '#' | '?' | ','))
    {
        let mut digits = number.chars().rev();
        let mut reversed = String::new();
        for (c, escaped) in numeric.iter().rev() {
            if !escaped && matches!(c, '0' | '#' | '?') {
                let mut digit = digits.next();
                if digit == Some(',') {
                    reversed.push(',');
                    digit = digits.next();
                }
                if let Some(digit) = digit {
                    reversed.push(digit);
                }
            } else if *escaped || *c != ',' {
                reversed.push(*c);
            }
        }
        reversed.extend(digits);
        number = reversed.chars().rev().collect();
    }
    let prefix: String = parts[..first].iter().map(|(c, _)| *c).collect();
    let suffix: String = parts[last + 1..]
        .iter()
        .filter(|(c, escaped)| *escaped || *c != ',')
        .map(|(c, _)| *c)
        .collect();
    Some(format!(
        "{}{prefix}{number}{exp}{suffix}",
        if negative { "-" } else { "" }
    ))
}

pub(super) fn precision_as_displayed(n: f64, format: &str, work: &mut usize) -> Option<f64> {
    use super::dates;
    *work = work.checked_sub(format.len().checked_mul(32)?.checked_add(512)?)?;
    let Ok(sections) = dates::sections(format, true) else {
        return Some(n);
    };
    let Some((pattern, _)) = dates::select(&sections, n) else {
        return Some(n);
    };
    let tokens = dates::tokens(&pattern.pattern, work).ok()?;
    if format_kind(&tokens, sections.first()?.currency) != FormatKind::Number
        || pattern.pattern.eq_ignore_ascii_case("General")
    {
        return Some(n);
    }
    let parts: Vec<_> = tokens
        .iter()
        .filter(|t| !t.escaped)
        .flat_map(|t| t.text.chars())
        .collect();
    let digit = |c: &char| matches!(c, '0' | '#' | '?');
    let Some(last) = parts.iter().rposition(digit) else {
        return Some(n);
    };
    // Fraction masks do not specify decimal precision.
    if parts.contains(&'/') {
        return Some(n);
    }
    let exponent = parts.iter().position(|c| matches!(c, 'E' | 'e'));
    let mantissa = &parts[..exponent.unwrap_or(parts.len())];
    let point = mantissa
        .iter()
        .position(|c| *c == '.')
        .unwrap_or(mantissa.len());
    let decimals = mantissa
        .get(point + 1..)
        .unwrap_or(&[])
        .iter()
        .filter(|c| digit(c))
        .count() as i32;
    let last_whole = mantissa[..point].iter().rposition(digit);
    let scaling = parts
        .iter()
        .enumerate()
        .filter(|(i, c)| {
            **c == ',' && (*i > last || last_whole.is_some_and(|w| *i > w && *i < point))
        })
        .count() as i32;
    let percent = parts.iter().filter(|c| **c == '%').count() as i32;
    let shift = 2 * percent - 3 * scaling;
    let decimals = if exponent.is_some() && n != 0. {
        decimals - n.abs().log10().floor() as i32
    } else {
        decimals + shift
    };
    let scale = 10f64.powi(decimals);
    let scaled = n * scale;
    Some(if scale > 0. && scale.is_finite() && scaled.is_finite() {
        if decimals >= 0 {
            fixed(n.abs(), decimals as usize).parse::<f64>().ok()? * n.signum()
        } else {
            scaled.round() / scale
        }
    } else {
        n
    })
}

fn placeholder((c, escaped): &(char, bool)) -> bool {
    !escaped && matches!(c, '0' | '#' | '?')
}

fn fraction_digits(value: f64, mask: &[(char, bool)], blank_zero: bool) -> String {
    let digits = if blank_zero {
        String::new()
    } else {
        format!("{value:.0}")
    };
    let mut digits = digits.chars().rev();
    let mut result = String::new();
    for part in mask.iter().rev() {
        if placeholder(part) {
            if let Some(digit) = digits.next() {
                result.push(digit);
            } else if part.0 == '0' {
                result.push('0');
            } else if part.0 == '?' {
                result.push(' ');
            }
        } else {
            result.push(part.0);
        }
    }
    result.extend(digits);
    result.chars().rev().collect()
}

fn fixed(value: f64, precision: usize) -> String {
    // Round the native decimal input representation, not the slightly lower
    // binary value of numbers such as 1.005 and 2.675.
    let source = number(value, true);
    let (mantissa, exponent) = source
        .split_once('E')
        .map_or((source.as_str(), 0), |(s, e)| {
            (s, e.parse::<i32>().unwrap())
        });
    let point = mantissa.find('.').unwrap_or(mantissa.len()) as i32 + exponent;
    let mut digits = mantissa.replace('.', "");
    let keep = i64::from(point) + precision as i64;
    if keep < 0 {
        digits = "0".into();
    } else {
        let keep = keep as usize;
        if keep < digits.len() {
            let up = digits.as_bytes()[keep] >= b'5';
            digits.truncate(keep);
            let n = digits.parse::<u64>().unwrap_or(0) + u64::from(up);
            digits = format!("{n:0keep$}");
        } else {
            digits.extend(std::iter::repeat_n('0', keep - digits.len()));
        }
    }
    if digits.len() <= precision {
        digits.insert_str(0, &"0".repeat(precision + 1 - digits.len()));
    }
    if precision != 0 {
        digits.insert(digits.len() - precision, '.');
    }
    digits
}
