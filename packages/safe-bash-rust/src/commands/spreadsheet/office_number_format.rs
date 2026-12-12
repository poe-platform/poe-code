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

// Scientific exponent grouping adapts Univer's decimal.ts (Apache-2.0,
// derived from MIT numfmt 3.2.6). See LICENSE.Univer and LICENSE.Numfmt.
fn scientific_number(scientific: &str, precision: usize, integer_digits: usize) -> (String, i32) {
    let (mantissa, exponent) = scientific.split_once('e').unwrap();
    let value: f64 = mantissa.parse().unwrap();
    let mut mantissa = number(value, true);
    let mut exponent: i32 = exponent.parse().unwrap();
    if mantissa == "10" {
        mantissa = "1".into();
        exponent += 1;
    }
    let width = integer_digits.max(1) as i32;
    let mut power = if value == 0. {
        0
    } else {
        exponent.div_euclid(width) * width
    };
    if integer_digits == 0 && value != 0. {
        power += 1;
    }
    let mut body = fixed_decimal(&mantissa, precision, exponent - power);
    if integer_digits == 1 && body.starts_with("10") {
        power += 1;
        body = fixed_decimal(&mantissa, precision, exponent - power);
    }
    (body, power)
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
        let Some((section, magnitude)) = dates::select(&sections, n) else {
            return Some(
                if mode == Mode::ExcelDisplay {
                    "######"
                } else {
                    ""
                }
                .into(),
            );
        };
        (section.pattern.as_str(), magnitude)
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
    if filtering
        && tokens
            .iter()
            .any(|t| !t.escaped && t.text.eq_ignore_ascii_case("General"))
    {
        let value = if magnitude { scaled.abs() } else { scaled };
        let mut shown = number(value.abs(), true);
        if matches!(mode, Mode::Display | Mode::ExcelDisplay)
            && let Some((body, exponent)) = shown.split_once("E-")
        {
            shown = format!("{body}E-{:02}", exponent.parse::<u32>().ok()?);
        }
        let mut result = if value < 0. {
            "-".into()
        } else {
            String::new()
        };
        for token in &tokens {
            result.push_str(
                if !token.escaped && token.text.eq_ignore_ascii_case("General") {
                    &shown
                } else {
                    token.text
                },
            );
        }
        return Some(result);
    }
    if !filtering
        || pattern == "@"
        || mode == Mode::Filter && matches!(pattern, "0.00E+00" | "0%" | "0.00%")
    {
        let mut s = number(scaled, true);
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
    if let Some(slash) = parts.iter().position(|p| *p == ('/', false))
        && parts[..slash]
            .iter()
            .any(|&(c, e)| !e && matches!(c, '0' | '#' | '?'))
        && parts[slash + 1..]
            .iter()
            .any(|&(c, e)| !e && (c.is_ascii_digit() || matches!(c, '#' | '?')))
    {
        return fraction_text(
            &parts,
            slash,
            if magnitude { scaled.abs() } else { scaled },
            work,
        );
    }
    let first = parts
        .iter()
        .position(|(c, literal)| !literal && matches!(c, '0' | '#' | '?'));
    let Some(mut first) = first else {
        return Some(parts.iter().map(|(c, _)| *c).collect());
    };
    // A leading decimal point still has an implicit optional integer part.
    if first > 0 && parts[first - 1] == ('.', false) {
        first -= 1;
    }
    let last = parts
        .iter()
        .rposition(|(c, literal)| !literal && matches!(c, '0' | '#' | '?'))?;
    // Only an unescaped comma run immediately following the final digit mask
    // scales the value. Group separators and quoted/escaped commas are retained.
    let scale_commas = parts[last + 1..]
        .iter()
        .take_while(|(c, literal)| !literal && *c == ',')
        .count();
    let mut scaled = scaled;
    for _ in 0..scale_commas {
        scaled /= 1000.;
    }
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
        .filter(|(c, escaped)| !escaped && *c == ',')
        .fold(scaled, |value, _| value / 1000.);
    let integers = mantissa[..point]
        .iter()
        .filter(|(c, l)| !l && *c == '0')
        .count();
    let integer_digits = mantissa[..point]
        .iter()
        .filter(|(c, l)| !l && matches!(c, '0' | '#' | '?'))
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
    *work = work.checked_sub(
        integers
            .checked_add(precision)?
            .checked_add(parts.len())?
            .checked_mul(4)?,
    )?;
    let value = if magnitude { scaled.abs() } else { scaled };
    let (number, exp) = if let Some(index) = exponent {
        // Keep the existing full mantissa for subnormal custom scientific
        // formats. General deliberately uses the shortest representation.
        let (body, power) =
            scientific_number(&format!("{:.16e}", value.abs()), precision, integer_digits);
        let sign = numeric.get(index + 1);
        let start = index + 1 + usize::from(matches!(sign, Some(('+', false) | ('-', false))));
        let suffix = format!(
            "E{}{}",
            if power < 0 {
                "-"
            } else if sign == Some(&('-', false)) {
                ""
            } else {
                "+"
            },
            integer_mask(&power.unsigned_abs().to_string(), &numeric[start..])
        );
        (body, suffix)
    } else {
        (fixed(value.abs(), precision), String::new())
    };
    let negative = value < 0. && number.bytes().any(|b| matches!(b, b'1'..=b'9'));
    let (whole, decimal) = number.split_once('.').unwrap_or((&number, ""));
    let mut shown = if point == 0 {
        if whole == "0" {
            String::new()
        } else {
            whole.into()
        }
    } else {
        integer_mask(if whole == "0" { "" } else { whole }, &mantissa[..point])
    };
    if point < mantissa.len() {
        shown.push('.');
        let mut digits = decimal.trim_end_matches('0').chars();
        for &(c, literal) in fraction {
            if !literal && matches!(c, '0' | '#' | '?') {
                if let Some(digit) = digits.next().or_else(|| padding(c)) {
                    shown.push(digit);
                }
            } else {
                shown.push(c);
            }
        }
    }
    let number = shown;
    let prefix: String = parts[..first].iter().map(|(c, _)| *c).collect();
    let suffix: String = parts[last + 1 + scale_commas..]
        .iter()
        .map(|(c, _)| *c)
        .collect();
    Some(format!(
        "{}{prefix}{number}{exp}{suffix}",
        if negative { "-" } else { "" }
    ))
}

// Placeholder placement follows numfmt's positional padding (see LICENSE.Numfmt).
fn padding(c: char) -> Option<char> {
    match c {
        '0' => Some('0'),
        '?' => Some(' '),
        _ => None,
    }
}

fn integer_mask(digits: &str, mask: &[(char, bool)]) -> String {
    let grouping = mask
        .iter()
        .rposition(|&(c, e)| !e && matches!(c, '0' | '#' | '?'))
        .is_some_and(|end| mask[..end].contains(&(',', false)))
        && mask
            .iter()
            .all(|&(c, escaped)| !escaped && matches!(c, '0' | '#' | '?' | ','));
    let minimum = mask
        .iter()
        .rev()
        .filter(|&&(c, e)| !e && matches!(c, '0' | '#' | '?'))
        .enumerate()
        .filter_map(|(i, &(c, _))| matches!(c, '0' | '?').then_some(i + 1))
        .last()
        .unwrap_or(0);
    let width = digits.len().max(minimum);
    let mut digits = digits.chars().rev();
    let mut reversed = String::new();
    let mut positions = 0;
    for &(c, literal) in mask.iter().rev() {
        if !literal && matches!(c, '0' | '#' | '?') {
            let digit = digits.next().or_else(|| padding(c));
            if grouping && positions < width && positions > 0 && positions % 3 == 0 {
                reversed.push(if digit.is_some_and(|d| d != ' ') {
                    ','
                } else {
                    ' '
                });
            }
            if let Some(digit) = digit {
                reversed.push(digit);
            }
            positions += 1;
        } else if literal || c != ',' {
            reversed.push(c);
        }
    }
    for digit in digits {
        if grouping && positions > 0 && positions % 3 == 0 {
            reversed.push(',');
        }
        reversed.push(digit);
        positions += 1;
    }
    reversed.chars().rev().collect()
}

fn fraction_text(
    parts: &[(char, bool)],
    slash: usize,
    value: f64,
    work: &mut usize,
) -> Option<String> {
    *work = work.checked_sub(parts.len().checked_mul(8)?.checked_add(2048)?)?;
    let placeholder = |&(c, escaped): &(char, bool)| !escaped && matches!(c, '0' | '#' | '?');
    let num_end = parts[..slash].iter().rposition(placeholder)? + 1;
    let num_start = parts[..num_end]
        .iter()
        .rposition(|p| !placeholder(p))
        .map_or(0, |i| i + 1);
    let den_start = slash
        + 1
        + parts[slash + 1..]
            .iter()
            .position(|&(c, e)| !e && (c.is_ascii_digit() || matches!(c, '#' | '?')))?;
    let den_end = den_start
        + parts[den_start..]
            .iter()
            .take_while(|&&(c, e)| !e && (c.is_ascii_digit() || matches!(c, '#' | '?')))
            .count();
    let numerator_mask = &parts[num_start..num_end];
    let mut denominator_mask = parts[den_start..den_end].to_vec();
    let fixed_denominator: String = denominator_mask
        .iter()
        .filter_map(|&(c, _)| c.is_ascii_digit().then_some(c))
        .collect();
    let fixed_denominator = fixed_denominator
        .parse::<f64>()
        .ok()
        .filter(|n| *n > 0. && n.is_finite());
    let padded = numerator_mask.contains(&('?', false)) || denominator_mask.contains(&('?', false));
    if padded {
        for (c, _) in &mut denominator_mask {
            if c.is_ascii_digit() {
                *c = '?';
            }
        }
    }
    let forced = numerator_mask.contains(&('0', false)) || denominator_mask.contains(&('0', false));
    let num_padding = numerator_mask.iter().any(|&(c, _)| matches!(c, '0' | '?'));
    let den_padding = denominator_mask
        .iter()
        .any(|&(c, _)| matches!(c, '0' | '?'))
        || padded && denominator_mask.last() == Some(&('#', false));
    let integer_end = parts[..num_start]
        .iter()
        .rposition(placeholder)
        .map(|i| i + 1);
    let commas = parts[den_end..]
        .iter()
        .take_while(|p| **p == (',', false))
        .count();
    let mut value = value;
    for _ in 0..commas {
        value /= 1000.;
    }
    let absolute = if value.fract() == 0. {
        value.abs()
    } else {
        // GOffice nudges non-integers up before selecting a convergent.
        value.abs().next_up()
    };
    let mut whole = absolute.trunc();
    let decimal = absolute.fract();
    let (mut num, den) = if let Some(den) = fixed_denominator {
        let product = decimal * den;
        if !product.is_finite() {
            return None;
        }
        (fixed(product, 0).parse::<f64>().ok()?, den)
    } else {
        fraction_parts(decimal, denominator_mask.len(), work)?
    };
    if integer_end.is_some() {
        if num == den {
            whole += 1.;
            num = 0.;
        }
    } else {
        num += den * whole;
        if !num.is_finite() {
            return None;
        }
    }
    let show = forced || num != 0. || integer_end.is_none();
    let numerator = if show && (num != 0. || integer_end.is_none()) {
        fixed(num, 0)
    } else {
        String::new()
    };
    let denominator = if show { fixed(den, 0) } else { String::new() };
    let mut result = if value < 0. {
        "-".into()
    } else {
        String::new()
    };
    let literal = |slice: &[(char, bool)]| slice.iter().map(|p| p.0).collect::<String>();
    if let Some(end) = integer_end {
        let start = parts[..end].iter().position(placeholder)?;
        result.push_str(&literal(&parts[..start]));
        let whole = if whole != 0. || !show || parts[start..end].contains(&('0', false)) {
            fixed(whole, 0)
        } else {
            String::new()
        };
        result.push_str(&integer_mask(&whole, &parts[start..end]));
        if show && !whole.is_empty() {
            result.push_str(&literal(&parts[end..num_start]));
        } else if !show && den_padding && (!whole.is_empty() || num_padding) {
            result.extend(std::iter::repeat_n(' ', num_start - end));
        }
    } else {
        result.push_str(&literal(&parts[..num_start]));
    }
    result.push_str(&integer_mask(&numerator, numerator_mask));
    if show {
        result.push_str(&literal(&parts[num_end..den_start]));
    } else if num_padding || den_padding {
        result.extend(std::iter::repeat_n(' ', den_start - num_end));
    }
    if !padded && fixed_denominator.is_none() {
        // Mandatory denominator zeros pad on the left: 1/001 is still one.
        result.push_str(&integer_mask(&denominator, &denominator_mask));
    } else {
        let mut digits = denominator.chars();
        for &(c, _) in &denominator_mask {
            if let Some(digit) = digits.next().or_else(|| {
                if c.is_ascii_digit() && fixed_denominator.is_some() {
                    Some(' ')
                } else {
                    padding(c)
                }
            }) {
                result.push(digit);
            }
        }
        result.extend(digits);
    }
    result.push_str(&literal(&parts[den_end + commas..]));
    Some(result)
}

// GOffice's bounded convergent selection, shared with the TypeScript formatter.
// Bound every iteration and keep numerator/denominator arithmetic within i32.
fn fraction_parts(value: f64, digits: usize, work: &mut usize) -> Option<(f64, f64)> {
    if value.fract() == 0. {
        return Some((value, 1.));
    }
    let limit = (10f64.powi(digits.min(10) as i32) - 1.).min(i32::MAX as f64);
    let (mut previous_num, mut previous_den) = (0., 1.);
    let (mut num, mut den) = (1., 0.);
    let (mut x, mut y) = (value, 1.);
    for _ in 0..128 {
        *work = work.checked_sub(64)?;
        let quotient = (x / y).floor();
        if num != 0. && quotient > (i32::MAX as f64 - previous_num) / num
            || den != 0. && quotient > (i32::MAX as f64 - previous_den) / den
            || quotient * den + previous_den > limit
        {
            break;
        }
        let remainder = x - quotient * y;
        let next_num = quotient * num + previous_num;
        let next_den = quotient * den + previous_den;
        x = y;
        y = remainder;
        previous_num = num;
        previous_den = den;
        num = next_num;
        den = next_den;
        if y <= 1e-10 {
            break;
        }
    }
    Some((num, den))
}

pub(super) fn precision_as_displayed(n: f64, format: &str, work: &mut usize) -> Option<f64> {
    use super::dates;
    *work = work.checked_sub(format.len().checked_mul(32)?.checked_add(512)?)?;
    let Ok(sections) = dates::sections(format, true) else {
        return Some(n);
    };
    let Some((section, _)) = dates::select(&sections, n) else {
        return Some(n);
    };
    let pattern = &section.pattern;
    let tokens = dates::tokens(pattern, work).ok()?;
    if format_kind(&tokens, section.currency) != FormatKind::Number
        || pattern.eq_ignore_ascii_case("General")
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

fn fixed(value: f64, precision: usize) -> String {
    // Round the native decimal input representation, not the slightly lower
    // binary value of numbers such as 1.005 and 2.675.
    let source = number(value, true);
    fixed_decimal(&source, precision, 0)
}

fn fixed_decimal(source: &str, precision: usize, shift: i32) -> String {
    let (mantissa, exponent) = source
        .split_once('E')
        .map_or((source, 0), |(s, e)| (s, e.parse::<i32>().unwrap()));
    let point = mantissa.find('.').unwrap_or(mantissa.len()) as i32 + exponent + shift;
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

#[cfg(test)]
mod tests {
    use super::{Mode, text};

    #[test]
    fn fractions_and_padding_are_bounded() {
        for pattern in ["# ?/?", "# ??/16", "#.????0", "0.00E+??0"] {
            assert!(text(1.2345, pattern, false, Mode::ExcelDisplay, &mut 1).is_none());
            assert!(text(1.2345, pattern, false, Mode::ExcelDisplay, &mut 100_000).is_some());
        }
        let pattern = format!("# ?/{}", "?".repeat(10_000));
        assert!(text(0.123456789, &pattern, false, Mode::ExcelDisplay, &mut 100).is_none());
        let rendered = text(
            0.123456789,
            &pattern,
            false,
            Mode::ExcelDisplay,
            &mut 1_000_000,
        )
        .unwrap();
        assert!(rendered.len() < 11_000);
        for n in [f64::MAX, 5e-324, 1e-20, -1e-20] {
            assert!(text(n, "# ?/?", false, Mode::ExcelDisplay, &mut 100_000).is_some());
        }
    }
}
