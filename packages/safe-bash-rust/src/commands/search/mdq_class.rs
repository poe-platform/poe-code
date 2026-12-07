// Match the property and script aliases accepted by the production mdq regex parser.
use super::{RxParseError, mdq_classes};
use std::borrow::Cow;

#[path = "mdq_property_data.rs"]
mod data;

pub(super) fn lookup(name: &str, insensitive: bool) -> Option<Vec<u32>> {
    let i = data::NAMES
        .binary_search_by_key(&name, |&(key, _, _)| key)
        .ok()?;
    let (_, plain, folded) = data::NAMES[i];
    let id = usize::from(if insensitive { folded } else { plain });
    let bytes = &include_bytes!("mdq_properties.bin")[data::OFFSETS[id]..data::OFFSETS[id + 1]];
    let (mut edge, mut delta, mut shift) = (0, 0, 0);
    let mut edges = Vec::new();
    for &byte in bytes {
        delta |= u32::from(byte & 127) << shift;
        if byte < 128 {
            edge += delta;
            edges.push(edge);
            (delta, shift) = (0, 0);
        } else {
            shift += 7;
        }
    }
    Some(edges)
}

fn property(name: &str, insensitive: bool) -> Option<Vec<u32>> {
    let name = name.replace(' ', "").replace('-', "_");
    if name.eq_ignore_ascii_case("ascii") {
        return Some(vec![0, 128]);
    }
    if name.eq_ignore_ascii_case("any") {
        return Some(vec![0, 0x110000]);
    }
    let (key, value) = name.split_once('=').unwrap_or(("", &name));
    let prefix = match key.to_ascii_lowercase().as_str() {
        "sc" | "script" => "Script=",
        "scx" | "scriptextensions" | "script_extensions" => "Script_Extensions=",
        "gc" | "generalcategory" | "general_category" => "General_Category=",
        "" => "",
        _ => return None,
    };
    let title = value
        .to_ascii_lowercase()
        .split('_')
        .map(|s| {
            let mut chars = s.chars();
            chars
                .next()
                .map(|c| c.to_ascii_uppercase().to_string() + chars.as_str())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join("_");
    for prefix in [Some(prefix), key.is_empty().then_some("Script=")]
        .into_iter()
        .flatten()
    {
        for v in [value, &title] {
            if let Some(edges) = lookup(&format!("{prefix}{v}"), insensitive) {
                return Some(edges);
            }
        }
    }
    None
}

// 'at' points just after the escape. Boundaries alternate between entering
// and leaving the class; uppercase escape letters complement the result.
pub(super) fn escape(
    c: char,
    chars: &[char],
    at: &mut usize,
    insensitive: bool,
    office: Option<bool>,
) -> Result<Option<(Cow<'static, [u32]>, bool)>, RxParseError> {
    let edges = match c.to_ascii_lowercase() {
        // PCRE2 whitespace classes are fixed sets, including U+180E.
        // Keep them as class atoms so ordinary '[' never becomes nesting.
        'h' if office.is_some() => Cow::Borrowed(
            &[
                0x9, 0xa, 0x20, 0x21, 0xa0, 0xa1, 0x1680, 0x1681, 0x180e, 0x180f, 0x2000, 0x200b,
                0x202f, 0x2030, 0x205f, 0x2060, 0x3000, 0x3001,
            ][..],
        ),
        'v' if office == Some(true) => Cow::Borrowed(&[0xa, 0xe, 0x85, 0x86, 0x2028, 0x202a][..]),
        'w' => Cow::Borrowed(mdq_classes::WORD),
        's' => Cow::Borrowed(mdq_classes::SPACE),
        'd' => Cow::Borrowed(mdq_classes::DIGIT),
        'h' => Cow::Borrowed(mdq_classes::HEX),
        'p' => {
            let name = if chars.get(*at) == Some(&'{') {
                *at += 1;
                let start = *at;
                let len = chars[start..]
                    .iter()
                    .position(|&ch| ch == '}')
                    .ok_or("Unicode escape not closed")?;
                *at += len + 1;
                chars[start..start + len].iter().collect()
            } else {
                let ch = chars
                    .get(*at)
                    .ok_or("unexpected end of regular expression")?;
                *at += 1;
                ch.to_string()
            };
            Cow::Owned(property(&name, insensitive).ok_or("Regex error: error parsing pattern 0")?)
        }
        _ => return Ok(None),
    };
    Ok(Some((edges, c.is_ascii_uppercase())))
}

pub(super) fn complement(edges: &mut Vec<u32>) {
    if edges.first() == Some(&0) {
        edges.remove(0);
    } else {
        edges.insert(0, 0);
    }
    if edges.last() == Some(&0x110000) {
        edges.pop();
    } else {
        edges.push(0x110000);
    }
}

fn union(ranges: &mut Vec<(u32, u32)>) -> Vec<u32> {
    ranges.sort_unstable();
    let mut edges = Vec::<u32>::new();
    for (lo, hi) in ranges.drain(..) {
        if let Some(end) = edges.last_mut()
            && *end >= lo
        {
            *end = (*end).max(hi);
        } else {
            edges.extend([lo, hi]);
        }
    }
    edges
}

#[derive(Default)]
struct Bracket {
    negate: bool,
    term: bool,
    ranges: Vec<(u32, u32)>,
    left: Vec<u32>,
    operator: Option<char>,
}

impl Bracket {
    fn combine(&mut self) {
        let right = union(&mut self.ranges);
        let Some(op) = self.operator.take() else {
            self.left = right;
            return;
        };
        let left = std::mem::take(&mut self.left);
        let (mut a, mut b) = (0, 0);
        let mut inside = false;
        while a < left.len() || b < right.len() {
            let x = left
                .get(a)
                .copied()
                .unwrap_or(u32::MAX)
                .min(right.get(b).copied().unwrap_or(u32::MAX));
            a += usize::from(left.get(a) == Some(&x));
            b += usize::from(right.get(b) == Some(&x));
            let (l, r) = (a % 2 == 1, b % 2 == 1);
            let next = match op {
                '&' => l && r,
                '-' => l && !r,
                _ => l != r,
            };
            if next != inside {
                self.left.push(x);
                inside = next;
            }
        }
    }

    fn finish(mut self, insensitive: bool) -> Vec<u32> {
        self.combine();
        finish_edges(self.left, self.negate, insensitive)
    }
}

fn finish_edges(mut edges: Vec<u32>, negate: bool, insensitive: bool) -> Vec<u32> {
    let mut ranges = Vec::new();
    if insensitive {
        let has = |c| edges.partition_point(|&edge| edge <= c as u32) % 2 == 1;
        for range in lookup("Cased", false).unwrap().as_chunks::<2>().0 {
            for n in range[0]..range[1] {
                let Some(c) = char::from_u32(n) else { continue };
                let single = |mut it: std::char::ToUppercase| {
                    let first = it.next().unwrap();
                    it.next().is_none() && has(first)
                };
                let mut lower = c.to_lowercase();
                let first = lower.next().unwrap();
                if !has(c)
                    && (has(super::mdq_fold(c))
                        || c != 'ı' && single(c.to_uppercase())
                        || lower.next().is_none() && has(first))
                {
                    ranges.push((n, n + 1));
                }
            }
        }
        if !ranges.is_empty() {
            ranges.extend(edges.as_chunks::<2>().0.iter().map(|r| (r[0], r[1])));
            edges = union(&mut ranges);
        }
    }
    if negate {
        complement(&mut edges);
    }
    edges
}

pub(super) fn yq_ascii(name: &str, insensitive: bool) -> Result<Vec<u32>, RxParseError> {
    let plain = name.strip_prefix('^').unwrap_or(name);
    let ranges = match plain {
        "ascii" => &[('\0', '\x7f')][..],
        "word" => super::bracket_shorthand(&['\\', 'w']).unwrap(),
        _ => super::posix_class_ranges(plain).ok_or("invalid ASCII character class")?,
    };
    Ok(Bracket {
        ranges: ranges
            .iter()
            .map(|&(lo, hi)| (lo as u32, hi as u32 + 1))
            .collect(),
        negate: plain != name,
        ..Default::default()
    }
    .finish(insensitive))
}

pub(super) fn yq_shorthand(c: char, insensitive: bool) -> Option<Vec<u32>> {
    let ranges = match c.to_ascii_lowercase() {
        's' => &[('\t', '\n'), ('\x0c', '\r'), (' ', ' ')][..],
        'd' | 'w' => super::bracket_shorthand(&['\\', c.to_ascii_lowercase()])?,
        _ => return None,
    };
    Some(
        Bracket {
            ranges: ranges
                .iter()
                .map(|&(lo, hi)| (lo as u32, hi as u32 + 1))
                .collect(),
            negate: c.is_ascii_uppercase(),
            ..Default::default()
        }
        .finish(insensitive),
    )
}

pub(super) fn re2_capture_name(name: &[char]) -> bool {
    if name.iter().all(char::is_ascii) {
        return !name.is_empty() && name.iter().all(|c| c.is_ascii_alphanumeric() || *c == '_');
    }
    // RE2 accepts these general categories at every position, without Python's
    // leading-character restriction or Unicode normalization.
    let categories = ["L", "Nl", "Mn", "Mc", "Nd", "Pc"].map(|name| lookup(name, false).unwrap());
    name.iter().all(|&c| {
        categories
            .iter()
            .any(|edges| edges.partition_point(|&edge| edge <= c as u32) % 2 == 1)
    })
}

// Fold literal ranges before unioning properties: a negated property must not
// be case-folded a second time after its complement has been taken.
pub(super) fn yq_bracket(
    literals: Vec<(char, char)>,
    properties: Vec<(u32, u32)>,
    negate: bool,
    insensitive: bool,
) -> super::RxAtom {
    let edges = Bracket {
        ranges: literals
            .into_iter()
            .map(|(lo, hi)| (lo as u32, hi as u32 + 1))
            .collect(),
        ..Default::default()
    }
    .finish(insensitive);
    let mut ranges: Vec<_> = edges
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[lo, hi]| (lo, hi))
        .collect();
    ranges.extend(properties);
    let mut edges = union(&mut ranges);
    if negate {
        complement(&mut edges);
    }
    super::RxAtom::MdqClass(edges.into(), false)
}

pub(super) fn bracket(
    chars: &[char],
    at: &mut usize,
    insensitive: bool,
    office: Option<bool>,
    skip: impl Fn(&mut usize),
) -> Result<super::RxAtom, RxParseError> {
    let enter = |at: &mut usize| {
        *at += 1;
        skip(at);
        let negate = chars.get(*at) == Some(&'^');
        *at += usize::from(negate);
        Bracket {
            negate,
            ..Default::default()
        }
    };
    let mut stack = vec![enter(at)];
    let mut range_start = None;
    loop {
        skip(at);
        let ch = *chars
            .get(*at)
            .ok_or_else(|| RxParseError::at(*at, "Invalid character class"))?;
        let frame = stack.last_mut().unwrap();
        if ch == ']' && frame.term && range_start.is_none() {
            *at += 1;
            let edges = stack.pop().unwrap().finish(insensitive);
            if let Some(parent) = stack.last_mut() {
                parent
                    .ranges
                    .extend(edges.as_chunks::<2>().0.iter().map(|r| (r[0], r[1])));
                parent.term = true;
                continue;
            }
            return Ok(super::RxAtom::MdqClass(edges.into(), false));
        }
        if office.is_none()
            && matches!(ch, '&' | '-' | '~')
            && chars.get(*at + 1) == Some(&ch)
            && range_start.is_none()
        {
            frame.combine();
            frame.operator = Some(ch);
            frame.term = false;
            *at += 2;
            continue;
        }
        if office.is_none() && ch == '[' && chars.get(*at + 1) != Some(&':') {
            if range_start.is_some() {
                return Err("Regex error: error parsing pattern 0".into());
            }
            stack.push(enter(at));
            continue;
        }
        *at += 1;
        let mut scalar = None;
        if ch == '[' && chars.get(*at) == Some(&':') {
            *at += 1;
            let n = chars[*at..]
                .windows(2)
                .position(|p| p == [':', ']'])
                .ok_or("invalid ASCII character class")?;
            let raw: String = chars[*at..*at + n].iter().collect();
            *at += n + 2;
            let name = raw.strip_prefix('^').unwrap_or(&raw);
            let ranges = match name {
                "ascii" => &[('\0', '\x7f')][..],
                "word" => &[('0', '9'), ('A', 'Z'), ('_', '_'), ('a', 'z')][..],
                _ => super::posix_class_ranges(name).ok_or("invalid ASCII character class")?,
            };
            let mut edges: Vec<_> = ranges
                .iter()
                .flat_map(|&(a, b)| [a as u32, b as u32 + 1])
                .collect();
            if name != raw {
                complement(&mut edges);
            }
            frame
                .ranges
                .extend(edges.as_chunks::<2>().0.iter().map(|r| (r[0], r[1])));
        } else if ch == '\\' {
            let c = *chars
                .get(*at)
                .ok_or("unexpected end of regular expression")?;
            *at += 1;
            if let Some((edges, invert)) = escape(c, chars, at, insensitive, office)? {
                let edges = if invert {
                    let mut e = edges.into_owned();
                    complement(&mut e);
                    Cow::Owned(e)
                } else {
                    edges
                };
                frame
                    .ranges
                    .extend(edges.as_chunks::<2>().0.iter().map(|r| (r[0], r[1])));
            } else {
                scalar = Some(super::mdq_escaped(c, chars, at, office)?);
            }
        } else {
            scalar = Some(ch);
        }
        if let Some(start) = range_start.take() {
            let end = scalar
                .filter(|&c| c >= start)
                .ok_or("Regex error: error parsing pattern 0")?;
            frame.ranges.push((start as u32, end as u32 + 1));
        } else if let Some(c) = scalar {
            skip(at);
            if chars.get(*at) == Some(&'-')
                && chars.get(*at + 1) != Some(&']')
                && (office.is_some() || chars.get(*at + 1) != Some(&'-'))
            {
                *at += 1;
                range_start = Some(c);
                continue;
            }
            frame.ranges.push((c as u32, c as u32 + 1));
        }
        frame.term = true;
    }
}
