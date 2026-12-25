// Compile portable ASCII BRE into the shared matcher; bare ERE operators are
// literal bytes. Subjects use bytes or UTF-8 scalars according to LC_CTYPE.
use super::{
    ParsedRegex, RxAtom, RxBranches, RxCase, RxGroup, RxProgram, RxSearch, RxToken,
    posix_class_ranges,
};

const ASCII: &str = "unsupported BRE: portable expr requires non-NUL ASCII patterns";
const BRACKET: &str = "Unmatched [, [^, [:, [., or [=";

fn bracket(pattern: &mut &[u8]) -> Result<RxAtom, &'static str> {
    if pattern.is_empty() {
        return Err("Invalid regular expression");
    }
    let negate = pattern.starts_with(b"^");
    if negate {
        *pattern = &pattern[1..];
    }
    let mut chars = Vec::new();
    loop {
        let (&first, rest) = pattern.split_first().ok_or(BRACKET)?;
        *pattern = rest;
        if first == b'[' && matches!(rest.first(), Some(b':' | b'.' | b'=')) {
            if rest[0] != b':' {
                return Err("unsupported BRE: collating symbols and equivalence classes");
            }
            let end = rest[1..]
                .iter()
                .position(|&b| b == b':')
                .ok_or("Invalid character class name")?
                + 1;
            let name = std::str::from_utf8(&rest[1..end]).unwrap();
            chars
                .extend_from_slice(posix_class_ranges(name).ok_or("Invalid character class name")?);
            *pattern = rest[end..]
                .strip_prefix(b":]")
                .ok_or("Invalid character class name")?;
            if pattern.starts_with(b"-") && !pattern.starts_with(b"-]") {
                return Err("unsupported BRE: character class range endpoint");
            }
        } else if let [b'-', end, tail @ ..] = rest
            && *end != b']'
        {
            if *end == b'[' && matches!(tail.first(), Some(b':' | b'.' | b'=')) {
                return Err("unsupported BRE: character class range endpoint");
            }
            chars.push((char::from(first), char::from(*end)));
            *pattern = tail;
        } else {
            chars.push((char::from(first), char::from(first)));
        }
        if let Some(tail) = pattern.strip_prefix(b"]") {
            *pattern = tail;
            return Ok(RxAtom::Class { negate, chars });
        }
    }
}

fn number(pattern: &mut &[u8]) -> Result<Option<usize>, &'static str> {
    let count = pattern.iter().take_while(|b| b.is_ascii_digit()).count();
    if count == 0 {
        return Ok(None);
    }
    if count > 5 {
        return Err("Regular expression too big");
    }
    let value = pattern[..count]
        .iter()
        .fold(0, |n, b| n * 10 + usize::from(*b - b'0'));
    if value > 32767 {
        return Err("Regular expression too big");
    }
    *pattern = &pattern[count..];
    Ok(Some(value))
}

fn repeated(pattern: &[u8]) -> bool {
    matches!(pattern, [b'*', ..] | [b'\\', b'+' | b'?' | b'{', ..])
}

