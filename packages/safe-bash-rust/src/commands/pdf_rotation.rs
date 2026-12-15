use super::{ObjectId, Objects, Value};
use std::collections::BTreeSet;

impl<'a> Objects<'a> {
    // QPDF rotatePage follows Parent until an integer token is found. A real
    // token such as 90.0 is not an integer; an integer such as 45 stops lookup.
    pub(super) fn qpdf_rotation(&mut self, page: ObjectId) -> Result<f64, String> {
        let mut current = Value::Ref(page);
        let mut seen = BTreeSet::new();
        let mut angle = 0;
        loop {
            self.tokens.consume(1).ok_or("PDF rotation traversal limit exceeded")?;
            if current.reference().is_some_and(|id| !seen.insert(id)) { break; }
            // The display tree may contain attributes synthesized from Kids.
            // Follow actual objects, borrowing cached dictionaries so a flat
            // parent's large Kids array is never cloned once per page.
            let owned;
            let node = if let Some(node) = current.reference().and_then(|id| self.repaired.get(&id)) {
                node
            } else {
                owned = self.resolve(&current);
                let Some(node @ Value::Dict(_)) = owned.as_ref() else { break };
                node
            };
            let rotation = node.get(b"Rotate").cloned();
            let parent = node.get(b"Parent").cloned();
            if let Some(value) = rotation.and_then(|v| self.resolve(&v))
                && let Some(word) = value.word()
            {
                let digits = word.strip_prefix(b"+").or_else(|| word.strip_prefix(b"-")).unwrap_or(word);
                if !digits.is_empty() && digits.iter().all(u8::is_ascii_digit) {
                    angle = std::str::from_utf8(word).ok().and_then(|s| s.parse::<i32>().ok()).unwrap_or(0);
                    break;
                }
            }
            let Some(parent) = parent else { break };
            current = parent;
        }
        if let Some(error) = self.resource_error() { return Err(error.into()); }
        Ok(if angle % 90 == 0 { f64::from(angle.rem_euclid(360)) } else { 0. })
    }
}

// A page may appear repeatedly in a qpdf range. Fold the edits in sorted range
// key order without keeping a list of all the expanded page numbers.
#[derive(Clone, Copy)]
pub(in super::super) struct Rotation {
    pub(in super::super) relative: bool,
    pub(in super::super) degrees: i32,
}

impl Rotation {
    pub(super) fn word(self, original: f64) -> super::Value<'static> {
        super::Value::Word(
            (match self.apply(original) {
                90 => b"90".as_slice(),
                180 => b"180",
                270 => b"270",
                _ => b"0".as_slice(),
            })
            .into(),
        )
    }

    pub(in super::super) fn apply(self, original: f64) -> i32 {
        let original = original.rem_euclid(360.);
        let base = if self.relative && matches!(original, 90. | 180. | 270.) {
            original as i32
        } else {
            0
        };
        (base + self.degrees).rem_euclid(360)
    }
}

fn rotation_suffix(s: &str) -> (&str, Option<Rotation>) {
    for (word, short, relative, degrees) in [
        ("north", "n", false, 0),
        ("east", "e", false, 90),
        ("south", "s", false, 180),
        ("west", "w", false, 270),
        ("right", "r", true, 90),
        ("left", "l", true, -90),
        ("down", "d", true, 180),
    ] {
        let protected = matches!(s, "end" | "rend")
            || ["-end", "-rend", "~end", "~rend", "odd", "even"]
                .iter()
                .any(|suffix| s.ends_with(suffix));
        if let Some(base) = s.strip_suffix(word).or_else(|| {
            if protected {
                None
            } else {
                s.strip_suffix(short)
            }
        }) {
            return (base, Some(Rotation { relative, degrees }));
        }
    }
    (s, None)
}

