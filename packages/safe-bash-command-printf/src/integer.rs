use crate::NumericLocale;

pub fn format_integer(
    value: i128,
    conversion: char,
    precision: Option<usize>,
    flags: &str,
    width: usize,
    locale: &NumericLocale,
) -> Result<String, &'static str> {
    if width > 1_000_000 || precision.is_some_and(|p| p > 1000) {
        return Err("format width or precision is too large");
    }
    let signed = matches!(conversion, 'd' | 'i');
    let magnitude = if signed {
        (value as i64).unsigned_abs()
    } else {
        value as u64
    };
    let mut digits = match conversion {
        'd' | 'i' | 'u' => magnitude.to_string(),
        'o' => format!("{magnitude:o}"),
        'x' => format!("{magnitude:x}"),
        'X' => format!("{magnitude:X}"),
        _ => return Err("invalid format character"),
    };
    if precision == Some(0) && magnitude == 0 {
        digits.clear();
    }
    let mut zeroes = precision.unwrap_or(0).saturating_sub(digits.len());
    if conversion == 'o' && flags.contains('#') && zeroes == 0 && !digits.starts_with('0') {
        zeroes = 1;
    }
    if flags.contains('\'') && matches!(conversion, 'd' | 'i' | 'u') {
        digits = locale.group(digits);
    }
    let prefix = if signed {
        if (value as i64) < 0 {
            "-"
        } else if flags.contains('+') {
            "+"
        } else if flags.contains(' ') {
            " "
        } else {
            ""
        }
    } else if flags.contains('#') && magnitude != 0 {
        match conversion {
            'x' => "0x",
            'X' => "0X",
            _ => "",
        }
    } else {
        ""
    };
    let padding = width.saturating_sub(prefix.len() + zeroes + digits.len());
    let left = flags.contains('-');
    let zero_pad = flags.contains('0') && !left && precision.is_none();
    let mut text = String::with_capacity(prefix.len() + zeroes + digits.len() + padding);
    if !left && !zero_pad {
        text.extend(std::iter::repeat_n(' ', padding));
    }
    text.push_str(prefix);
    text.extend(std::iter::repeat_n(
        '0',
        zeroes + if zero_pad { padding } else { 0 },
    ));
    text.push_str(&digits);
    if left {
        text.extend(std::iter::repeat_n(' ', padding));
    }
    Ok(text)
}

enum State {
    Leading,
    Start,
    Zero,
    Prefix(u64),
    Digits,
    Done,
}

pub struct IntegerParser {
    state: State,
    unsigned: bool,
    negative: bool,
    radix: u64,
    magnitude: u64,
    digits: bool,
    overflow: bool,
    incomplete: bool,
}

fn digit(byte: u8) -> Option<u64> {
    match byte {
        b'0'..=b'9' => Some(u64::from(byte - b'0')),
        b'a'..=b'f' => Some(u64::from(byte - b'a' + 10)),
        b'A'..=b'F' => Some(u64::from(byte - b'A' + 10)),
        _ => None,
    }
}

impl IntegerParser {
    pub fn new(unsigned: bool) -> Self {
        Self {
            state: State::Leading,
            unsigned,
            negative: false,
            radix: 10,
            magnitude: 0,
            digits: false,
            overflow: false,
            incomplete: false,
        }
    }

