use super::{Budget, E, Result};
#[derive(Clone, Debug)]
enum Atom {
    Literal(u16),
    Any,
    Class(Vec<Class>, bool),
    Start,
    End,
    Boundary(bool),
    Group(Vec<Vec<Piece>>, Option<usize>),
    Look(Vec<Vec<Piece>>, bool),
    Backref(usize),
}
#[derive(Clone, Debug)]
enum Class {
    Range(u16, u16),
    Digit(bool),
    Word(bool),
    Space(bool),
}
#[derive(Clone, Debug)]
struct Piece {
    atom: Atom,
    min: usize,
    max: usize,
    greedy: bool,
}
#[derive(Clone)]
struct State {
    position: usize,
    captures: Vec<Option<(usize, usize)>>,
}
#[derive(Clone, Debug)]
pub struct Pattern {
    pub source: String,
    pub flags: String,
    pub(crate) last_index: std::cell::Cell<f64>,
    branches: std::rc::Rc<Vec<Vec<Piece>>>,
    groups: usize,
    insensitive: bool,
    multiline: bool,
    dotall: bool,
    pub global: bool,
    sticky: bool,
}
#[derive(Debug)]
pub(crate) struct Match {
    pub start: usize,
    pub end: usize,
    pub captures: Vec<Option<(usize, usize)>>,
}
struct Parser<'a> {
    source: Vec<u16>,
    position: usize,
    groups: usize,
    budget: &'a mut Budget,
    depth: usize,
}
impl Parser<'_> {
    fn peek(&self) -> Option<u16> {
        self.source.get(self.position).copied()
    }
    fn next(&mut self) -> Option<u16> {
        let c = self.peek()?;
        self.position += 1;
        Some(c)
    }
    fn branches(&mut self) -> Result<Vec<Vec<Piece>>> {
        self.depth += 1;
        if self.depth > 64 {
            return Err("Regular expression nesting limit exceeded".into());
        }
        let mut branches = vec![Vec::new()];
        while let Some(c) = self.peek() {
            self.budget.charge(1)?;
            if c == 41 {
                break;
            }
            if c == 124 {
                self.next();
                branches.push(Vec::new());
                continue;
            }
            let atom = self.atom()?;
            let (mut min, mut max) = (1, 1);
            match self.peek() {
                Some(42) => {
                    self.next();
                    min = 0;
                    max = usize::MAX
                }
                Some(43) => {
                    self.next();
                    max = usize::MAX
                }
                Some(63) => {
                    self.next();
                    min = 0
                }
                Some(123) => {
                    self.next();
                    min = self.count()?;
                    max = min;
                    if self.peek() == Some(44) {
                        self.next();
                        max = if self.peek() == Some(125) {
                            usize::MAX
                        } else {
                            self.count()?
                        }
                    }
                    if self.next() != Some(125) || max < min {
                        return Err("Invalid regular expression repetition".into());
                    }
                    self.budget.items(min)?;
                    if max != usize::MAX {
                        self.budget.items(max)?
                    }
                }
                _ => {}
            }
            let greedy = if self.peek() == Some(63) {
                self.next();
                false
            } else {
                true
            };
            branches.last_mut().unwrap().push(Piece {
                atom,
                min,
                max,
                greedy,
            });
            self.budget.items(branches.last().unwrap().len())?;
        }
        self.depth -= 1;
        Ok(branches)
    }
    fn count(&mut self) -> Result<usize> {
        let start = self.position;
        let mut n = 0usize;
        while let Some(c @ 48..=57) = self.peek() {
            self.next();
            n = n
                .checked_mul(10)
                .and_then(|n| n.checked_add((c - 48) as usize))
                .ok_or("Regular expression repetition limit exceeded")?
        }
        if self.position == start {
            return Err("Expected regular expression repetition count".into());
        }
        Ok(n)
    }
    fn atom(&mut self) -> Result<Atom> {
        let c = self.next().ok_or("Incomplete regular expression")?;
        Ok(match c {
            46 => Atom::Any,
            94 => Atom::Start,
            36 => Atom::End,
            42 | 43 | 63 | 125 => return Err("Nothing to repeat in regular expression".into()),
            40 => {
                let mut capture = None;
                let mut look = None;
                if self.peek() == Some(63) {
                    self.next();
                    match self.next() {
                        Some(58) => {}
                        Some(61) => look = Some(true),
                        Some(33) => look = Some(false),
                        _ => return Err("Unsupported regular expression group syntax".into()),
                    }
                } else {
                    self.groups += 1;
                    self.budget.items(self.groups)?;
                    capture = Some(self.groups)
                }
                let branches = self.branches()?;
                if self.next() != Some(41) {
                    return Err("Unterminated regular expression group".into());
                }
                if let Some(positive) = look {
                    Atom::Look(branches, positive)
                } else {
                    Atom::Group(branches, capture)
                }
            }
            91 => {
                let negate = self.peek() == Some(94);
                if negate {
                    self.next();
                }
                let mut items = Vec::new();
                while let Some(c) = self.peek() {
                    if c == 93 {
                        break;
                    }
                    let start = self.class_item()?;
                    if self.peek() == Some(45) && self.source.get(self.position + 1) != Some(&93) {
                        self.next();
                        let end = self.class_item()?;
                        if let (Class::Range(a, _), Class::Range(b, _)) = (start, end) {
                            if a > b {
                                return Err("Invalid regular expression character range".into());
                            }
                            items.push(Class::Range(a, b))
                        } else {
                            return Err("Invalid regular expression character range".into());
                        }
                    } else {
                        items.push(start)
                    }
                }
                if self.next() != Some(93) {
                    return Err("Unterminated regular expression character class".into());
                }
                Atom::Class(items, negate)
            }
            92 => {
                let c = self.next().ok_or("Trailing regular expression escape")?;
                match c {
                    98 => Atom::Boundary(true),
                    66 => Atom::Boundary(false),
                    49..=57 => {
                        let mut n = (c - 48) as usize;
                        while let Some(c @ 48..=57) = self.peek() {
                            self.next();
                            n = n
                                .checked_mul(10)
                                .and_then(|n| n.checked_add((c - 48) as usize))
                                .ok_or("Invalid backreference")?
                        }
                        Atom::Backref(n)
                    }
                    _ => match self.escape(c)? {
                        Class::Range(c, _) => Atom::Literal(c),
                        c => Atom::Class(vec![c], false),
                    },
                }
            }
            _ => Atom::Literal(c),
        })
    }
    fn class_item(&mut self) -> Result<Class> {
        let c = self.next().ok_or("Unterminated character class")?;
        if c == 92 {
            let c = self.next().ok_or("Trailing escape")?;
            self.escape(c)
        } else {
            Ok(Class::Range(c, c))
        }
    }
    fn escape(&mut self, c: u16) -> Result<Class> {
        Ok(match c {
            100 => Class::Digit(true),
            68 => Class::Digit(false),
            119 => Class::Word(true),
            87 => Class::Word(false),
            115 => Class::Space(true),
            83 => Class::Space(false),
            120 | 117 => {
                let mut v = 0u16;
                for _ in 0..if c == 120 { 2 } else { 4 } {
                    let c = self
                        .next()
                        .and_then(|c| char::from_u32(c as u32))
                        .and_then(|c| c.to_digit(16))
                        .ok_or("Invalid regular expression hex escape")?;
                    v = v * 16 + c as u16
                }
                Class::Range(v, v)
            }
            110 => Class::Range(10, 10),
            114 => Class::Range(13, 13),
            116 => Class::Range(9, 9),
            102 => Class::Range(12, 12),
            118 => Class::Range(11, 11),
            98 => Class::Range(8, 8),
            48 => Class::Range(0, 0),
            99 => {
                let c = self.next().ok_or("Invalid control escape")?;
                let c = c % 32;
                Class::Range(c, c)
            }
            112 | 80 | 107 => {
                return Err(
                    "Unicode properties and named backreferences are not implemented".into(),
                );
            }
            _ => Class::Range(c, c),
        })
    }
}
fn word(c: u16) -> bool {
    matches!(c,48..=57|65..=90|97..=122|95)
}
fn line(c: u16) -> bool {
    matches!(c, 10 | 13 | 0x2028 | 0x2029)
}
fn fold(c: u16) -> u16 {
    char::from_u32(c as u32)
        .and_then(|c| c.to_lowercase().next())
        .filter(|c| (*c as u32) <= 65535)
        .map_or(c, |c| c as u16)
}
impl Pattern {
    pub(crate) fn test(&self, text: &[u16], budget: &mut Budget) -> Result<bool> {
        let stateful = self.global || self.sticky;
        let start = if stateful {
            self.last_index.get().max(0.).floor() as usize
        } else {
            0
        };
        let found = if start > text.len() {
            None
        } else {
            self.find(text, start, budget)?
        };
        if stateful {
            self.last_index
                .set(found.as_ref().map_or(0., |value| value.end as f64));
        }
        Ok(found.is_some())
    }

