use super::{RxDialect, RxSearch, ZeroRegex, parse_rx_branches};

impl ZeroRegex {
    /// Compile a Unicode office pattern. The outer None denotes exhausted work;
    /// the inner None denotes an invalid pattern.
    pub fn office(pattern: &str, ignore_case: bool, work: &mut usize) -> Option<Option<Self>> {
        Self::compile_office(pattern, ignore_case, false, work)
    }

    /// Excel uses PCRE2's space sets and capture retention across repetitions.
    pub fn excel(pattern: &str, ignore_case: bool, work: &mut usize) -> Option<Option<Self>> {
        let mut regex = Self::compile_office(pattern, ignore_case, true, work)?;
        if let Some(regex) = &mut regex {
            for program in &mut regex.branches {
                program.excel = true;
            }
        }
        Some(regex)
    }

    /// RE2 syntax and capture priorities for Sheets formulas. Work exhaustion
    /// and invalid patterns use the same result contract as Excel compilation.
    pub fn re2(pattern: &str, work: &mut usize) -> Option<Option<Self>> {
        let classes = pattern
            .chars()
            .filter(|c| matches!(c, '[' | '\\' | '<'))
            .count();
        *work = work.checked_sub(
            pattern
                .len()
                .checked_add(1)?
                .checked_mul(pattern.len().checked_add(1)?)?
                .checked_mul(64)?
                .checked_add(classes.checked_mul(65_536)?)?,
        )?;
        Some(
            parse_rx_branches(pattern, false, RxDialect::Re2)
                .ok()
                .map(Self::from_re2_branches),
        )
    }

