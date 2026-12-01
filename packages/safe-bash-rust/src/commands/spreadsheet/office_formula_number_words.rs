// Thai/Chinese digit and grouping rules adapted from Univer's
// text/{bahttext,numberstring}, a7479314fefe0d4adc229433f84a8ef7a295bcc4
// (Apache-2.0; LICENSE.Univer). Round the entire baht amount before splitting
// cents, and use decimal digit strings even when the input is very large.
use super::{Value, lookup::number, rounding, strings};

pub(super) fn calculate(
    name: &str,
    args: &[&Value],
    date1904: bool,
    work: &mut usize,
) -> Option<Value> {
    for value in args {
        if let Value::Error(error) | Value::LiteralError(error) = value {
            return Some(Value::Error(error));
        }
    }
    let numeric = |value: &Value| -> Result<f64, &'static str> {
        match value {
            Value::Error(error) | Value::LiteralError(error) => Err(error),
            Value::Text(text) | Value::UninternedText(text) => {
                number::parse(text, date1904).ok_or("#VALUE!")
            }
            value => value.numeric().ok_or("#VALUE!"),
        }
    };
    let value = match numeric(args[0]) {
        Ok(value) if value.is_finite() => value,
        Ok(_) => return Some(Value::Error("#NUM!")),
        Err(error) => return Some(Value::Error(error)),
    };
    // A finite f64 has at most 309 integer digits. Charge its temporary spelling.
    *work = work.checked_sub(320)?;
    if name == "BAHTTEXT" {
        let rounded = rounding::decimal(value.abs(), 2, "ROUND");
        let integer = rounded.floor();
        let cents = ((rounded - integer) * 100.).round() as u8;
        let digits = strings::number_to_text(integer, 309);
        let capacity = digits.len().checked_mul(40)?.checked_add(160)?;
        *work = work.checked_sub(capacity)?;
        let mut output = String::with_capacity(capacity);
        if rounded == 0. {
            output.push_str("ศูนย์บาทถ้วน");
        } else {
            if value < 0. {
                output.push_str("ลบ");
            }
            if integer != 0. {
                thai(&digits, &mut output);
                output.push_str("บาท");
            }
            if cents == 0 {
                output.push_str("ถ้วน");
            } else {
                thai(&cents.to_string(), &mut output);
                output.push_str("สตางค์");
            }
        }
        return Some(Value::Text(output));
    }
    let style = match numeric(args[1]) {
        Ok(style) if style.is_finite() && (1. ..=3.).contains(&style.trunc()) && value >= 0. => {
            style.trunc() as u8
        }
        Ok(_) => return Some(Value::Error("#NUM!")),
        Err(error) => return Some(Value::Error(error)),
    };
    let digits = strings::number_to_text(rounding::decimal(value, 0, "ROUND"), 309);
    let capacity = digits.len().checked_mul(12)?.checked_add(12)?;
    *work = work.checked_sub(capacity)?;
    let mut output = String::with_capacity(capacity);
    chinese(digits.as_bytes(), style, &mut output);
    Some(Value::Text(output))
}

fn thai(digits: &str, output: &mut String) {
    const DIGITS: [&str; 10] = [
        "ศูนย์",
        "หนึ่ง",
        "สอง",
        "สาม",
        "สี่",
        "ห้า",
        "หก",
        "เจ็ด",
        "แปด",
        "เก้า",
    ];
    const UNITS: [&str; 6] = ["ล้าน", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];
    for (i, digit) in digits.bytes().enumerate() {
        let digit = (digit - b'0') as usize;
        let position = (digits.len() - i - 1) % 6;
        if digit != 0 {
            output.push_str(match (position, digit) {
                (1, 1) => "",
                (1, 2) => "ยี่",
                (0, 1) if i > 0 => "เอ็ด",
                _ => DIGITS[digit],
            });
        }
        if (digit != 0 || position == 0) && i + 1 != digits.len() {
            output.push_str(UNITS[position]);
        }
    }
}

fn chinese(digits: &[u8], style: u8, output: &mut String) {
    let (numbers, units) = if style == 2 {
        (
            ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"],
            ["", "拾", "佰", "仟"],
        )
    } else {
        (
            ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
            ["", "十", "百", "千"],
        )
    };
    let mut zero = false;
    for (i, &digit) in digits.iter().enumerate() {
        let digit = (digit - b'0') as usize;
        if style == 3 || digits.len() == 1 {
            output.push_str(numbers[digit]);
            continue;
        }
        let position = digits.len() - i - 1;
        let unit = position % 4;
        let group = position / 4;
        if digits.len() >= 17 && group > 2 {
            // For 17 or more digits, spell the coefficient of 10^12 digit by digit.
            output.push_str(numbers[digit]);
            if group > 3 {
                continue;
            }
        } else if digit == 0 {
            zero = unit != 0;
        } else {
            if zero {
                output.push_str(numbers[0]);
                zero = false;
            }
            output.push_str(numbers[digit]);
            output.push_str(units[unit]);
        }
        if unit == 0
            && group > 0
            && (digits.len() >= 17 && group == 3
                || digits[i.saturating_sub(3)..=i].iter().any(|&d| d != b'0'))
        {
            output.push_str(["", "万", "亿", "兆"][group]);
        }
    }
}

/// Ordinary Chinese integer spelling for authored autofill sequences.
/// NUMBERSTRING retains its existing zero glyph, leading tens and large units.
pub fn format_chinese_integer(value: u64) -> String {
    let mut output = String::new();
    chinese(value.to_string().as_bytes(), 1, &mut output);
    let output = output.replace('〇', "零").replace('兆', "万亿");
    if output.starts_with("一十") {
        output["一".len()..].to_owned()
    } else {
        output
    }
}
