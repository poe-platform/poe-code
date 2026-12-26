// du matches filename bytes at the start of any path component.
pub(super) struct Pattern(Vec<Token>);

enum Token {
    Star,
    Any,
    Literal(u8),
    Class(bool, Vec<(u8, u8)>),
}

fn class(units: &[u8]) -> Option<(Token, usize)> {
    let mut i = 1;
    let negated = units.get(i).is_some_and(|&c| c == b'!' || c == b'^');
    i += usize::from(negated);
    let mut ranges = Vec::new();
    let atom = |i: usize| -> Option<(u8, usize)> {
        let i = if units.get(i) == Some(&b'\\') && i + 1 < units.len() {
            i + 1
        } else {
            i
        };
        Some((*units.get(i)?, i + 1))
    };
    let named = |i: usize| {
        if !units[i..].starts_with(b"[:") {
            return None;
        }
        let end = i + 2 + units[i + 2..].windows(2).position(|pair| pair == b":]")?;
        let name = std::str::from_utf8(&units[i + 2..end]).ok()?;
        Some((crate::commands::search::posix_class_ranges(name)?, end + 2))
    };
    while i < units.len() {
        if units[i] == b']' && !ranges.is_empty() {
            return Some((Token::Class(negated, ranges), i + 1));
        }
        if let Some((group, next)) = named(i) {
            ranges.extend(group.iter().map(|&(lo, hi)| (lo as u8, hi as u8)));
            i = next;
            continue;
        }
        let (lo, next) = atom(i)?;
        i = next;
        if units.get(i) == Some(&b'-')
            && units.get(i + 1).is_some_and(|&u| u != b']')
            && named(i + 1).is_none()
        {
            let (hi, next) = atom(i + 1)?;
            ranges.push((lo, hi));
            i = next;
        } else {
            ranges.push((lo, lo));
        }
    }
    None
}

impl Pattern {
    pub(super) fn new(units: &[u8]) -> Self {
        let mut tokens = Vec::new();
        let mut i = 0;
        while i < units.len() {
            let unit = units[i];
            let (token, used) = match unit {
                b'*' => (Token::Star, 1),
                b'?' => (Token::Any, 1),
                b'[' => class(&units[i..]).unwrap_or((Token::Literal(unit), 1)),
                b'\\' if i + 1 < units.len() => (Token::Literal(units[i + 1]), 2),
                _ => (Token::Literal(unit), 1),
            };
            tokens.push(token);
            i += used;
        }
        Self(tokens)
    }

    pub(super) fn matches(&self, path: &[u8]) -> bool {
        let mut positions = vec![0];
        positions.extend(
            path.iter()
                .enumerate()
                .filter_map(|(i, &c)| (c == b'/').then_some(i + 1)),
        );
        for token in &self.0 {
            if matches!(token, Token::Star) {
                let start = positions[0];
                positions.clear();
                positions.extend(start..=path.len());
            } else {
                positions.retain_mut(|i| {
                    let Some(&c) = path.get(*i) else { return false };
                    *i += 1;
                    match token {
                        Token::Literal(unit) => *unit == c,
                        Token::Any => true,
                        Token::Class(negated, ranges) => {
                            *negated != ranges.iter().any(|&(lo, hi)| lo <= c && c <= hi)
                        }
                        Token::Star => unreachable!(),
                    }
                });
                if positions.is_empty() {
                    return false;
                }
            }
        }
        positions.last() == Some(&path.len())
    }
}
