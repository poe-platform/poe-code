// QUERY uses ICU DecimalFormat patterns. Excel's masks differ in significant
// digits, grouping, exponent signs and rounding. Follow ICU 74's decimal rules
// (LICENSE.UNICODE), retaining typed values with derived literal display masks.
use super::{Error, Result, charge};
use std::sync::Arc;

pub(super) fn format(pattern: &str, value: f64, work: &mut usize) -> Result<Option<Arc<str>>> {
    charge(work, pattern.len().saturating_mul(64).saturating_add(2048))?;
    let default_pattern = pattern.is_empty();
    let pattern = if default_pattern { "0.######" } else { pattern };
    let tokens = super::super::super::dates::tokens(pattern, work).map_err(|_| Error::Limit)?;
    let parts: Vec<_> = tokens
        .iter()
        .flat_map(|t| t.text.chars().map(|c| (c, t.escaped)))
        .collect();
    let mut sections = parts.split(|p| *p == (';', false));
    let positive = sections.next().unwrap();
    let negative = sections.next();
    let placeholder = |p: &(char, bool)| matches!(p, ('0' | '#' | '@', false));
    let Some(first) = positive.iter().position(placeholder) else {
        return Ok(None);
    };
    let last = positive.iter().rposition(placeholder).unwrap();
    let first = first - usize::from(first > 0 && positive[first - 1] == ('.', false));
    // A trailing decimal separator is significant even with no fraction digits.
    let last = last + usize::from(positive.get(last + 1) == Some(&('.', false)));
    let exponent = positive[first..=last]
        .iter()
        .position(|p| *p == ('E', false))
        .map(|i| i + first);
    let mantissa = &positive[first..exponent.unwrap_or(last + 1)];
    let explicit_sign = exponent.is_some_and(|i| positive.get(i + 1) == Some(&('+', false)));
    let exponent_start = exponent.map(|i| i + 1 + usize::from(explicit_sign));
    if exponent_start
        .is_some_and(|i| i > last || positive[i..=last].iter().any(|p| *p != ('0', false)))
        || mantissa
            .iter()
            .any(|p| !matches!(p, ('0' | '#' | '@' | '.' | ',', false)))
        || mantissa.iter().filter(|p| **p == ('.', false)).count() > 1
    {
        return Ok(None);
    }
    let point = mantissa
        .iter()
        .position(|p| *p == ('.', false))
        .unwrap_or(mantissa.len());
    let whole = &mantissa[..point];
    let fraction = mantissa.get(point + 1..).unwrap_or(&[]);
    let significant = mantissa.iter().position(|p| *p == ('@', false));
    if significant.is_some() && (point < mantissa.len() || mantissa.contains(&('0', false)))
        || fraction.contains(&(',', false))
    {
        return Ok(None);
    }
    let min_integer = whole.iter().filter(|p| **p == ('0', false)).count();
    let max_integer = whole.iter().filter(|p| placeholder(p)).count();
    let min_fraction = fraction
        .iter()
        .filter(|p| **p == ('0', false))
        .count()
        .max(usize::from(max_integer == 0));
    let engineering =
        exponent.is_some() && significant.is_none() && max_integer > 1 && max_integer > min_integer;
    let min_integer = if significant.is_some() || engineering {
        1
    } else if max_integer > 0 {
        min_integer.max(1)
    } else {
        0
    };
    let min_digits = if significant.is_some() {
        mantissa.iter().filter(|p| **p == ('@', false)).count()
    } else if exponent.is_some() {
        min_integer + min_fraction
    } else {
        1
    };
    let mut shift = 0;
    let mut multipliers = 0;
    for &(c, escaped) in positive {
        if !escaped && matches!(c, '%' | '‰') {
            shift += if c == '%' { 2 } else { 3 };
            multipliers += 1;
        }
    }
    if multipliers > 1 {
        return Ok(None);
    }

    // Round the shortest decimal representation to avoid binary noise at ties.
    // Decimal scaling avoids overflow or underflow in percentages and per-mille.
    let scientific = format!("{:e}", value.abs());
    let (body, power) = scientific.split_once('e').ok_or(Error::Invalid)?;
    let mut power: i32 = power.parse().map_err(|_| Error::Invalid)?;
    if value != 0. {
        power += shift;
    }
    let mut digits: Vec<u8> = body.bytes().filter(|b| *b != b'.').collect();
    let keep = if let Some(start) = significant {
        mantissa[start..].iter().filter(|p| placeholder(p)).count() as i64
    } else if exponent.is_some() {
        let required = whole.iter().filter(|p| **p == ('0', false)).count();
        if required == 0 && fraction.is_empty() {
            i64::MAX
        } else {
            (required.max(usize::from(max_integer > 0)) + fraction.len()).max(1) as i64
        }
    } else {
        i64::from(power) + 1 + fraction.len() as i64
    };
    if keep < 0 {
        digits = vec![b'0'];
        power = 0;
    } else if (keep as u64) < digits.len() as u64 {
        let keep = keep as usize;
        let tail = &digits[keep..];
        let up = tail[0] > b'5'
            || tail[0] == b'5'
                && (tail[1..].iter().any(|b| *b != b'0')
                    || keep > 0 && (digits[keep - 1] - b'0') % 2 == 1);
        digits.truncate(keep);
        if up {
            let mut carry = true;
            for digit in digits.iter_mut().rev() {
                if *digit == b'9' {
                    *digit = b'0';
                } else {
                    *digit += 1;
                    carry = false;
                    break;
                }
            }
            if carry {
                if digits.is_empty() {
                    digits.push(b'1');
                } else {
                    digits[0] = b'1';
                }
                power += 1;
            }
        }
        if digits.is_empty() || digits.iter().all(|b| *b == b'0') {
            digits = vec![b'0'];
            power = 0;
        }
    }
    while digits.len() > 1 && digits.last() == Some(&b'0') {
        digits.pop();
    }
    let zero = digits == [b'0'];
    let output_exponent = if zero {
        0
    } else if engineering {
        power.div_euclid(max_integer as i32) * max_integer as i32
    } else if exponent.is_some() {
        power + 1 - min_integer as i32
    } else {
        0
    };
    let integer_places = if zero {
        min_integer as i32
    } else {
        power - output_exponent + 1
    };
    digits.resize(digits.len().max(min_digits), b'0');
    let mut integer = String::new();
    let mut decimal = String::new();
    if integer_places <= 0 {
        decimal.extend(std::iter::repeat_n('0', (-integer_places) as usize));
        decimal.extend(digits.iter().map(|b| *b as char));
    } else {
        let length = integer_places as usize;
        integer.extend(
            digits[..digits.len().min(length)]
                .iter()
                .map(|b| *b as char),
        );
        integer.extend(std::iter::repeat_n(
            '0',
            length.saturating_sub(digits.len()),
        ));
        decimal.extend(
            digits
                .get(length..)
                .unwrap_or(&[])
                .iter()
                .map(|b| *b as char),
        );
    }
    if exponent.is_none() && significant.is_none() {
        decimal.truncate(decimal.trim_end_matches('0').len());
        decimal.extend(std::iter::repeat_n(
            '0',
            min_fraction.saturating_sub(decimal.len()),
        ));
    }
    if integer.len() < min_integer {
        integer.insert_str(0, &"0".repeat(min_integer - integer.len()));
    }
    let groups: Vec<_> = whole
        .split(|p| *p == (',', false))
        .map(|s| s.iter().filter(|p| placeholder(p)).count())
        .collect();
    if exponent.is_none() && groups.len() > 1 {
        let primary = groups[groups.len() - 1];
        let secondary = if groups.len() > 2 {
            groups[groups.len() - 2]
        } else {
            primary
        };
        if primary == 0 || secondary == 0 {
            return Ok(None);
        }
        let mut position = integer.len().saturating_sub(primary);
        while position > 0 {
            integer.insert(position, ',');
            position = position.saturating_sub(secondary);
        }
    }
    let section = if value.is_sign_negative() {
        negative.unwrap_or(positive)
    } else {
        positive
    };
    let Some(start) = section.iter().position(placeholder) else {
        return Ok(None);
    };
    let start = start - usize::from(start > 0 && section[start - 1] == ('.', false));
    let end = section.iter().rposition(placeholder).unwrap();
    let end = end + usize::from(section.get(end + 1) == Some(&('.', false)));
    let mut shown = String::new();
    if value.is_sign_negative() && negative.is_none() {
        shown.push('-');
    }
    shown.extend(section[..start].iter().map(|p| p.0));
    shown.push_str(&integer);
    if !decimal.is_empty() || point < mantissa.len() && fraction.is_empty() {
        shown.push('.');
        shown.push_str(&decimal);
    }
    if let Some(start) = exponent_start {
        shown.push('E');
        if output_exponent < 0 {
            shown.push('-');
        } else if explicit_sign {
            shown.push('+');
        }
        shown.push_str(&format!(
            "{:0width$}",
            output_exponent.unsigned_abs(),
            width = last - start + 1
        ));
    }
    shown.extend(section[end + 1..].iter().map(|p| p.0));
    // Reuse the column mask whenever Excel displays the same text. Otherwise
    // ordinary numeric queries would export one custom style per result cell.
    if !default_pattern
        && super::super::super::number_format::text(
            value,
            pattern,
            false,
            super::super::super::number_format::Mode::ExcelDisplay,
            work,
        )
        .ok_or(Error::Limit)?
            == shown
    {
        return Ok(None);
    }
    charge(work, shown.len().saturating_mul(3).saturating_add(64))?;
    Ok(Some(Arc::from(
        shown.chars().flat_map(|c| ['\\', c]).collect::<String>(),
    )))
}