pub(in super::super) fn pdftk_selection(
    token: &str,
    handles: &[String],
    docs: &std::collections::BTreeMap<String, super::super::PdfDoc>,
    primary: &str,
) -> Result<Vec<(String, usize, Option<Rotation>)>, String> {
    fn qualifier(s: &str) -> (&str, Option<bool>) {
        if let Some(base) = s.strip_suffix("even") {
            (base, Some(true))
        } else if let Some(base) = s.strip_suffix("odd") {
            (base, Some(false))
        } else {
            (s, None)
        }
    }
    let token = token.trim();
    let (handle, range) = handles
        .iter()
        .find_map(|key| {
            let tail = token.strip_prefix(key)?.to_ascii_lowercase();
            let (base, rot) = rotation_suffix(qualifier(&tail).0);
            (tail.is_empty()
                || tail.as_bytes()[0].is_ascii_digit()
                || tail.starts_with('~')
                || ["r", "end", "odd", "even"]
                    .iter()
                    .any(|s| tail.starts_with(s))
                || (base.is_empty() && rot.is_some()))
            .then_some((key.as_str(), tail))
        })
        .unwrap_or_else(|| (primary, token.to_ascii_lowercase()));
    let count = docs[handle].pages.len();
    if count == 0 {
        return Ok(Vec::new());
    }
    let (range, outer) = qualifier(&range);
    let (range, rotation) = rotation_suffix(range);
    let (range, inner) = qualifier(range);
    let invalid = || format!("Error: Invalid page range: {token}\n");
    if inner.is_some() && outer.is_some() {
        return Err(invalid());
    }
    let endpoint = |s: &str, bound: &str| {
        if s == "end" {
            return Ok(count);
        }
        if s == "rend" {
            return Ok(1);
        }
        let reverse = s.starts_with('r');
        let digits = s.strip_prefix('r').unwrap_or(s);
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) {
            return Err(invalid());
        }
        let n = digits.parse::<u64>().map_err(|_| invalid())?;
        if n == 0 { return Err(invalid()); }
        if n > count as u64 {
            return Err(format!("Error: Range {bound} page number exceeds size of PDF\n   here: {s}\n   input PDF has: {count} pages.\n   Exiting.\nErrors encountered.  No output created.\nDone.  Input errors, so no output created.\n"));
        }
        let n = n as usize;
        Ok(if reverse { count - n + 1 } else { n })
    };
    let (range, excluded) = if let Some((range, excluded)) = range.split_once('~') {
        let (a, b) = if let Some((a, b)) = excluded.split_once('-') {
            (endpoint(a, "start")?, endpoint(b, "end")?)
        } else {
            let page = endpoint(excluded, "start")?;
            (page, page)
        };
        (range, Some(a.min(b)..=a.max(b)))
    } else { (range, None) };
    let (a, b) = if range.is_empty() {
        (1, count)
    } else if let Some((a, b)) = range.split_once('-') {
        (endpoint(a, "start")?, endpoint(b, "end")?)
    } else {
        let p = endpoint(range, "start")?;
        (p, p)
    };
    Ok((0..=a.abs_diff(b))
        .map(|i| if a > b { a - i } else { a + i })
        .filter(|i| inner.or(outer).is_none_or(|even| (*i % 2 == 0) == even))
        .filter(|i| excluded.as_ref().is_none_or(|range| !range.contains(i)))
        .map(|p| (handle.to_owned(), p, rotation))
        .collect())
}

struct Range {
    first: i64,
    last: i64,
    step: i64,
    excluded: bool,
}

impl Range {
    fn pages(&self) -> impl Iterator<Item = i64> {
        std::iter::successors(Some(self.first), |n| Some(n + self.step)).take_while(|n| {
            if self.step > 0 {
                *n <= self.last
            } else {
                *n >= self.last
            }
        })
    }
}

pub(in super::super) fn rotations(specs: &std::collections::BTreeMap<&str, Rotation>, count: usize) -> Result<Vec<Option<Rotation>>, String> {
    if specs.is_empty() {
        return Ok(vec![]);
    }
    let mut result: Vec<Option<Rotation>> = vec![None; count];
    for (&range, &rotation) in specs {
        visit_range(range, Some(count), |p| {
            let slot = result.get_mut(p).ok_or("invalid page rotation")?;
            *slot = Some(match *slot {
                Some(previous) if rotation.relative => Rotation {
                    relative: previous.relative,
                    degrees: (previous.degrees + rotation.degrees) % 360,
                },
                _ => rotation,
            });
            Ok(())
        })?;
    }
    Ok(result)
}

