use crate::numeric::{Float, float_value};

#[derive(Clone, Copy)]
enum State {
    Leading,
    Start,
    Zero,
    Mantissa,
    Decimal(usize),
    ExponentSign,
    ExponentFirst,
    Exponent,
    Special(&'static [u8], usize),
    NanPayload,
    End,
}

pub struct FloatParser {
    state: State,
    decimal: Vec<u8>,
    negative: bool,
    hex: bool,
    point: bool,
    has_digits: bool,
    digits: Vec<u8>,
    shift: i64,
    sticky: bool,
    exponent: i64,
    exponent_negative: bool,
    special: Option<&'static str>,
    invalid: bool,
}

impl FloatParser {
    pub fn new(decimal: &str) -> Self {
        Self {
            state: State::Leading,
            decimal: decimal.as_bytes().to_vec(),
            negative: false,
            hex: false,
            point: false,
            has_digits: false,
            digits: Vec::new(),
            shift: 0,
            sticky: false,
            exponent: 0,
            exponent_negative: false,
            special: None,
            invalid: false,
        }
    }

    fn digit(&mut self, byte: u8) {
        self.has_digits = true;
        if self.point {
            self.shift = self.shift.saturating_sub(1);
        }
        if self.digits.is_empty() && byte == b'0' {
            return;
        }
        // An extended-float rounding midpoint is a multiple of 2^-16446.
        // Its exact decimal expansion has fewer than 16448 significant digits.
        // Keep that prefix and whether the discarded tail is nonzero: this
        // distinguishes exact ties from values above them with bounded storage.
        // Hexadecimal needs only the 64 significand bits plus a rounding bit.
        if self.digits.len() < if self.hex { 32 } else { 16448 } {
            self.digits.push(byte);
        } else {
            self.shift = self.shift.saturating_add(1);
            self.sticky |= byte != b'0';
        }
    }

