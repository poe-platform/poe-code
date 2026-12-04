use super::{RxSearch, ZeroRegex};

impl ZeroRegex {
    /// Compile a Unicode office pattern. The outer None denotes exhausted work;
    /// the inner None denotes an invalid pattern.
    pub fn office(pattern: &str, ignore_case: bool, work: &mut usize) -> Option<Option<Self>> {
        *work = work.checked_sub(pattern.len().checked_mul(32)?)?;
        let mut source = String::from(if ignore_case { "(?i)" } else { "" });
        let mut chars = pattern.chars().peekable();
        let mut quoted = false;
        while let Some(c) = chars.next() {
            if quoted {
                if c == '\\' && chars.peek() == Some(&'E') {
                    chars.next();
                    quoted = false;
                } else {
                    use std::fmt::Write;
                    write!(source, "\\x{{{:x}}}", u32::from(c)).ok()?;
                }
            } else if c == '\\' {
                match chars.next() {
                    Some('Q') => quoted = true,
                    // PCRE2 keeps U+180E in horizontal space after Unicode
                    // reclassified it from a separator to a format character.
                    Some('h') => source.push_str("[\\t\\p{Zs}\\x{180e}]"),
                    Some('H') => source.push_str("[^\\t\\p{Zs}\\x{180e}]"),
                    Some(next) => {
                        source.push(c);
                        source.push(next);
                    }
                    None => source.push(c),
                }
            } else {
                source.push(c);
            }
        }
        // The flat compiler has quadratic group/name scans. Unicode properties
        // and folded bracket classes also expand beyond the source length.
        let classes = source.chars().filter(|c| matches!(c, '[' | '\\')).count();
        *work = work.checked_sub(
            source
                .len()
                .checked_add(1)?
                .checked_mul(source.len().checked_add(1)?)?
                .checked_mul(64)?
                .checked_add(classes.checked_mul(65_536)?)?,
        )?;
        Some(Self::mdq(&source).ok())
    }

    /// Excel uses PCRE2's vertical-space set; RE2 and cell search use only VT.
    pub fn excel(pattern: &str, ignore_case: bool, work: &mut usize) -> Option<Option<Self>> {
        *work = work.checked_sub(pattern.len().checked_mul(32)?)?;
        let mut source = String::new();
        let mut chars = pattern.chars().peekable();
        let mut quoted = false;
        while let Some(c) = chars.next() {
            if c == '\\' && !quoted {
                match chars.next() {
                    Some('v') => source.push_str("[\\x{a}-\\x{d}\\x{85}\\x{2028}\\x{2029}]"),
                    Some('V') => source.push_str("[^\\x{a}-\\x{d}\\x{85}\\x{2028}\\x{2029}]"),
                    Some(next) => {
                        quoted = next == 'Q';
                        source.push(c);
                        source.push(next);
                    }
                    None => source.push(c),
                }
            } else {
                source.push(c);
                if quoted && c == '\\' && chars.peek() == Some(&'E') {
                    source.push(chars.next()?);
                    quoted = false;
                }
            }
        }
        Self::office(&source, ignore_case, work)
    }