// An unknown page count checks syntax without enumerating the selected pages.
pub(in super::super) fn visit_range(
    range: &str,
    count: Option<usize>,
    mut visit: impl FnMut(usize) -> Result<(), String>,
) -> Result<(), String> {
    let page = |token: &str, at: usize| {
        let s = token.trim();
        if s == "z" {
            return Ok(count.unwrap_or(0) as i64);
        }
        let digits = s.strip_prefix('r').unwrap_or(s);
        if !digits.bytes().all(|b| b.is_ascii_digit()) { return Err(format!("invalid range syntax: {token}")); }
        let n = digits.parse::<i64>().map_err(|_| format!("invalid range syntax: {token}"))?;
        let number = if s.starts_with('r') { count.unwrap_or(0) as i64 + 1 - n } else { n };
        if count.is_some_and(|count| !(1..=count as i64).contains(&number)) {
            return Err(format!("error at * in numeric range {}*{}: number {number} out of range", &range[..at], &range[at..]));
        }
        Ok(number)
    };
    let mut ranges = Vec::new();
    let (groups, group_even) = if let Some(groups) = range.strip_suffix(":even") {
        (groups, Some(true))
    } else if let Some(groups) = range.strip_suffix(":odd") {
        (groups, Some(false))
    } else {
        (range, None)
    };
    if groups.is_empty() {
        return Ok(());
    }
    if range.ends_with(',') {
        return Err(format!("error at * in numeric range {range}*: trailing comma"));
    }
    let mut offset = 0;
    for raw in groups.split(',') {
        let at = offset;
        offset += raw.len() + 1;
        if raw.is_empty() {
            return Err(format!("error at * in numeric range {}*{}: invalid range syntax", &range[..at], &range[at..]));
        }
        let excluded = raw.starts_with('x');
        let part = raw.strip_prefix('x').unwrap_or(raw).trim();
        let (first, last) = if let Some((a, b)) = part.split_once('-') {
            (page(a, at)?, page(b, at)?)
        } else {
            let p = page(part, at)?;
            (p, p)
        };
        let step = if first <= last { 1 } else { -1 };
        ranges.push(Range {
            first,
            last,
            step,
            excluded,
        });
    }
    if count.is_none() { return Ok(()); }
    let mut even_position = false;
    for (i, r) in ranges.iter().enumerate().filter(|(_, r)| !r.excluded) {
        for p in r.pages() {
            // Consecutive exclusions belong only to this inclusion group.
            if ranges[i + 1..].iter().take_while(|r| r.excluded)
                .any(|r| (r.first.min(r.last)..=r.first.max(r.last)).contains(&p)) {
                continue;
            }
            let keep = group_even.is_none_or(|even| even == even_position);
            even_position = !even_position;
            if !keep {
                continue;
            }
            visit(usize::try_from(p - 1).map_err(|_| "invalid page range")?)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn exclusions_only_filter_the_preceding_inclusion_group() {
        // One-based page identities recorded from QPDF 12.4.3.
        for (spec, expected) in [
            ("1-3,2-5,x3", vec![1, 2, 3, 2, 4, 5]),
            ("1-3,x2,2,x1:even", vec![3]),
            ("1-3,2-5,x3,x4", vec![1, 2, 3, 2, 5]),
            ("1-3,2-5,x3:even", vec![2, 2, 5]),
            ("1-3,2-5,x3,3", vec![1, 2, 3, 2, 4, 5, 3]),
            ("1-3,x2", vec![1, 3]),
            ("r1-r4,xr2:odd", vec![6, 3]),
            ("1,1,2:even", vec![1]),
            ("1-z,x2-5:even", vec![6]),
            ("1,1,2", vec![1, 1, 2]),
        ] {
            let mut pages = Vec::new();
            super::visit_range(spec, Some(6), |page| {
                pages.push(page + 1);
                Ok(())
            }).unwrap();
            assert_eq!(pages, expected, "{spec}");
        }
    }
}
