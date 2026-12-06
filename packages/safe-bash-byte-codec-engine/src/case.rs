use crate::{Status, Step};

pub fn map(character: char, uppercase: bool, unicode: bool) -> char {
    if !unicode && !character.is_ascii() {
        return character;
    }
    if uppercase {
        // Simple mappings retain precomposed Greek capitals where full casing expands.
        match character {
            '\u{1f80}'..='\u{1f87}' | '\u{1f90}'..='\u{1f97}' | '\u{1fa0}'..='\u{1fa7}' => {
                return char::from_u32(character as u32 + 8).unwrap();
            }
            '\u{1fb3}' | '\u{1fc3}' | '\u{1ff3}' => {
                return char::from_u32(character as u32 + 9).unwrap();
            }
            _ => {}
        }
        let mut mapped = character.to_uppercase();
        let first = mapped.next().unwrap();
        if mapped.next().is_none() { first } else { character }
    } else {
        // Per-character mapping avoids contextual sigma; dotted I maps to plain i.
        character.to_lowercase().next().unwrap()
    }
}

/// Consume at most 1024 input bytes plus one UTF-8 unit, preserving invalid bytes.
/// Supply four lookahead bytes; first_only consumes just the first unit.
pub fn convert(input: &[u8], output: &mut [u8], uppercase: bool, unicode: bool, first_only: bool) -> Step {
    let mut step = Step { read: 0, written: 0, status: Status::Input };
    while step.read < input.len() && step.read < 1024 && (!first_only || step.read == 0) {
        let bytes = &input[step.read..];
        let length = match bytes[0] {
            0..=127 => 1,
            0xc2..=0xdf if unicode => 2,
            0xe0..=0xef if unicode => 3,
            0xf0..=0xf4 if unicode => 4,
            _ => 1,
        };
        let character = bytes.get(..length).and_then(|unit| std::str::from_utf8(unit).ok()).and_then(|s| s.chars().next());
        let mut encoded = [0; 4];
        let (read, converted) = if let Some(c) = character {
            (length, map(c, uppercase, unicode).encode_utf8(&mut encoded).as_bytes())
        } else { (1, &bytes[..1]) };
        if converted.len() > output.len() - step.written {
            step.status = Status::Output;
            return step;
        }
        output[step.written..step.written + converted.len()].copy_from_slice(converted);
        step.read += read;
        step.written += converted.len();
    }
    if step.read == input.len() { step.status = Status::End; }
    step
}