    /// UTF-8 byte spans; capture zero is the full match and absent groups are None.
    /// Set retry_empty for PCRE/formula iteration, or clear it for cell search's
    /// Unicode String.replace iteration. Exhausted work returns None.
    pub fn office_matches(
        &self,
        text: &str,
        all: bool,
        retry_empty: bool,
        work: &mut usize,
    ) -> Option<Vec<Vec<Option<(usize, usize)>>>> {
        *work = work.checked_sub(text.len().checked_add(1)?.checked_mul(16)?)?;
        let hay: Vec<_> = text.char_indices().collect();
        let byte = |index| hay.get(index).map_or(text.len(), |&(offset, _)| offset);
        let trailing_start = hay
            .iter()
            .rposition(|&(_, c)| c != '\n')
            .map_or(0, |i| i + 1);
        let mut output = Vec::new();
        let mut cursor = 0;
        let mut retry_nonempty = false;
        while cursor <= hay.len() {
            let mut found = None;
            'find: for start in cursor..=if retry_nonempty { cursor } else { hay.len() } {
                *work = work.checked_sub(1)?;
                for program in &self.branches {
                    let mut exhausted = false;
                    let matched = program.run(
                        &hay,
                        start..=hay.len(),
                        false,
                        RxSearch::Mdq {
                            continuation: cursor,
                            trailing_start,
                        },
                        true,
                        |cost| match work.checked_sub(cost) {
                            Some(left) => {
                                *work = left;
                                Some(())
                            }
                            None => {
                                *work = 0;
                                exhausted = true;
                                None
                            }
                        },
                        |end| !retry_nonempty || end > cursor,
                    );
                    if exhausted {
                        return None;
                    }
                    if let Some(matched) = matched {
                        found = Some(matched);
                        break 'find;
                    }
                }
            }
            let Some(matched) = found else {
                if retry_nonempty {
                    cursor += 1;
                    retry_nonempty = false;
                    continue;
                }
                break;
            };
            *work = work.checked_sub(
                (matched.caps.len() + 1)
                    .checked_mul(std::mem::size_of::<Option<(usize, usize)>>())?
                    .checked_add(std::mem::size_of::<Vec<Option<(usize, usize)>>>())?,
            )?;
            let mut spans = Vec::with_capacity(matched.caps.len() + 1);
            spans.push(Some((byte(matched.start), byte(matched.pos))));
            spans.extend(
                matched
                    .caps
                    .into_iter()
                    .map(|cap| cap.map(|(a, b)| (byte(a), byte(b)))),
            );
            output.push(spans);
            if !all {
                break;
            }
            // PCRE global iteration tries a nonempty alternative at an empty
            // match before advancing by one Unicode scalar. This also terminates
            // empty patterns without dropping neighboring nonempty matches.
            retry_nonempty = matched.start == matched.pos;
            cursor = matched.pos;
            if retry_nonempty && !retry_empty {
                cursor += 1;
                retry_nonempty = false;
            }
        }
        Some(output)
    }

    /// Replace all cell matches with String.replace capture substitutions.
    /// Unlike formula/PCRE iteration, empty matches advance one Unicode scalar.
    /// The same budget bounds matching, capture storage and expanded output.
    pub fn office_replace(
        &self,
        text: &str,
        replacement: &str,
        work: &mut usize,
    ) -> Option<String> {
        let replacements = self.office_replacements(text, replacement, work)?;
        let mut output = String::new();
        let mut previous = 0;
        for (range, value) in replacements {
            *work = work.checked_sub(range.start - previous + value.len() + 1)?;
            output.push_str(&text[previous..range.start]);
            output.push_str(&value);
            previous = range.end;
        }
        *work = work.checked_sub(text.len() - previous + 1)?;
        output.push_str(&text[previous..]);
        Some(output)
    }

    /// Expanded replacements and their original UTF-8 ranges, for rich text.
    pub fn office_replacements(
        &self,
        text: &str,
        replacement: &str,
        work: &mut usize,
    ) -> Option<Vec<(std::ops::Range<usize>, String)>> {
        let matches = self.office_matches(text, true, false, work)?;
        let mut replacements = Vec::new();
        for captures in matches {
            let (a, b) = captures[0]?;
            *work = work.checked_sub(128)?;
            let mut output = String::new();
            let mut chars = replacement.char_indices().peekable();
            while let Some((start, ch)) = chars.next() {
                *work = work.checked_sub(1)?;
                let mut part = &replacement[start..start + ch.len_utf8()];
                if ch == '$' {
                    match chars.peek().copied() {
                        Some((_, '$')) => {
                            chars.next();
                            part = "$";
                        }
                        Some((_, '&')) => {
                            chars.next();
                            part = &text[a..b];
                        }
                        Some((_, '`')) => {
                            chars.next();
                            part = &text[..a];
                        }
                        Some((_, '\'')) => {
                            chars.next();
                            part = &text[b..];
                        }
                        Some((offset, digit)) if digit.is_ascii_digit() => {
                            let mut group = (digit as u8 - b'0') as usize;
                            let mut count = 1;
                            if let Some(next) = replacement
                                .as_bytes()
                                .get(offset + 1)
                                .filter(|c| c.is_ascii_digit())
                            {
                                let pair = group * 10 + (next - b'0') as usize;
                                if pair > 0 && pair < captures.len() {
                                    group = pair;
                                    count = 2;
                                }
                            }
                            if group > 0 && group < captures.len() {
                                for _ in 0..count {
                                    chars.next();
                                }
                                part = captures[group].map_or("", |(a, b)| &text[a..b]);
                            }
                        }
                        Some((offset, '<')) if !self.capture_names.is_empty() => {
                            if let Some(end) = replacement[offset + 1..].find('>') {
                                let name = &replacement[offset + 1..offset + 1 + end];
                                *work = work.checked_sub(
                                    name.len().checked_add(self.capture_names.len())?,
                                )?;
                                part = self
                                    .capture_names
                                    .iter()
                                    .find(|(n, _)| n == name)
                                    .and_then(|(_, i)| captures.get(*i))
                                    .copied()
                                    .flatten()
                                    .map_or("", |(a, b)| &text[a..b]);
                                while chars.next().is_some_and(|(_, c)| c != '>') {}
                            }
                        }
                        _ => {}
                    }
                }
                *work = work.checked_sub(part.len().checked_add(1)?)?;
                output.push_str(part);
            }
            replacements.push((a..b, output));
        }
        Some(replacements)
    }

    pub(in crate::commands) fn office_match(
        &self,
        text: &str,
        whole: bool,
        skip_empty: bool,
        work: &mut usize,
    ) -> Option<bool> {
        *work = work.checked_sub(text.len().checked_add(1)?.checked_mul(16)?)?;
        let hay: Vec<_> = text.char_indices().collect();
        let search = RxSearch::Mdq {
            continuation: 0,
            trailing_start: hay
                .iter()
                .rposition(|&(_, c)| c != '\n')
                .map_or(0, |i| i + 1),
        };
        for start in 0..=if whole { 0 } else { hay.len() } {
            for program in &self.branches {
                let mut exhausted = false;
                let matched = program.run(
                    &hay,
                    start..=hay.len(),
                    false,
                    search,
                    false,
                    |cost| match work.checked_sub(cost) {
                        Some(left) => {
                            *work = left;
                            Some(())
                        }
                        None => {
                            *work = 0;
                            exhausted = true;
                            None
                        }
                    },
                    // Reject an inadmissible endpoint inside the matcher so
                    // shorter alternatives and lazy repetitions can retry.
                    |end| {
                        (!whole || end == hay.len())
                            && (!skip_empty || end > start || hay.is_empty())
                    },
                );
                if exhausted {
                    return None;
                }
                if let Some(matched) = matched {
                    // \K can reset the reported start after consuming input.
                    if skip_empty && matched.pos == matched.start && !hay.is_empty() {
                        continue;
                    }
                    return Some(!whole || matched.start == 0 && matched.pos == hay.len());
                }
            }
        }
        Some(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cell_replacement_uses_capture_substitutions_and_unicode_empty_progress() {
        // String.replace substitutions used by spreadsheet Find and Replace.
        for (pattern, text, replacement, expected) in [
            (
                "([A-Z]+)-([0-9]+)",
                "INV-0042 inv-0068",
                "$2:$1",
                "0042:INV 0068:inv",
            ),
            ("(a)(b)?", "a ab", "$2/$1", "/a b/a"),
            ("(é)", "Éé", "[$&][$1][$$]", "[É][É][$][é][é][$]"),
            ("(a)", "abc", "$12/$01/$0/$99", "a2/a/$0/$99bc"),
            ("b", "abc", "$`-$&-$'", "aa-b-cc"),
            ("(?<word>a)", "ab", "$<word>/$<missing>", "a/b"),
            ("a", "ab", "$<word>", "$<word>b"),
            ("^|$", "é", "_", "_é_"),
            (".*?", "é🙂", "_", "_é_🙂_"),
            ("(?:|.+)", "abc", "_", "_a_b_c_"),
            ("^a|a$", "aba", "!", "!b!"),
            ("x", "é", "$1", "é"),
        ] {
            let mut work = 20_000_000;
            let regex = ZeroRegex::office(pattern, true, &mut work)
                .unwrap()
                .unwrap();
            assert_eq!(
                regex
                    .office_replace(text, replacement, &mut work)
                    .as_deref(),
                Some(expected),
                "{pattern} / {text} / {replacement}"
            );
        }
    }

    #[test]
    fn expanded_replacements_keep_original_byte_ranges_and_capture_values() {
        let mut work = 20_000_000;
        let regex = ZeroRegex::office("(?<word>é|🙂)", false, &mut work)
            .unwrap()
            .unwrap();
        assert_eq!(
            regex
                .office_replacements("Aé🙂Z", "[$<word>]", &mut work)
                .unwrap(),
            vec![(1..3, "[é]".into()), (3..7, "[🙂]".into())]
        );
        let regex = ZeroRegex::office("^|$", false, &mut work).unwrap().unwrap();
        assert_eq!(
            regex.office_replacements("é", "_", &mut work).unwrap(),
            vec![(0..0, "_".into()), (2..2, "_".into())]
        );
    }

    #[test]
    fn cell_replacement_bounds_matching_and_expanded_output() {
        let regex = ZeroRegex::office("(a+)+$", false, &mut 20_000_000)
            .unwrap()
            .unwrap();
        assert!(
            regex
                .office_replace(&("a".repeat(50) + "b"), "$1", &mut 1000)
                .is_none()
        );
        let regex = ZeroRegex::office("a", false, &mut 20_000_000)
            .unwrap()
            .unwrap();
        assert!(
            regex
                .office_replace(&"a".repeat(100), &"b".repeat(1000), &mut 20_000)
                .is_none()
        );
    }

    #[test]
    fn boolean_search_filters_endpoints_without_losing_alternatives() {
        for (pattern, text, whole, skip_empty, expected) in [
            ("^", "abc", false, false, true),
            ("^", "abc", false, true, false),
            ("^", "abc", true, false, false),
            ("^", "", true, true, true),
            ("|abc", "abc", false, true, true),
            ("(|abc)", "abc", true, true, true),
            (".*?", "abc", true, true, true),
            ("fo|foo", "foo", true, true, true),
            ("fo|foo", "xfoo", true, true, false),
            ("fo|foo", "foobar", true, false, false),
            ("(fo|foo)", "foo", true, true, true),
            ("a*?", "a", false, true, true),
            ("a*?", "b", false, true, false),
            (r"abc\K", "abc", false, true, false),
            (r"abc\K", "abc", false, false, true),
        ] {
            let mut work = 20_000_000;
            let regex = ZeroRegex::office(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            assert_eq!(
                regex.office_match(text, whole, skip_empty, &mut work),
                Some(expected),
                "{pattern:?} {text:?} whole={whole} skip_empty={skip_empty}"
            );
        }
    }

    #[test]
    fn formula_capture_spans_preserve_unicode_optional_groups_and_case() {
        let mut work = 20_000_000;
        let regex = ZeroRegex::office("(é)([0-9]+)?", false, &mut work)
            .unwrap()
            .unwrap();
        assert_eq!(
            regex.office_matches("xé12 É é", true, true, &mut work),
            Some(vec![
                vec![Some((1, 5)), Some((1, 3)), Some((3, 5))],
                vec![Some((9, 11)), Some((9, 11)), None],
            ])
        );
        let regex = ZeroRegex::office("(é)", true, &mut work).unwrap().unwrap();
        assert_eq!(
            regex.office_matches("É", false, true, &mut work),
            Some(vec![vec![Some((0, 2)), Some((0, 2))]])
        );
        assert!(ZeroRegex::office("[", false, &mut work).unwrap().is_none());
    }

    #[test]
    fn formula_global_matching_retries_empty_matches_without_losing_characters() {
        for (pattern, text, expected) in [
            ("^|$", "ab", vec![(0, 0), (2, 2)]),
            (".*?", "a", vec![(0, 0), (0, 1), (1, 1)]),
            ("", "é", vec![(0, 0), (2, 2)]),
            ("(a)?", "ab", vec![(0, 1), (1, 1), (2, 2)]),
            ("a|ab", "ab", vec![(0, 1)]),
            ("(?<=a)b", "ab", vec![(1, 2)]),
            ("(.)\\1", "aabb", vec![(0, 2), (2, 4)]),
        ] {
            let mut work = 20_000_000;
            let regex = ZeroRegex::office(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            let matches = regex.office_matches(text, true, true, &mut work).unwrap();
            assert_eq!(
                matches.iter().map(|m| m[0].unwrap()).collect::<Vec<_>>(),
                expected,
                "{pattern}"
            );
        }
    }

    #[test]
    fn formula_capture_search_and_output_storage_obey_limits() {
        let regex = ZeroRegex::office("(a+)+$", false, &mut 20_000_000)
            .unwrap()
            .unwrap();
        assert!(
            regex
                .office_matches(&("a".repeat(50) + "b"), false, true, &mut 1000)
                .is_none()
        );
        let regex = ZeroRegex::office("", false, &mut 20_000_000)
            .unwrap()
            .unwrap();
        assert!(
            regex
                .office_matches(&"x".repeat(1000), true, true, &mut 20_000)
                .is_none()
        );
    }

    #[test]
    fn formula_regex_limits_cover_compilation_searches_and_backreferences() {
        assert!(ZeroRegex::office(&"(".repeat(1000), true, &mut 4096).is_none());
        for (pattern, text) in [
            ("a+$", "a".repeat(60) + "b"),
            ("(a+)\\1b", "a".repeat(60)),
            ("(?=(a+))a+z", "a".repeat(60)),
        ] {
            let regex = ZeroRegex::office(pattern, true, &mut 1_000_000)
                .unwrap()
                .unwrap();
            assert_eq!(
                regex.office_match(&text, false, false, &mut 4096),
                None,
                "{pattern}"
            );
            assert_eq!(
                regex.office_match(&text, false, false, &mut 100_000_000),
                Some(false),
                "{pattern}"
            );
        }
    }
}
