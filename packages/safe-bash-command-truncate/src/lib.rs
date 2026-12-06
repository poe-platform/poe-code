#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Mode {
    Absolute,
    Relative,
    Minimum,
    Maximum,
    Down,
    Up,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Size {
    pub value: i64,
    pub mode: Mode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SizeErrorKind {
    Invalid = 1,
    Overflow,
    MultipleModifiers,
    DivisionByZero,
}

#[derive(Debug, PartialEq, Eq)]
pub struct SizeError {
    pub kind: SizeErrorKind,
    pub start: usize,
}

/// GNU truncate's signed size grammar, including modifiers retained across -s.
pub fn parse_size(input: &[u8], mut mode: Mode) -> Result<Size, SizeError> {
    let mut start = 0;
    while matches!(input.get(start), Some(b' ' | b'\t'..=b'\r')) {
        start += 1;
    }
    let modifier = match input.get(start) {
        Some(b'<') => Some(Mode::Maximum),
        Some(b'>') => Some(Mode::Minimum),
        Some(b'/') => Some(Mode::Down),
        Some(b'%') => Some(Mode::Up),
        _ => None,
    };
    if let Some(modifier) = modifier {
        mode = modifier;
        start += 1;
        while matches!(input.get(start), Some(b' ' | b'\t'..=b'\r')) {
            start += 1;
        }
    }
    let error = |kind| SizeError { kind, start };
    let negative = input.get(start) == Some(&b'-');
    let signed = negative || input.get(start) == Some(&b'+');
    if signed {
        if mode != Mode::Absolute {
            return Err(error(SizeErrorKind::MultipleModifiers));
        }
        mode = Mode::Relative;
    }
    let digits = start + usize::from(signed);
    let mut end = digits;
    let mut magnitude = Some(0_u64);
    while let Some(&digit) = input.get(end).filter(|byte| byte.is_ascii_digit()) {
        magnitude =
            magnitude.and_then(|value| value.checked_mul(10)?.checked_add(u64::from(digit - b'0')));
        end += 1;
    }
    if end == digits {
        if signed || end == input.len() {
            return Err(error(SizeErrorKind::Invalid));
        }
        magnitude = Some(1);
    }
    if let Some(&prefix) = input.get(end) {
        let power = match prefix {
            b'k' | b'K' => 1,
            b'm' | b'M' => 2,
            b'g' | b'G' => 3,
            b't' | b'T' => 4,
            b'P' => 5,
            b'E' => 6,
            b'Z' => 7,
            b'Y' => 8,
            b'R' => 9,
            b'Q' => 10,
            _ => return Err(error(SizeErrorKind::Invalid)),
        };
        let base = match &input[end + 1..] {
            b"" | b"iB" => 1024,
            b"B" | b"D" => 1000,
            _ => return Err(error(SizeErrorKind::Invalid)),
        };
        for _ in 0..power {
            magnitude = magnitude.and_then(|value| value.checked_mul(base));
        }
    }
    let magnitude = magnitude
        .filter(|&value| value <= i64::MAX as u64 + u64::from(negative))
        .ok_or_else(|| error(SizeErrorKind::Overflow))?;
    if magnitude == 0 && matches!(mode, Mode::Down | Mode::Up) {
        return Err(error(SizeErrorKind::DivisionByZero));
    }
    Ok(Size {
        value: if negative {
            (magnitude as i64).wrapping_neg()
        } else {
            magnitude as i64
        },
        mode,
    })
}

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;
