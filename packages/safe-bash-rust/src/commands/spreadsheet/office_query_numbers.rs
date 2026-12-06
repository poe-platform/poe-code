// QUERY uses ICU DecimalFormat patterns. Excel's masks differ in significant
// digits, grouping, exponent signs and rounding. Follow ICU 74's decimal rules
// (LICENSE.UNICODE), retaining typed values with derived literal display masks.
use super::{Error, Result, charge};
use std::sync::Arc;

pub(super) fn format(
    pattern: &str,
    icu_pattern: &str,
    value: f64,
    work: &mut usize,
) -> Result<Option<Arc<str>>> {
    charge(work, pattern.len().saturating_mul(64).saturating_add(2048))?;
    let default_pattern = pattern.is_empty();
    let pattern = if default_pattern { "0.######" } else { pattern };
    let mut parts = Vec::new();
    let mut pads = Vec::new();
    let mut chars = if default_pattern {
        "0.######"
    } else {
        icu_pattern
    }
    .chars()
    .peekable();
    let mut quoted = false;
    let mut padded = false;
    while let Some(c) = chars.next() {
        if c == '\'' {
            if chars.peek() == Some(&'\'') {
                chars.next();
                parts.push(('\'', true));
            } else {
                quoted = !quoted;
            }
        } else if c == '*' && !quoted {
            // ICU consumes one literal (a code point or a quoted string).
            // Retain the whole string: Excel's fill character has different
            // semantics, and ICU4J repeats multi-code-point padding intact.
            if padded {
                return Ok(None);
            }
            padded = true;
            let Some(c) = chars.next() else {
                return Ok(None);
            };
            let mut pad = String::new();
            if c == '\'' {
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(c) => pad.push(c),
                        None => return Ok(None),
                    }
                }
                if pad.is_empty() {
                    pad.push('\'');
                }
            } else {
                pad.push(c);
            }
            pads.push((parts.len(), pad));
        } else {
            if c == ';' && !quoted {
                padded = false;
            }
            parts.push((c, quoted));
        }
    }
    if quoted {
        return Ok(None);
    }
    let mut sections = parts.split(|p| *p == (';', false));
    let positive = sections.next().unwrap();
    let negative = sections.next();
    // DecimalFormat's default constructor ignores fractional and increment
    // rounding in a positive currency pattern. US QUERY symbols use USD's two
    // decimal places; significant-digit patterns still supply their precision.
    let currency = positive.contains(&('¤', false));
    let placeholder = |p: &(char, bool)| matches!(p, ('0'..='9' | '#' | '@', false));
    for (offset, _) in &pads {
        let begin = parts[..*offset]
            .iter()
            .rposition(|p| *p == (';', false))
            .map_or(0, |i| i + 1);
        let end = parts[*offset..]
            .iter()
            .position(|p| *p == (';', false))
            .map_or(parts.len(), |i| i + offset);
        let section = &parts[begin..end];
        let (Some(first), Some(last)) = (
            section.iter().position(placeholder),
            section.iter().rposition(placeholder),
        ) else {
            return Ok(None);
        };
        let first = begin + first - usize::from(first > 0 && section[first - 1] == ('.', false));
        let last = begin + last + usize::from(section.get(last + 1) == Some(&('.', false)));
        if ![begin, first, last + 1, end].contains(offset) {
            return Ok(None);
        }
    }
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
            .any(|p| !matches!(p, ('0'..='9' | '#' | '@' | '.' | ',', false)))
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
    if significant.is_some()
        && (point < mantissa.len() || mantissa.iter().any(|p| matches!(p, ('0'..='9', false))))
        || fraction.contains(&(',', false))
    {
        return Ok(None);
    }
    let min_integer = whole
        .iter()
        .filter(|p| matches!(p, ('0'..='9', false)))
        .count();
    let max_integer = whole.iter().filter(|p| placeholder(p)).count();
    let min_fraction = if currency {
        2
    } else {
        fraction
            .iter()
            .filter(|p| matches!(p, ('0'..='9', false)))
            .count()
            .max(usize::from(max_integer == 0))
    };
    let max_fraction = if currency { 2 } else { fraction.len() };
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

    // ICU4J PatternStringParser retains the exact decimal increment. Google’s
    // datasource formatter uses this path, without a floating-point conversion.
    let mut coefficient: Vec<u8> = mantissa
        .iter()
        .filter_map(|p| match p {
            ('0'..='9', false) => Some(p.0 as u8 - b'0'),
            _ => None,
        })
        .collect();
    let increment = if !currency && let Some(first) = coefficient.iter().position(|d| *d != 0) {
        coefficient.drain(..first);
        let mut magnitude = -(fraction
            .iter()
            .filter(|p| matches!(p, ('0'..='9', false)))
            .count() as i32);
        while coefficient.last() == Some(&0) {
            coefficient.pop();
            magnitude += 1;
        }
        Some((coefficient, magnitude))
    } else {
        None
    };
    // Round the shortest decimal representation to avoid binary noise at ties.
    // Decimal scaling avoids overflow or underflow in percentages and per-mille.
    let scientific = format!("{:e}", value.abs());
    let (body, power) = scientific.split_once('e').ok_or(Error::Invalid)?;
    let mut power: i32 = power.parse().map_err(|_| Error::Invalid)?;
    if value != 0. {
        power += shift;
    }
    let mut digits: Vec<u8> = body.bytes().filter(|b| *b != b'.').collect();
    let mut increment_exponent = None;
    if let Some((coefficient, magnitude)) = &increment {
        let exponent_for = |power: i32| {
            if engineering {
                power.div_euclid(max_integer as i32) * max_integer as i32
            } else {
                power + 1 - min_integer as i32
            }
        };
        let mut scale = if exponent.is_some() && value != 0. {
            exponent_for(power)
        } else {
            0
        };
        power -= scale;
        round_increment(&mut digits, &mut power, coefficient, *magnitude, work)?;
        if exponent.is_some() {
            // ICU RoundingImpl::chooseMultiplierAndApply re-applies rounding
            // after a carry changes the scientific/engineering exponent.
            let next = exponent_for(power + scale);
            if digits != [b'0'] && next > scale {
                power -= next - scale;
                scale = next;
                round_increment(&mut digits, &mut power, coefficient, *magnitude, work)?;
            }
            increment_exponent = Some(scale);
        }
        power += scale;
    }
    let keep = if let Some(start) = significant {
        mantissa[start..].iter().filter(|p| placeholder(p)).count() as i64
    } else if currency && exponent.is_some() {
        // Currency precision applies to the displayed mantissa, including all
        // integer places in engineering notation.
        let whole = if engineering {
            power.rem_euclid(max_integer as i32) as usize + 1
        } else {
            min_integer
        };
        (whole + max_fraction) as i64
    } else if exponent.is_some() {
        let required = whole
            .iter()
            .filter(|p| matches!(p, ('0'..='9', false)))
            .count();
        if required == 0 && fraction.is_empty() {
            i64::MAX
        } else {
            (required.max(usize::from(max_integer > 0)) + fraction.len()).max(1) as i64
        }
    } else {
        i64::from(power) + 1 + max_fraction as i64
    };
    if increment.is_none() && keep < 0 {
        digits = vec![b'0'];
        power = 0;
    } else if increment.is_none() && (keep as u64) < digits.len() as u64 {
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
    let output_exponent = if let Some(scale) = increment_exponent {
        scale
    } else if zero {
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
    if increment.is_some() || (exponent.is_none() || currency) && significant.is_none() {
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
    let singular = power == 0
        && digits[0] == b'1'
        && digits[1..].iter().all(|d| *d == b'0')
        && decimal.is_empty();
    let mut shown = String::new();
    if value.is_sign_negative() && negative.is_none() {
        shown.push('-');
    }
    append_affix(&mut shown, &section[..start], singular);
    let prefix_currency =
        section[..start].last() == Some(&('¤', false)) && shown.ends_with(char::is_alphabetic);
    let mut prefix_end = shown.len();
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
    let mut suffix_start = shown.len();
    append_affix(&mut shown, &section[end + 1..], singular);
    let suffix_currency = section.get(end + 1) == Some(&('¤', false))
        && shown[suffix_start..].starts_with(char::is_alphabetic);
    if let Some((offset, pad)) = pads.first().filter(|(offset, _)| *offset <= positive.len()) {
        // ICU4J Padder measures code points, including the selected sign and
        // affixes. Only the positive subpattern supplies width and position.
        let count = positive.len().saturating_sub(shown.chars().count());
        charge(work, count.saturating_mul(pad.len()).saturating_mul(4))?;
        let padding = pad.repeat(count);
        let offset = if *offset == 0 {
            prefix_end += padding.len();
            suffix_start += padding.len();
            0
        } else if *offset == first {
            suffix_start += padding.len();
            prefix_end
        } else if *offset == last + 1 {
            let offset = suffix_start;
            suffix_start += padding.len();
            offset
        } else {
            shown.len()
        };
        shown.insert_str(offset, &padding);
    }
    // ICU adds currency spacing after internal padding. Spacing is not part
    // of the padding width; a nondigit pad next to an ISO code needs no space.
    let number = &shown[prefix_end..suffix_start];
    let before = prefix_currency
        && number
            .chars()
            .next()
            .is_some_and(crate::commands::search::is_unicode_decimal_digit);
    let after = suffix_currency
        && number
            .chars()
            .next_back()
            .is_some_and(crate::commands::search::is_unicode_decimal_digit);
    if after {
        shown.insert(suffix_start, '\u{a0}');
    }
    if before {
        shown.insert(prefix_end, '\u{a0}');
    }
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

fn append_affix(result: &mut String, parts: &[(char, bool)], singular: bool) {
    let mut index = 0;
    while index < parts.len() {
        if parts[index] == ('¤', false) {
            let count = parts[index..]
                .iter()
                .take_while(|p| **p == ('¤', false))
                .count();
            result.push_str(match count {
                1 | 5 => "$",
                2 => "USD",
                3 if singular => "US dollar",
                3 => "US dollars",
                _ => "\u{fffd}",
            });
            index += count;
        } else {
            result.push(parts[index].0);
            index += 1;
        }
    }
}

// ICU4J DecimalQuantity_AbstractBCD::roundToIncrement divides, rounds half-even,
// then multiplies back. Decimal digit arithmetic keeps both the increment and
// the value exact, with work charged before allocating aligned operands.
fn round_increment(
    digits: &mut Vec<u8>,
    power: &mut i32,
    coefficient: &[u8],
    magnitude: i32,
    work: &mut usize,
) -> Result<()> {
    let scale = *power + 1 - digits.len() as i32;
    let common = scale.min(magnitude);
    let numerator_len = digits.len().saturating_add((scale - common) as usize);
    let divisor_len = coefficient
        .len()
        .saturating_add((magnitude - common) as usize);
    charge(
        work,
        numerator_len
            .saturating_add(divisor_len)
            .saturating_mul(divisor_len.saturating_add(coefficient.len()))
            .saturating_mul(32)
            .saturating_add(2048),
    )?;
    let mut divisor = coefficient.to_vec();
    divisor.resize(divisor_len, 0);
    let mut remainder = Vec::new();
    let mut quotient = Vec::new();
    for i in 0..numerator_len {
        let digit = digits.get(i).copied().unwrap_or(b'0') - b'0';
        if !remainder.is_empty() || digit != 0 {
            remainder.push(digit);
        }
        let mut q = 0;
        while remainder.len() > divisor.len()
            || remainder.len() == divisor.len() && remainder >= divisor
        {
            let mut borrow = 0i16;
            for j in 0..remainder.len() {
                let at = remainder.len() - 1 - j;
                let difference = i16::from(remainder[at])
                    - borrow
                    - i16::from(divisor.len().checked_sub(j + 1).map_or(0, |i| divisor[i]));
                borrow = i16::from(difference < 0);
                remainder[at] = (difference + borrow * 10) as u8;
            }
            let leading = remainder.iter().take_while(|d| **d == 0).count();
            remainder.drain(..leading);
            q += 1;
        }
        if !quotient.is_empty() || q != 0 {
            quotient.push(q);
        }
    }
    let mut twice = remainder;
    let mut carry = 0;
    for digit in twice.iter_mut().rev() {
        let sum = *digit * 2 + carry;
        *digit = sum % 10;
        carry = sum / 10;
    }
    if carry > 0 {
        twice.insert(0, carry);
    }
    let half = twice
        .len()
        .cmp(&divisor.len())
        .then_with(|| twice.cmp(&divisor));
    if half.is_gt() || half.is_eq() && quotient.last().is_some_and(|d| d % 2 == 1) {
        if let Some(i) = quotient.iter().rposition(|d| *d != 9) {
            quotient[i] += 1;
            quotient[i + 1..].fill(0);
        } else {
            quotient.fill(0);
            quotient.insert(0, 1);
        }
    }
    let mut result = vec![0u8; quotient.len() + coefficient.len()];
    for (i, a) in quotient.iter().rev().enumerate() {
        let mut carry = 0;
        for (j, b) in coefficient.iter().rev().enumerate() {
            let sum = result[i + j] + a * b + carry;
            result[i + j] = sum % 10;
            carry = sum / 10;
        }
        result[i + coefficient.len()] = carry;
    }
    while result.last() == Some(&0) {
        result.pop();
    }
    if result.is_empty() {
        *digits = vec![b'0'];
        *power = 0;
    } else {
        *power = magnitude + result.len() as i32 - 1;
        result.reverse();
        while result.len() > 1 && result.last() == Some(&0) {
            result.pop();
        }
        for digit in &mut result {
            *digit += b'0';
        }
        *digits = result;
    }
    Ok(())
}
