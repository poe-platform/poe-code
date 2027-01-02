use super::{Budget, E, Result, Value};

pub(super) fn format(value: &E, spec: &str, locale: &Value, budget: &mut Budget) -> Result<E> {
    let property = |name: &str, default: &str| {
        locale
            .get(name)
            .map(crate::value::text)
            .unwrap_or_else(|| default.into())
    };
    let chars = spec.chars().collect::<Vec<_>>();
    let mut i = 0;
    let mut fill = ' ';
    let mut align = '>';
    let mut sign = '-';
    let mut symbol = '\0';
    if chars.get(1).is_some_and(|c| "<>=^".contains(*c)) {
        fill = chars[0];
        align = chars[1];
        i = 2
    } else if chars.first().is_some_and(|c| "<>=^".contains(*c)) {
        align = chars[0];
        i = 1
    }
    if chars.get(i).is_some_and(|c| "+- (".contains(*c)) {
        sign = chars[i];
        i += 1
    }
    if chars.get(i).is_some_and(|c| "$#".contains(*c)) {
        symbol = chars[i];
        i += 1
    }
    if chars.get(i) == Some(&'0') {
        fill = '0';
        align = '=';
        i += 1
    }
    let mut width = 0usize;
    while let Some(d) = chars.get(i).and_then(|c| c.to_digit(10)) {
        width = width
            .checked_mul(10)
            .and_then(|n| n.checked_add(d as usize))
            .ok_or("Format width limit exceeded")?;
        i += 1
    }
    let grouping = chars.get(i) == Some(&',');
    if grouping {
        i += 1
    }
    let mut precision = None;
    if chars.get(i) == Some(&'.') {
        i += 1;
        let start = i;
        let mut n = 0usize;
        while let Some(d) = chars.get(i).and_then(|c| c.to_digit(10)) {
            n = n
                .checked_mul(10)
                .and_then(|n| n.checked_add(d as usize))
                .ok_or("Format precision limit exceeded")?;
            i += 1
        }
        if i == start {
            return Err("Invalid format precision".into());
        }
        precision = Some(n)
    }
    let trim = chars.get(i) == Some(&'~');
    if trim {
        i += 1
    }
    let kind = chars.get(i).copied().unwrap_or('\0');
    if i + usize::from(kind != '\0') != chars.len()
        || !"bcd efgoprsxX%n".contains(kind) && kind != '\0'
    {
        return Err(format!("Invalid format: {spec}"));
    }
    budget.charge(width)?;
    let p = precision
        .unwrap_or(if kind == '\0' { 12 } else { 6 })
        .min(100);
    let mut x = value.number();
    let negative = x < 0. || x == 0. && x.is_sign_negative();
    x = x.abs();
    let mut suffix = String::new();
    let mut body = if x.is_nan() {
        property("nan", "NaN")
    } else if !x.is_finite() {
        "Infinity".into()
    } else {
        match kind {
            'c' => value.text(),
            'b' | 'o' | 'x' | 'X' => {
                if x > u64::MAX as f64 {
                    return Err("Integer format value exceeds supported range".into());
                }
                let n = (x + 0.5).floor() as u64;
                match kind {
                    'b' => format!("{n:b}"),
                    'o' => format!("{n:o}"),
                    'x' => format!("{n:x}"),
                    _ => format!("{n:X}"),
                }
            }
            'd' => format!("{:.0}", x),
            'f' => format!("{x:.p$}"),
            '%' => {
                suffix.push_str(&property("percent", "%"));
                format!("{:.p$}", x * 100.)
            }
            'e' => scientific(x, p),
            's' => {
                let power = if x == 0. {
                    0
                } else {
                    ((x.log10() / 3.).floor() as i32).clamp(-8, 8)
                };
                let scaled = x / 10f64.powi(power * 3);
                let exponent = if scaled == 0. {
                    0
                } else {
                    scaled.log10().floor() as i32
                };
                let decimals = (p.max(1) as i32 - 1 - exponent).max(0) as usize;
                suffix.push_str(
                    [
                        "y", "z", "a", "f", "p", "n", "µ", "m", "", "k", "M", "G", "T", "P", "E",
                        "Z", "Y",
                    ][(power + 8) as usize],
                );
                format!("{scaled:.decimals$}")
            }
            'p' => {
                suffix.push_str(&property("percent", "%"));
                significant(x * 100., p.max(1), false)
            }
            'r' => significant(x, p.max(1), false),
            _ => significant(x, p.max(1), true),
        }
    };
    if (trim || kind == '\0')
        && let Some(dot) = body.find('.')
    {
        let end = body.find('e').unwrap_or(body.len());
        let mut last = end;
        while last > dot && body.as_bytes()[last - 1] == b'0' {
            last -= 1
        }
        if last == dot + 1 {
            last = dot
        }
        body.replace_range(last..end, "");
    }
    let end = body.find(['.', 'e']).unwrap_or(body.len());
    if body[..end].bytes().all(|c| c.is_ascii_digit()) && kind != 'c' {
        let integer = &body[..end];
        let mut parts = Vec::new();
        let groups = if let Some(Value::Array(v)) = locale.get("grouping") {
            v.iter()
                .map(crate::value::number)
                .map(|v| v.max(0.) as usize)
                .collect::<Vec<_>>()
        } else {
            vec![3]
        };
        if (grouping || kind == 'n') && !groups.is_empty() {
            let mut remaining = integer.len();
            let mut group = 0;
            while remaining > 0 {
                let count = groups[group % groups.len()];
                if count == 0 {
                    return Err("Locale grouping sizes must be positive".into());
                }
                let next = remaining.saturating_sub(count);
                parts.push(integer[next..remaining].to_string());
                remaining = next;
                group += 1;
            }
            parts.reverse();
        } else {
            parts.push(integer.into())
        }
        let mut localized = parts.join(&property("thousands", ","));
        let tail = &body[end..];
        if let Some(fraction) = tail.strip_prefix('.') {
            localized.push_str(&property("decimal", "."));
            localized.push_str(fraction)
        } else {
            localized.push_str(tail)
        }
        body = localized;
    }
    let negative = negative
        && (x.is_infinite() || body.chars().any(|c| c.is_ascii_digit() && c != '0') || sign == '+');
    let mut prefix = if negative {
        if sign == '(' {
            "(".into()
        } else {
            property("minus", "−")
        }
    } else {
        match sign {
            '+' => "+",
            ' ' => " ",
            _ => "",
        }
        .to_string()
    };
    if symbol == '$' {
        if let Some(Value::Array(currency)) = locale.get("currency") {
            if let Some(v) = currency.first() {
                prefix.push_str(&crate::value::text(v));
            }
            if let Some(v) = currency.get(1) {
                suffix.push_str(&crate::value::text(v));
            }
        } else {
            prefix.push('$')
        }
    } else if symbol == '#' {
        prefix.push_str(match kind {
            'b' => "0b",
            'o' => "0o",
            'x' | 'X' => "0x",
            _ => "",
        })
    }
    if negative && sign == '(' {
        suffix.push(')')
    }
    let used = prefix.chars().count() + body.chars().count() + suffix.chars().count();
    let n = width.saturating_sub(used);
    let padding = std::iter::repeat_n(fill, n).collect::<String>();
    let output = match align {
        '<' => format!("{prefix}{body}{suffix}{padding}"),
        '=' => format!("{prefix}{padding}{body}{suffix}"),
        '^' => {
            let left = n / 2;
            let right = n - left;
            format!(
                "{}{prefix}{body}{suffix}{}",
                std::iter::repeat_n(fill, left).collect::<String>(),
                std::iter::repeat_n(fill, right).collect::<String>()
            )
        }
        _ => format!("{padding}{prefix}{body}{suffix}"),
    };
    let output = if let Some(Value::Array(numerals)) = locale.get("numerals") {
        if numerals.len() != 10 {
            return Err("Locale numerals must have ten entries".into());
        }
        let mut localized = String::new();
        for c in output.chars() {
            if let Some(d) = c.to_digit(10) {
                localized.push_str(&crate::value::text(&numerals[d as usize]))
            } else {
                localized.push(c)
            }
        }
        localized
    } else {
        output
    };
    budget.charge(output.len())?;
    Ok(E::string(output))
}
fn scientific(x: f64, decimals: usize) -> String {
    let raw = format!("{x:.decimals$e}");
    if let Some((mantissa, exponent)) = raw.split_once('e') {
        let exponent = exponent.parse::<i32>().unwrap_or(0);
        format!("{mantissa}e{exponent:+}")
    } else {
        raw
    }
}
fn significant(x: f64, precision: usize, scientific_allowed: bool) -> String {
    if scientific_allowed {
        let raw = scientific(x, precision - 1);
        let (mantissa, exponent) = raw.split_once('e').unwrap();
        let exponent = exponent.parse::<i32>().unwrap();
        if exponent < -6 || exponent >= precision as i32 {
            return raw;
        }
        let mut digits = mantissa.replace('.', "");
        if exponent < 0 {
            return format!("0.{}{}", "0".repeat((-exponent - 1) as usize), digits);
        }
        let decimal = exponent as usize + 1;
        if decimal < digits.len() {
            digits.insert(decimal, '.');
        }
        return digits;
    }
    let exp = if x == 0. { 0 } else { x.log10().floor() as i32 };
    let decimals = (precision as i32 - 1 - exp).clamp(0, 320) as usize;
    format!("{x:.decimals$}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn general_notation_matches_recorded_reference_and_preserves_other_types() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/format-general-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let bits = crate::value::text(case.get("bits").unwrap());
            let value = f64::from_bits(u64::from_str_radix(&bits, 16).unwrap());
            let spec = crate::value::text(case.get("format").unwrap());
            let expected = crate::value::text(case.get("expected").unwrap());
            let actual = format(
                &E::Number(value),
                &spec,
                case.get("locale").unwrap_or(&Value::Null),
                &mut Budget::new(10_000, 1000),
            )
            .unwrap();
            if actual.text() != expected {
                failures.push(format!(
                    "{bits} {spec:?}: {:?} != {expected:?}",
                    actual.text()
                ));
            }
        }
        assert_eq!(cases.len(), 244);
        assert!(
            failures.is_empty(),
            "{} mismatches:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }

    #[test]
    fn general_notation_charges_output_bytes_and_padding() {
        for (value, spec, width, expected) in [
            (0.000025, ".17g", 0, "0.000025000000000000001"),
            (-0.000025, ".17g", 0, "−0.000025000000000000001"),
            (0.000025, ">28.17g", 28, "     0.000025000000000000001"),
        ] {
            let operations = width + expected.len();
            assert_eq!(
                format(
                    &E::Number(value),
                    spec,
                    &Value::Null,
                    &mut Budget::new(operations, 1000)
                )
                .unwrap()
                .text(),
                expected
            );
            assert_eq!(
                format(
                    &E::Number(value),
                    spec,
                    &Value::Null,
                    &mut Budget::new(operations - 1, 1000)
                )
                .unwrap_err(),
                "Vega operation limit exceeded"
            );
        }
    }

    #[test]
    fn nonfinite_signs_preserve_numeric_format_and_locale_controls() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/format-infinity-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let spec = crate::value::text(case.get("format").unwrap());
            let locale = case.get("locale").unwrap();
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let actual = format(
                    &E::Number(crate::value::number(input)),
                    &spec,
                    locale,
                    &mut Budget::new(10_000, 1000),
                )
                .unwrap();
                if actual.text() != crate::value::text(expected) {
                    failures.push(format!(
                        "{spec:?} / {input:?} / {locale:?}: {actual:?} != {expected:?}"
                    ));
                }
            }
        }
        assert_eq!(cases.len(), 16);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
