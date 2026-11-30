// Go/yq applies simple Unicode mappings independently to each code point.
pub(super) fn convert(text: &str, uppercase: bool) -> String {
    text.chars()
        .map(|character| {
            if uppercase {
                // Full casing expands Greek iota subscripts; simple casing uses
                // the corresponding precomposed capital instead.
                match character {
                    '\u{1f80}'..='\u{1f87}' | '\u{1f90}'..='\u{1f97}' | '\u{1fa0}'..='\u{1fa7}' => {
                        return char::from_u32(character as u32 + 8).unwrap();
                    }
                    '\u{1fb3}' | '\u{1fc3}' | '\u{1ff3}' => {
                        return char::from_u32(character as u32 + 9).unwrap();
                    }
                    _ => {}
                }
                let mut converted = character.to_uppercase();
                let first = converted.next().unwrap();
                if converted.next().is_none() {
                    first
                } else {
                    character
                }
            } else if character == 'İ' {
                'i'
            } else {
                // Per-character casing avoids contextual final sigma. Dotted I
                // above is the only expanding full lowercase mapping.
                character.to_lowercase().next().unwrap()
            }
        })
        .collect()
}