    pub fn push(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            if self.invalid {
                break;
            }
            let byte = byte.to_ascii_lowercase();
            match self.state {
                State::Leading if matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 11 | 12) => {
                    continue;
                }
                State::Leading if matches!(byte, b'+' | b'-') => {
                    self.negative = byte == b'-';
                    self.state = State::Start;
                    continue;
                }
                State::Leading | State::Start => {
                    if byte == b'i' || byte == b'n' {
                        self.state =
                            State::Special(if byte == b'i' { b"infinity" } else { b"nan" }, 1);
                        continue;
                    }
                    if byte == b'0' {
                        self.digit(byte);
                        self.state = State::Zero;
                        continue;
                    }
                    self.state = State::Mantissa;
                }
                State::Zero => {
                    self.state = State::Mantissa;
                    if byte == b'x' {
                        self.hex = true;
                        self.has_digits = false;
                        continue;
                    }
                }
                State::Decimal(matched) => {
                    if self.decimal.get(matched) != Some(&byte) {
                        self.invalid = true;
                    } else if matched + 1 == self.decimal.len() {
                        self.point = true;
                        self.state = State::Mantissa;
                    } else {
                        self.state = State::Decimal(matched + 1);
                    }
                    continue;
                }
                State::ExponentSign => {
                    self.state = State::ExponentFirst;
                    if matches!(byte, b'+' | b'-') {
                        self.exponent_negative = byte == b'-';
                        continue;
                    }
                }
                State::Special(word, matched) => {
                    if word.get(matched) == Some(&byte) {
                        let matched = matched + 1;
                        if matched == 3 {
                            self.special = Some(if word == b"nan" { "nan" } else { "inf" });
                        }
                        self.state = State::Special(word, matched);
                    } else if word == b"nan" && matched == 3 && byte == b'(' {
                        self.state = State::NanPayload;
                    } else {
                        self.invalid = true;
                    }
                    continue;
                }
                State::NanPayload => {
                    if byte == b')' {
                        self.state = State::End;
                    } else if !byte.is_ascii_alphanumeric() && byte != b'_' {
                        self.invalid = true;
                    }
                    continue;
                }
                State::End => {
                    self.invalid = true;
                    continue;
                }
                State::Mantissa | State::ExponentFirst | State::Exponent => {}
            }
            if matches!(self.state, State::ExponentFirst | State::Exponent) {
                if byte.is_ascii_digit() {
                    self.exponent = self
                        .exponent
                        .saturating_mul(10)
                        .saturating_add(i64::from(byte - b'0'));
                    self.state = State::Exponent;
                } else {
                    self.invalid = true;
                }
            } else if byte.is_ascii_digit() || self.hex && byte.is_ascii_hexdigit() {
                self.digit(byte);
            } else if !self.point && self.decimal.first() == Some(&byte) {
                if self.decimal.len() == 1 {
                    self.point = true;
                } else {
                    self.state = State::Decimal(1);
                }
            } else if self.has_digits && byte == if self.hex { b'p' } else { b'e' } {
                self.state = State::ExponentSign;
            } else {
                self.invalid = true;
            }
        }
    }

    pub fn finish(mut self) -> (Float, Option<&'static str>) {
        self.invalid |= match self.state {
            State::Special(word, matched) => matched != 3 && matched != word.len(),
            State::NanPayload | State::Decimal(_) | State::ExponentSign | State::ExponentFirst => {
                true
            }
            _ => false,
        };
        if let Some(special) = self.special {
            return (
                Float::Special(special, self.negative),
                self.invalid.then_some("invalid number"),
            );
        }
        if !self.has_digits {
            self.invalid = true;
            // A failed hexadecimal prefix still has the initial decimal zero.
            self.negative &= self.hex;
        }
        if self.sticky {
            self.digits.push(b'1');
            self.shift = self.shift.saturating_sub(1);
        } else {
            while self.digits.last() == Some(&b'0') {
                self.digits.pop();
                self.shift = self.shift.saturating_add(1);
            }
        }
        let exponent = if self.exponent_negative {
            -self.exponent
        } else {
            self.exponent
        };
        float_value(
            &self.digits,
            self.hex,
            self.negative,
            exponent.saturating_add(self.shift.saturating_mul(if self.hex { 4 } else { 1 })),
            self.invalid,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::FloatParser;
    use crate::{NumericLocale, format_float_value};

    #[test]
    fn transfer_boundaries_preserve_prefixes_specials_and_locale_separators() {
        for (token, decimal, expected, invalid) in [
            ("  +1.5e-1", ".", "0.15", false),
            ("0X1.8P+1", ".", "3", false),
            ("-0x", ".", "-0", true),
            ("0x.p2", ".", "0", true),
            ("00x1", ".", "0", true),
            ("-.", ".", "0", true),
            ("1e-", ".", "1", true),
            ("-INFINITY", ".", "-inf", false),
            ("infi", ".", "inf", true),
            ("NaN(a_1)", ".", "nan", false),
            ("nan(", ".", "nan", true),
            ("nan(a)z", ".", "nan", true),
            ("1٫5", "٫", "1.5", false),
            ("1٫", "٫", "1", false),
            ("1,5 ", ",", "1.5", true),
        ] {
            for size in [1, 2, 7] {
                let mut parser = FloatParser::new(decimal);
                for chunk in token.as_bytes().chunks(size) {
                    parser.push(chunk);
                }
                let (value, error) = parser.finish();
                assert_eq!(
                    format_float_value(&value, 'g', None, "", 0, &NumericLocale::default()),
                    expected,
                    "{token}"
                );
                assert_eq!(error, invalid.then_some("invalid number"), "{token}");
            }
        }
    }

    #[test]
    fn retained_significand_does_not_grow_with_input() {
        for (prefix, limit) in [("", 16448), ("0x", 32)] {
            let mut parser = FloatParser::new(".");
            parser.push(prefix.as_bytes());
            for _ in 0..100 {
                parser.push(&[b'1'; 1024]);
            }
            assert_eq!(parser.digits.len(), limit);
            assert!(parser.sticky);
        }
    }
}