    fn compile_office(
        pattern: &str,
        ignore_case: bool,
        vertical_space: bool,
        work: &mut usize,
    ) -> Option<Option<Self>> {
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
        Some(
            parse_rx_branches(&source, false, RxDialect::Office { vertical_space })
                .ok()
                .map(|branches| {
                    let mut regex = Self::from_branches([branches], false, false, false);
                    regex.search = RxSearch::Mdq {
                        continuation: 0,
                        trailing_start: 0,
                    };
                    regex
                }),
        )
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
        // PCRE's \Z skips only the final LF, not every trailing blank line.
        let trailing_start = hay.len() - usize::from(text.ends_with('\n'));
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
                        if self.search == RxSearch::Re2 {
                            self.search
                        } else {
                            RxSearch::Mdq {
                                continuation: cursor,
                                trailing_start,
                            }
                        },
                        true,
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
            // RE2 suppresses an empty match immediately following a prior match
            // and advances by a Unicode scalar without retrying alternatives.
            if self.search == RxSearch::Re2
                && matched.start == matched.pos
                && output
                    .last()
                    .is_some_and(|spans: &Vec<Option<(usize, usize)>>| {
                        spans[0].is_some_and(|(_, end)| end == byte(matched.pos))
                    })
            {
                cursor = matched.pos + 1;
                continue;
            }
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
        let search = if self.search == RxSearch::Re2 {
            self.search
        } else {
            RxSearch::Mdq {
                continuation: 0,
                trailing_start: hay.len() - usize::from(text.ends_with('\n')),
            }
        };
        for start in 0..=if whole { 0 } else { hay.len() } {
            for program in &self.branches {
                let mut exhausted = false;
                let matched = program.run(
                    &hay,
                    start..=hay.len(),
                    false,
                    search,
                    true,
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
    fn office_word_boundaries_match_and_replace_at_character_boundaries() {
        let mut work = 1_000_000;
        for regex in [
            ZeroRegex::office(r"\bcat\b", false, &mut work).unwrap().unwrap(),
            ZeroRegex::excel(r"\bcat\b", false, &mut work).unwrap().unwrap(),
            ZeroRegex::re2(r"\bcat\b", &mut work).unwrap().unwrap(),
        ] {
            assert_eq!(regex.office_match("cat", false, false, &mut work), Some(true));
            assert_eq!(regex.office_match("scatter", false, false, &mut work), Some(false));
            assert_eq!(regex.office_replacements("a cat scatter", "dog", &mut work),
                Some(vec![(2..5, "dog".into())]));
        }
    }

    #[test]
    fn excel_newline_sequences_are_atomic_bounded_and_dialect_specific() {
        for (pattern, subject, expected) in [
            (r"\A\R\z", "\r\n", true),
            (r"\A\R\n\z", "\r\n", false),
            (r"\A\R{2}\z", "\r\n", false),
            (r"\A\R{2}\z", "\n\r", true),
            (r"\A\R{2}\z", "\r\n\r\n", true),
            (r"\A\R+?\n\z", "\r\n", false),
            (r"\A\R+?\n\z", "\r\n\n", true),
            (r"\A\R++\n\z", "\r\n\n", false),
            (r"\A(\R)\1\z", "\r\n\r\n", true),
            (r"\A\R\z", "\u{2029}", true),
            (r"\A\R\z", "\u{2027}", false),
            (r"\Q\R\E", r"\R", true),
            (r"\\R", r"\R", true),
        ] {
            let mut work = 10_000_000;
            let regex = ZeroRegex::excel(pattern, false, &mut work).unwrap().unwrap();
            assert_eq!(regex.office_match(subject, false, false, &mut work), Some(expected), "{pattern}");
        }
        for pattern in [r"\R", r"[\R]"] {
            assert!(ZeroRegex::re2(pattern, &mut 10_000_000).unwrap().is_none());
            assert!(ZeroRegex::office(pattern, false, &mut 10_000_000).unwrap().is_none());
            assert!(ZeroRegex::mdq(pattern).is_err());
        }
        assert!(ZeroRegex::excel(r"[\R]", false, &mut 10_000_000).unwrap().is_none());
        let regex = ZeroRegex::excel(r"\R+$", false, &mut 10_000_000).unwrap().unwrap();
        assert!(regex.office_match(&("\r\n".repeat(100) + "x"), false, false, &mut 4096).is_none());
    }

    #[test]
    fn excel_requires_an_atom_at_each_repetition_operator() {
        for pattern in [
            "a(?i){3}", "a(?i)*", "a(?i)+", "a(?i)?", "{2}", "{,2}", "{2,}", "{2,1}", "*", "+", "?",
        ] {
            let mut work = 10_000_000;
            assert!(
                ZeroRegex::excel(pattern, false, &mut work)
                    .unwrap()
                    .is_none(),
                "{pattern}"
            );
        }
        for (pattern, subject) in [
            (r"\Q+\E", "+"),
            ("{ 2}", "{ 2}"),
            ("{2,3,4}", "{2,3,4}"),
            (r"\Q{2}\E", "{2}"),
            ("a{02}", "aa"),
            ("a++", "aaa"),
        ] {
            let mut work = 10_000_000;
            let regex = ZeroRegex::excel(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            assert!(
                regex.office_match(subject, true, false, &mut work).unwrap(),
                "{pattern}"
            );
        }
    }

    #[test]
    fn mdq_crlf_flag_does_not_change_office_or_excel_validation() {
        for pattern in ["(?R)a", "(?mR)a", "(?R:a)", "(?-R)a"] {
            assert!(ZeroRegex::mdq(pattern).is_ok(), "{pattern}");
            assert!(
                ZeroRegex::office(pattern, false, &mut 1_000_000)
                    .unwrap()
                    .is_none(),
                "{pattern}"
            );
            assert!(
                ZeroRegex::excel(pattern, false, &mut 1_000_000)
                    .unwrap()
                    .is_none(),
                "{pattern}"
            );
        }
    }

    #[test]
    fn excel_branch_reset_syntax_does_not_change_mdq_validation() {
        for pattern in [r"(?|(a)|(b))", r"(a)\g{1}", r"(?'n'a)"] {
            assert!(ZeroRegex::mdq(pattern).is_err(), "{pattern}");
            assert!(
                ZeroRegex::excel(pattern, false, &mut 1_000_000)
                    .unwrap()
                    .is_some(),
                "{pattern}"
            );
        }
    }

    #[test]
    fn office_empty_repetitions_commit_before_consuming_alternatives() {
        for pattern in ["(?:|a)*", "(?:|a)+", "(?:|a){2,4}", "(?>(?:|a)*)"] {
            let mut work = 20_000_000;
            let regex = ZeroRegex::excel(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            let spans = regex.office_matches("a", false, true, &mut work).unwrap();
            assert_eq!(spans[0][0], Some((0, 0)), "{pattern}");
        }
        // JavaScript/mdq deliberately skips optional empty repeats instead.
        let regex = ZeroRegex::mdq("(?:|a)*").unwrap();
        assert_eq!(
            regex
                .office_matches("a", false, true, &mut 20_000_000)
                .unwrap()[0][0],
            Some((0, 1))
        );
        let regex = ZeroRegex::excel("(?:|a)*a", false, &mut 20_000_000)
            .unwrap()
            .unwrap();
        assert!(
            regex
                .office_match("aa", true, false, &mut 20_000_000)
                .unwrap()
        );
    }

    #[test]
    fn office_repeats_empty_groups_without_changing_mdq_validation() {
        for pattern in [
            "(?:){1000}",
            "(?:)*",
            "(?:)+",
            "(?:)?",
            "(?i:){2}",
            "(){1000}",
        ] {
            let mut work = 10_000_000;
            let regex = ZeroRegex::excel(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            assert!(
                regex.office_match("", true, false, &mut work).unwrap(),
                "{pattern}"
            );
        }
        assert!(ZeroRegex::mdq("(?:){2}").is_err());
    }

    #[test]
    fn excel_explicit_octals_follow_pcre2_without_changing_other_dialects() {
        for (pattern, subject) in [
            // PCRE2 10.46 testdata/testinput1, unchanged pattern and subject.
            // PCRE2's LICENCE.md declares testdata public domain.
            (r"^A\o{123}B", "ASB"),
            (r"^\o{0}8$", "\08"),
            (r"^\o{12}$", "\n"),
            (r"^\o{00000000000000000000000123}4$", "S4"),
            (r"^[\o{101}-\o{132}]+$", "AZ"),
            (r"^\o{777}$", "ǿ"),
            (r"^\o{4177777}$", "\u{10ffff}"),
            (r"^\Q\o{bad}\E$", r"\o{bad}"),
            (r"(?#\o{bad})^a$", "a"),
            ("(?x)^a # \\o{bad}\n$", "a"),
            (r"^(a)\1\o{141}$", "aaa"),
        ] {
            let regex = ZeroRegex::excel(pattern, false, &mut 20_000_000)
                .unwrap()
                .unwrap_or_else(|| panic!("{pattern}"));
            assert!(
                !regex
                    .office_matches(subject, false, true, &mut 20_000_000)
                    .unwrap()
                    .is_empty(),
                "{pattern:?} {subject:?}"
            );
        }
        for pattern in [
            r"\o",
            r"\o123",
            r"\o{}",
            r"\o{8}",
            r"\o{12",
            r"\o{-1}",
            r"\o{4200000}",
            r"\o{154000}",
            r"\o{777777777777777777777777}",
            r"[\o{}]",
        ] {
            assert!(
                ZeroRegex::excel(pattern, false, &mut 20_000_000)
                    .unwrap()
                    .is_none(),
                "{pattern}"
            );
        }
        assert!(
            ZeroRegex::office(r"\o{123}", false, &mut 20_000_000)
                .unwrap()
                .is_none()
        );
        assert!(ZeroRegex::mdq(r"\o{123}").is_err());
        assert!(ZeroRegex::excel(r"\o{123}", false, &mut 1).is_none());
    }

    #[test]
    fn mdq_keeps_nested_classes_and_set_operations() {
        for (pattern, subject, expected) in [
            ("[[a-c]&&[b-d]]", "b", true),
            ("[[a-c]&&[b-d]]", "a", false),
            ("[a-c--b]", "b", false),
            ("[a-c--b]", "c", true),
        ] {
            let regex = ZeroRegex::mdq(pattern).unwrap();
            assert_eq!(
                !regex
                    .office_matches(subject, false, true, &mut 20_000_000)
                    .unwrap()
                    .is_empty(),
                expected
            );
        }
    }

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