    // Returns true once the result cannot change, avoiding copies of long tails.
    pub fn push(&mut self, bytes: &[u8]) -> bool {
        for &byte in bytes {
            if matches!(self.state, State::Done) {
                return true;
            }
            if matches!(self.state, State::Leading) {
                if b" \t\n\r\x0b\x0c".contains(&byte) {
                    continue;
                }
                self.state = State::Start;
                if byte == b'+' || byte == b'-' {
                    self.negative = byte == b'-';
                    continue;
                }
            }
            match self.state {
                State::Start => {
                    self.state = if byte == b'0' {
                        self.radix = 8;
                        State::Zero
                    } else {
                        State::Digits
                    };
                }
                State::Zero => {
                    if matches!(byte, b'x' | b'X' | b'b' | b'B') {
                        self.state =
                            State::Prefix(if byte == b'x' || byte == b'X' { 16 } else { 2 });
                        continue;
                    }
                    self.state = State::Digits;
                }
                State::Prefix(radix) => {
                    if !digit(byte).is_some_and(|n| n < radix) {
                        self.incomplete = true;
                        self.state = State::Done;
                        return true;
                    }
                    self.radix = radix;
                    self.state = State::Digits;
                }
                _ => {}
            }
            let Some(value) = digit(byte).filter(|n| *n < self.radix) else {
                self.incomplete = true;
                self.state = State::Done;
                return true;
            };
            self.digits = true;
            let limit = if self.unsigned {
                u64::MAX
            } else if self.negative {
                1 << 63
            } else {
                i64::MAX as u64
            };
            match self
                .magnitude
                .checked_mul(self.radix)
                .and_then(|n| n.checked_add(value))
                .filter(|n| *n <= limit)
            {
                Some(n) => self.magnitude = n,
                None => {
                    self.magnitude = limit;
                    self.overflow = true;
                    self.state = State::Done;
                    return true;
                }
            }
        }
        false
    }

    pub fn finish(&self) -> (i128, Option<&'static str>) {
        let value = if self.unsigned {
            i128::from(if self.negative && !self.overflow {
                self.magnitude.wrapping_neg()
            } else {
                self.magnitude
            })
        } else if self.negative {
            -i128::from(self.magnitude)
        } else {
            i128::from(self.magnitude)
        };
        let error = if self.overflow {
            Some("Numerical result out of range")
        } else if !self.digits {
            Some("invalid number")
        } else if self.incomplete || matches!(self.state, State::Prefix(_)) {
            Some("value not completely converted")
        } else {
            None
        };
        (value, error)
    }
}

pub fn parse_integer(operand: &str, unsigned: bool) -> (i128, Option<&'static str>) {
    if let Some(rest) = operand.strip_prefix(['\'', '"']) {
        return (
            rest.chars().next().map_or(0, |c| i128::from(u32::from(c))),
            None,
        );
    }
    let mut parser = IntegerParser::new(unsigned);
    parser.push(operand.as_bytes());
    parser.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_prefixes_share_the_native_and_wasm_parser() {
        for (operand, unsigned, value, error) in [
            ("0b10", false, 2, None),
            ("-0B11", false, -3, None),
            ("+0b11", true, 3, None),
            ("0b", false, 0, Some("value not completely converted")),
            ("-0b112", false, -3, Some("value not completely converted")),
        ] {
            let result = parse_integer(operand, unsigned);
            assert_eq!(result, (value, error), "{operand}");
        }
    }

    #[test]
    fn range_errors_dominate_suffix_errors_and_preserve_saturated_values() {
        for (operand, unsigned, value) in [
            ("18446744073709551616tail", true, i128::from(u64::MAX)),
            ("-18446744073709551616", true, i128::from(u64::MAX)),
            ("9223372036854775808", false, i128::from(i64::MAX)),
            ("-9223372036854775809", false, i128::from(i64::MIN)),
        ] {
            let result = parse_integer(operand, unsigned);
            assert_eq!(result.0, value, "{operand}");
            assert_eq!(result.1, Some("Numerical result out of range"), "{operand}");
        }
        assert_eq!(parse_integer("-1", true).0, i128::from(u64::MAX));
    }

    #[test]
    fn transfer_boundaries_do_not_change_prefix_or_error_semantics() {
        for token in [
            "  -0x1ff",
            "+0B101",
            "0x",
            "0xZ",
            "08",
            "-",
            "",
            "  ",
            "1 ",
            "1é",
            "9223372036854775808x",
        ] {
            let expected = parse_integer(token, false);
            for offset in 0..=token.len() {
                let mut parser = IntegerParser::new(false);
                parser.push(&token.as_bytes()[..offset]);
                parser.push(&token.as_bytes()[offset..]);
                let actual = parser.finish();
                assert_eq!(actual, expected, "{token}, split={offset}");
            }
        }
    }
}
