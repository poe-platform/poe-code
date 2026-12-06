// QUERY uses ICU DecimalFormat scientific patterns. Excel's masks differ in
// exponent signs, significant digits, rounding, and fixed-width mantissas.
// Follow ICU 74 DecimalFormat's scientific rules (LICENSE.UNICODE), keeping the
// typed value and attaching a derived literal display mask like QUERY dates.
use super::{Error, Result, charge};
use std::sync::Arc;

pub(super) fn format(pattern: &str, value: f64, work: &mut usize) -> Result<Option<Arc<str>>> {
    if !pattern.contains('E') {
        return Ok(None);
    }
    charge(work, pattern.len().saturating_mul(64).saturating_add(1024))?;
    let tokens = super::super::super::dates::tokens(pattern, work).map_err(|_| Error::Limit)?;
    let parts: Vec<_> = tokens
        .iter()
        .flat_map(|token| token.text.chars().map(|c| (c, token.escaped)))
        .collect();
    let mut sections = parts.split(|p| *p == (';', false));
    let positive = sections.next().unwrap();
    let negative = sections.next();
    let Some(first) = positive
        .iter()
        .position(|p| matches!(p, ('0' | '#', false)))
    else {
        return Ok(None);
    };
    let Some(last) = positive.iter().rposition(|p| *p == ('0', false)) else {
        return Ok(None);
    };
    let first = first - usize::from(first > 0 && positive[first - 1] == ('.', false));
    let Some(exponent) = positive[first..=last]
        .iter()
        .position(|p| *p == ('E', false))
        .map(|i| i + first)
    else {
        return Ok(None);
    };
    let mantissa = &positive[first..exponent];
    let explicit_sign = positive.get(exponent + 1) == Some(&('+', false));
    let exponent_start = exponent + 1 + usize::from(explicit_sign);
    if exponent_start > last
        || positive[exponent_start..=last]
            .iter()
            .any(|p| *p != ('0', false))
        || mantissa
            .iter()
            .any(|p| !matches!(p, ('0' | '#' | '.', false)))
        || mantissa.iter().filter(|p| **p == ('.', false)).count() > 1
    {
        return Ok(None);
    }
    let point = mantissa
        .iter()
        .position(|p| *p == ('.', false))
        .unwrap_or(mantissa.len());
    let min_integer = mantissa[..point]
        .iter()
        .filter(|p| **p == ('0', false))
        .count();
    let max_integer = point;
    let fraction = mantissa.get(point + 1..).unwrap_or(&[]);
    let min_fraction = fraction.iter().filter(|p| **p == ('0', false)).count();
    let engineering = max_integer > 1 && max_integer > min_integer;
    let unlimited = min_integer == 0 && fraction.is_empty();
    let max_digits = if unlimited {
        usize::MAX
    } else {
        min_integer.max(usize::from(max_integer > 0)) + fraction.len()
    }
    .max(1);
    let min_integer = if engineering {
        1
    } else if max_integer > 0 {
        min_integer.max(1)
    } else {
        0
    };
    let min_digits = min_integer + min_fraction;

    // The shortest decimal representation avoids introducing binary noise at
    // decimal ties. Round significant digits with ICU's default half-even rule.
    // Decimal shifts also avoid overflow and underflow for percent and tiny values.
    let scientific = format!("{:e}", value.abs());
    let (body, power) = scientific.split_once('e').ok_or(Error::Invalid)?;
    let mut power: i32 = power.parse().map_err(|_| Error::Invalid)?;
    let mut digits: Vec<u8> = body.bytes().filter(|b| *b != b'.').collect();
    if digits.len() > max_digits {
        let tail = &digits[max_digits..];
        let up = tail[0] > b'5'
            || tail[0] == b'5'
                && (tail[1..].iter().any(|b| *b != b'0')
                    || (digits[max_digits - 1] - b'0') % 2 == 1);
        digits.truncate(max_digits);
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
                digits[0] = b'1';
                power += 1;
            }
        }
    }
    if value != 0. {
        for &(c, escaped) in positive {
            if !escaped {
                power += match c {
                    '%' => 2,
                    '‰' => 3,
                    _ => 0,
                };
            }
        }
    }
    let exponent = if value == 0. {
        0
    } else if engineering {
        power.div_euclid(max_integer as i32) * max_integer as i32
    } else {
        power + 1 - min_integer as i32
    };
    let integers = if value == 0. {
        min_integer
    } else {
        (power - exponent + 1) as usize
    };
    while digits.len() > 1 && digits.last() == Some(&b'0') {
        digits.pop();
    }
    digits.resize(digits.len().max(min_digits).max(integers), b'0');
    let mut shown = String::new();
    let section = if value.is_sign_negative() {
        negative.unwrap_or(positive)
    } else {
        positive
    };
    let start = section
        .iter()
        .position(|p| matches!(p, ('0' | '#', false)))
        .ok_or(Error::Invalid)?;
    let start = start - usize::from(start > 0 && section[start - 1] == ('.', false));
    let end = section
        .iter()
        .rposition(|p| matches!(p, ('0' | '#', false)))
        .ok_or(Error::Invalid)?;
    if value.is_sign_negative() && negative.is_none() {
        shown.push('-');
    }
    shown.extend(section[..start].iter().map(|p| p.0));
    shown.extend(digits[..integers].iter().map(|b| *b as char));
    if digits.len() > integers || point < mantissa.len() && fraction.is_empty() {
        shown.push('.');
        shown.extend(digits[integers..].iter().map(|b| *b as char));
    }
    shown.push('E');
    if exponent < 0 {
        shown.push('-');
    } else if explicit_sign {
        shown.push('+');
    }
    shown.push_str(&format!(
        "{:0width$}",
        exponent.unsigned_abs(),
        width = last - exponent_start + 1
    ));
    shown.extend(section[end + 1..].iter().map(|p| p.0));
    charge(work, shown.len().saturating_mul(3).saturating_add(64))?;
    Ok(Some(Arc::from(
        shown.chars().flat_map(|c| ['\\', c]).collect::<String>(),
    )))
}