    pub fn compile(source: &str, flags: &str, budget: &mut Budget) -> Result<Self> {
        budget.charge(source.len())?;
        let mut seen = String::new();
        for c in flags.chars() {
            if !"dgimsuy".contains(c) || seen.contains(c) {
                return Err("Invalid regular expression flags".into());
            }
            seen.push(c)
        }
        if flags.contains('u') {
            return Err("Unicode-mode regular expressions are not implemented".into());
        }
        let mut parser = Parser {
            source: source.encode_utf16().collect(),
            position: 0,
            groups: 0,
            budget,
            depth: 0,
        };
        let branches = parser.branches()?;
        if parser.position != parser.source.len() {
            return Err("Unexpected regular expression token".into());
        }
        let groups = parser.groups;
        let mut canonical = String::new();
        let mut chars = source.chars();
        let mut class = false;
        while let Some(c) = chars.next() {
            let escaped = c == '\\';
            let c = if escaped { chars.next().unwrap() } else { c };
            let mut utf8 = [0; 4];
            let part = match c {
                '\n' => "\\n",
                '\r' => "\\r",
                '\u{2028}' => "\\u2028",
                '\u{2029}' => "\\u2029",
                '/' if !class => "\\/",
                _ => c.encode_utf8(&mut utf8),
            };
            let prefix = escaped && part.len() == c.len_utf8();
            budget.items(canonical.len() + part.len() + usize::from(prefix))?;
            budget.charge(part.len() + usize::from(prefix))?;
            if prefix {
                canonical.push('\\');
            }
            canonical.push_str(part);
            if !escaped {
                if c == '[' {
                    class = true;
                }
                if c == ']' {
                    class = false;
                }
            }
        }
        if canonical.is_empty() {
            budget.items(4)?;
            budget.charge(4)?;
            canonical.push_str("(?:)");
        }
        Ok(Self {
            source: canonical,
            flags: "dgimsuy".chars().filter(|c| flags.contains(*c)).collect(),
            last_index: std::cell::Cell::new(0.),
            branches: std::rc::Rc::new(branches),
            groups,
            insensitive: flags.contains('i'),
            multiline: flags.contains('m'),
            dotall: flags.contains('s'),
            global: flags.contains('g'),
            sticky: flags.contains('y'),
        })
    }
    pub(crate) fn find(
        &self,
        text: &[u16],
        start: usize,
        budget: &mut Budget,
    ) -> Result<Option<Match>> {
        for start in start..=text.len() {
            budget.charge(1)?;
            let state = State {
                position: start,
                captures: vec![None; self.groups + 1],
            };
            let states = self.branch(&self.branches, &state, text, budget, 0)?;
            if let Some(mut state) = states.into_iter().next() {
                state.captures[0] = Some((start, state.position));
                return Ok(Some(Match {
                    start,
                    end: state.position,
                    captures: state.captures,
                }));
            }
            if self.sticky {
                break;
            }
        }
        Ok(None)
    }
    fn branch(
        &self,
        branches: &[Vec<Piece>],
        state: &State,
        text: &[u16],
        budget: &mut Budget,
        depth: usize,
    ) -> Result<Vec<State>> {
        let mut results = Vec::new();
        for branch in branches {
            let states = self.sequence(branch, 0, state, text, budget, depth + 1)?;
            budget.items(results.len().saturating_add(states.len()))?;
            results.extend(states)
        }
        Ok(results)
    }
    fn sequence(
        &self,
        pieces: &[Piece],
        index: usize,
        state: &State,
        text: &[u16],
        budget: &mut Budget,
        depth: usize,
    ) -> Result<Vec<State>> {
        budget.charge(1 + self.groups)?;
        if depth > 128 {
            return Err("Regular expression nesting limit exceeded".into());
        }
        let Some(piece) = pieces.get(index) else {
            return Ok(vec![state.clone()]);
        };
        let mut layers = vec![vec![state.clone()]];
        let limit = piece
            .max
            .min(text.len().saturating_add(piece.min).saturating_add(1));
        for count in 1..=limit {
            let mut next = Vec::new();
            for previous in layers.last().unwrap() {
                for state in self.atom(&piece.atom, previous, text, budget, depth + 1)? {
                    if state.position != previous.position || count <= piece.min {
                        budget.charge(1 + self.groups)?;
                        budget.items(next.len() + 1)?;
                        next.push(state)
                    }
                }
            }
            if next.is_empty() {
                break;
            }
            budget.items(layers.len() + 1)?;
            layers.push(next)
        }
        let mut order = (piece.min..layers.len()).collect::<Vec<_>>();
        if piece.greedy {
            order.reverse()
        }
        let mut results = Vec::new();
        for count in order {
            for state in &layers[count] {
                let states = self.sequence(pieces, index + 1, state, text, budget, depth + 1)?;
                budget.items(results.len().saturating_add(states.len()))?;
                results.extend(states)
            }
        }
        Ok(results)
    }
    fn atom(
        &self,
        atom: &Atom,
        state: &State,
        text: &[u16],
        budget: &mut Budget,
        depth: usize,
    ) -> Result<Vec<State>> {
        budget.charge(1 + self.groups)?;
        if depth > 128 {
            return Err("Regular expression nesting limit exceeded".into());
        }
        let pos = state.position;
        let next = text.get(pos).copied();
        let same = |a: u16, b: u16| a == b || self.insensitive && fold(a) == fold(b);
        let mut out = state.clone();
        let matches = match atom {
            Atom::Literal(c) => {
                out.position += 1;
                next.is_some_and(|v| same(*c, v))
            }
            Atom::Any => {
                out.position += 1;
                next.is_some_and(|v| self.dotall || !line(v))
            }
            Atom::Class(items, negate) => {
                out.position += 1;
                next.is_some_and(|c| {
                    items.iter().any(|item| match item {
                        Class::Range(a, b) => {
                            (*a..=*b).contains(&c)
                                || self.insensitive && (fold(*a)..=fold(*b)).contains(&fold(c))
                        }
                        Class::Digit(yes) => (48..=57).contains(&c) == *yes,
                        Class::Word(yes) => word(c) == *yes,
                        Class::Space(yes) => {
                            char::from_u32(c as u32)
                                .is_some_and(|c| c.is_whitespace() || c == '\u{feff}')
                                == *yes
                        }
                    }) != *negate
                })
            }
            Atom::Start => pos == 0 || self.multiline && pos > 0 && line(text[pos - 1]),
            Atom::End => pos == text.len() || next.is_some_and(|c| line(c) && self.multiline),
            Atom::Boundary(yes) => {
                let left = pos > 0 && word(text[pos - 1]);
                let right = next.is_some_and(word);
                (left != right) == *yes
            }
            Atom::Backref(n) => {
                if let Some(Some((start, end))) = state.captures.get(*n) {
                    let len = end - start;
                    out.position += len;
                    text.get(pos..pos.saturating_add(len)).is_some_and(|slice| {
                        slice
                            .iter()
                            .zip(&text[*start..*end])
                            .all(|(a, b)| same(*a, *b))
                    })
                } else {
                    true
                }
            }
            Atom::Group(branches, capture) => {
                let mut states = self.branch(branches, state, text, budget, depth + 1)?;
                if let Some(capture) = capture {
                    for s in &mut states {
                        s.captures[*capture] = Some((pos, s.position))
                    }
                }
                return Ok(states);
            }
            Atom::Look(branches, positive) => {
                let states = self.branch(branches, state, text, budget, depth + 1)?;
                if *positive {
                    if let Some(mut state) = states.into_iter().next() {
                        state.position = pos;
                        return Ok(vec![state]);
                    }
                    false
                } else {
                    states.is_empty()
                }
            }
        };
        Ok(if matches { vec![out] } else { vec![] })
    }
}
pub(super) fn from_value(value: &E, budget: &mut Budget) -> Result<std::rc::Rc<Pattern>> {
    match value {
        E::Regex(p) => Ok(p.clone()),
        E::String(p) => Ok(std::rc::Rc::new(Pattern::compile(
            &String::from_utf16_lossy(p),
            "",
            budget,
        )?)),
        _ => Err("Expected string or regular expression".into()),
    }
}
pub(super) fn replacement(
    replacement: &[u16],
    text: &[u16],
    m: &Match,
    budget: &mut Budget,
) -> Result<Vec<u16>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < replacement.len() {
        budget.charge(1)?;
        if replacement[i] == 36
            && let Some(next) = replacement.get(i + 1)
        {
            let part = match next {
                36 => Some(vec![36]),
                38 => Some(text[m.start..m.end].to_vec()),
                96 => Some(text[..m.start].to_vec()),
                39 => Some(text[m.end..].to_vec()),
                48..=57 => {
                    let mut n = (next - 48) as usize;
                    let mut used = 1;
                    if let Some(c @ 48..=57) = replacement.get(i + 2) {
                        let candidate = n * 10 + (c - 48) as usize;
                        if candidate < m.captures.len() {
                            n = candidate;
                            used = 2
                        }
                    }
                    if n > 0 && n < m.captures.len() {
                        i += used - 1;
                        Some(
                            m.captures[n]
                                .map_or(Vec::new(), |(start, end)| text[start..end].to_vec()),
                        )
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(part) = part {
                budget.charge(part.len())?;
                out.extend(part);
                i += 2;
                continue;
            }
        }
        out.push(replacement[i]);
        i += 1
    }
    Ok(out)
}