fn parse(pattern: &str) -> Result<ParsedRegex, &'static str> {
    if !pattern.is_ascii() || pattern.contains('\0') {
        return Err(ASCII);
    }
    let mut pattern = pattern.as_bytes();
    let mut parsed = ParsedRegex {
        bounded_error: None,
        cross_line: true,
        requires_vm: false,
        root: Vec::new(),
        groups: Vec::new(),
    };
    let mut branches: RxBranches = vec![Vec::new()];
    let mut stack = Vec::new();
    let mut groups = 0usize;
    let mut closed = 0u16;
    while let Some((&byte, tail)) = pattern.split_first() {
        pattern = tail;
        let mut atom = match byte {
            b'^' if branches.last().unwrap().is_empty() => RxAtom::Begin,
            b'$' if matches!(pattern, [] | [b'\\', b'|' | b')', ..]) => RxAtom::End,
            b'.' => RxAtom::Any {
                newline: true,
                nul: false,
            },
            b'[' => bracket(&mut pattern)?,
            b'\\' => {
                let (&escaped, tail) = pattern.split_first().ok_or("Trailing backslash")?;
                pattern = tail;
                match escaped {
                    b'|' => {
                        branches.push(Vec::new());
                        continue;
                    }
                    b'(' => {
                        stack.push((std::mem::replace(&mut branches, vec![Vec::new()]), groups));
                        groups += 1;
                        continue;
                    }
                    b')' => {
                        let (parent, id) = stack.pop().ok_or(r"Unmatched ) or \)")?;
                        if id < 9 {
                            closed |= 1 << id;
                        }
                        let alternatives = std::mem::replace(&mut branches, parent);
                        parsed.close_group(alternatives, RxGroup::Capture(None))
                    }
                    b'1'..=b'9' => {
                        let id = usize::from(escaped - b'1');
                        if closed & (1 << id) == 0 {
                            return Err("Invalid back reference");
                        }
                        RxAtom::Backref(id)
                    }
                    b'+' | b'?' => {
                        return Err("unsupported BRE: leading escaped repetition operator");
                    }
                    b's' | b'S' => RxAtom::Class {
                        negate: escaped == b'S',
                        chars: posix_class_ranges("space").unwrap().to_vec(),
                    },
                    b'w' | b'W' => RxAtom::Class {
                        negate: escaped == b'W',
                        chars: vec![('0', '9'), ('A', 'Z'), ('_', '_'), ('a', 'z')],
                    },
                    b'b' => RxAtom::WordBoundary(false),
                    b'B' => RxAtom::WordBoundary(true),
                    b'<' => RxAtom::WordStart,
                    b'>' => RxAtom::WordEnd,
                    b'`' => RxAtom::Begin,
                    b'\'' => RxAtom::End,
                    // Other escaped bytes, including letters and zero, are GNU BRE literals.
                    b => RxAtom::Char(char::from(b)),
                }
            }
            b => RxAtom::Char(char::from(b)),
        };
        // A star or escaped brace after a beginning anchor starts a literal atom, just as at
        // the start of a branch or group; it does not repeat the anchor.
        let literal_after_begin = matches!(atom, RxAtom::Begin)
            && (pattern.starts_with(b"*") || pattern.starts_with(br"\{"));
        let (mut min, mut max) = (1, Some(1));
        while repeated(pattern) && !literal_after_begin {
            let bounds = match pattern {
                [b'*', rest @ ..] => {
                    pattern = rest;
                    // GNU BRE treats consecutive stars as one repetition.
                    while let Some(rest) = pattern.strip_prefix(b"*") {
                        pattern = rest;
                    }
                    (0, None)
                }
                [b'\\', b'+', rest @ ..] => {
                    pattern = rest;
                    (1, None)
                }
                [b'\\', b'?', rest @ ..] => {
                    pattern = rest;
                    (0, Some(1))
                }
                _ => {
                    pattern = &pattern[2..];
                    let min = match number(&mut pattern)? {
                        Some(min) => min,
                        None if pattern.starts_with(b",") => 0,
                        None => return Err(r"Invalid content of \{\}"),
                    };
                    let max = if let Some(rest) = pattern.strip_prefix(b",") {
                        pattern = rest;
                        number(&mut pattern)?
                    } else {
                        Some(min)
                    };
                    pattern = pattern.strip_prefix(br"\}").ok_or(r"Unmatched \{")?;
                    if max.is_some_and(|n| n < min) {
                        return Err(r"Invalid content of \{\}");
                    }
                    (min, max)
                }
            };
            if matches!(atom, RxAtom::Begin | RxAtom::End) {
                return Err("unsupported BRE: repeated anchor");
            }
            // Each GNU BRE repetition applies to the preceding repeated unit.
            // Keep the unit grouped: multiplying bounds would also admit gaps
            // such as five characters for a\{2\}\{2,3\}.
            if min != 1 || max != Some(1) {
                atom = parsed.close_group(
                    vec![vec![RxToken {
                        atom,
                        case: RxCase::Sensitive,
                        min,
                        max,
                        lazy: false,
                    }]],
                    RxGroup::Plain,
                );
            }
            (min, max) = bounds;
        }
        branches.last_mut().unwrap().push(RxToken {
            atom,
            case: RxCase::Sensitive,
            min,
            max,
            lazy: false,
        });
    }
    if !stack.is_empty() {
        return Err(r"Unmatched ( or \(");
    }
    parsed.root = branches;
    Ok(parsed)
}

pub(in crate::commands) fn expr_match(
    subject: &str,
    pattern: &str,
    unicode: bool,
    budget: &crate::ExecutionBudget,
) -> Result<String, String> {
    budget.check_cancelled()?;
    let program = RxProgram::new(parse(pattern).map_err(str::to_owned)?);
    if subject.contains('\0') {
        return Err("unsupported BRE: expr requires non-NUL subjects".into());
    }
    let memory = budget.alloc_guard.scope();
    memory
        .reserve(subject.len().saturating_mul(1 + size_of::<(usize, char)>()))
        .map_err(|error| budget.record_exceeded(error))?;
    let subject = crate::vfs::stream_string_to_bytes(subject);
    let mut hay = Vec::with_capacity(subject.len());
    if unicode {
        hay.extend(
            std::str::from_utf8(&subject)
                .map_err(|_| "unsupported BRE: invalid UTF-8 in scalar profile")?
                .char_indices(),
        );
    } else {
        hay.extend(
            subject
                .iter()
                .enumerate()
                .map(|(i, &byte)| (i, char::from(byte))),
        );
    }
    let matched = program.run(
        &hay,
        0..=hay.len(),
        false,
        RxSearch::Expr,
        true,
        program.groups > 0,
        |bytes| {
            budget
                .tick_iteration()
                .and_then(|()| memory.reserve(bytes))
                .map_err(|error| budget.record_exceeded(error))
                .ok()
        },
        |_| true,
    );
    budget.check_exceeded()?;
    if program.groups == 0 {
        Ok(matched.map_or(0, |m| m.pos).to_string())
    } else {
        let byte_at = |i| hay.get(i).map_or(subject.len(), |&(byte, _)| byte);
        Ok(matched
            .and_then(|m| m.caps[0])
            .map_or_else(String::new, |(a, b)| {
                crate::vfs::bytes_to_stream_string(&subject[byte_at(a)..byte_at(b)])
            }))
    }
}
