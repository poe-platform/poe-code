//! Native text input uses UTF-16 selection offsets. Keep font runs outside the
//! replacement and inherit the insertion font from the surrounding text.
use super::model::TextRun;
use std::sync::Arc;

fn byte_offset(text: &str, offset: usize) -> Option<usize> {
    let mut units = 0;
    for (byte, c) in text.char_indices() {
        if units == offset {
            return Some(byte);
        }
        units += c.len_utf16();
    }
    (units == offset).then_some(text.len())
}
fn append(out: &mut Vec<TextRun>, text: &str, attributes: &Arc<Vec<(&'static str, String)>>) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = out.last_mut().filter(|r| r.attributes == *attributes) {
        last.text.push_str(text);
    } else {
        out.push(TextRun {
            text: text.into(),
            attributes: attributes.clone(),
        });
    }
}
/// Reconcile one native input event. The optional pre-input selection resolves
/// ambiguous repeated characters; offsets must be valid UTF-16 boundaries.
/// `remaining` bounds both scanning and output allocation across a draft.
pub fn edit_text_runs(
    runs: &[TextRun],
    text: &str,
    selection: Option<[usize; 2]>,
    remaining: &mut usize,
) -> Result<Vec<TextRun>, String> {
    let size = runs
        .iter()
        .try_fold(text.len(), |size, run| size.checked_add(run.text.len()))
        .ok_or("Rich-text edit exceeds the calculation limit")?;
    *remaining = remaining
        .checked_sub(
            size.saturating_mul(4)
                .saturating_add(runs.len().saturating_mul(128)),
        )
        .ok_or("Rich-text edit exceeds the calculation limit")?;
    let before: String = runs.iter().map(|r| r.text.as_str()).collect();
    if before == text {
        return Ok(runs.to_vec());
    }
    let (head, tail) = if let Some([start, end]) = selection {
        if start > end {
            return Err("Invalid rich-text selection".into());
        }
        (
            byte_offset(&before, start).ok_or("Invalid rich-text selection")?,
            byte_offset(&before, end).ok_or("Invalid rich-text selection")?,
        )
    } else {
        (before.len(), 0)
    };
    let prefix = before
        .chars()
        .zip(text.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>()
        .min(head);
    let suffix = before[prefix..]
        .chars()
        .rev()
        .zip(text[prefix..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>()
        .min(before.len() - tail.max(prefix));
    let end = before.len() - suffix;
    let inserted = &text[prefix..text.len() - suffix];
    let mut at = 0;
    let mut inherited = runs
        .first()
        .map(|r| r.attributes.clone())
        .unwrap_or_default();
    for run in runs {
        let next = at + run.text.len();
        if !run.text.is_empty() && (prefix < next || prefix == next && prefix == end && prefix > 0)
        {
            inherited = run.attributes.clone();
            break;
        }
        at = next;
    }
    let mut out = Vec::new();
    at = 0;
    for run in runs {
        let next = at + run.text.len();
        if at < prefix {
            append(
                &mut out,
                &run.text[..(prefix - at).min(run.text.len())],
                &run.attributes,
            );
        }
        at = next;
    }
    append(&mut out, inserted, &inherited);
    at = 0;
    for run in runs {
        let next = at + run.text.len();
        if next > end {
            append(
                &mut out,
                &run.text[end.saturating_sub(at)..],
                &run.attributes,
            );
        }
        at = next;
    }
    if out.is_empty() {
        out.push(TextRun {
            text: String::new(),
            attributes: inherited,
        });
    }
    Ok(out)
}

/// Replace a UTF-16 selection with styled text, including style-only replacements.
/// The surrounding runs retain their attributes; all work is charged to the draft.
pub fn splice_text_runs(
    runs: &[TextRun],
    selection: [usize; 2],
    inserted: &[TextRun],
    remaining: &mut usize,
) -> Result<Vec<TextRun>, String> {
    let bytes = runs
        .iter()
        .chain(inserted)
        .try_fold(0usize, |n, run| {
            let attrs = run.attributes.iter().try_fold(0usize, |n, (key, value)| {
                n.checked_add(key.len())?.checked_add(value.len())
            })?;
            n.checked_add(run.text.len())?
                .checked_add(attrs)?
                .checked_add(128)
        })
        .ok_or("Rich-text paste exceeds the calculation limit")?;
    *remaining = remaining
        .checked_sub(bytes.saturating_mul(4))
        .ok_or("Rich-text paste exceeds the calculation limit")?;
    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
    let [start, end] = selection;
    if start > end {
        return Err("Invalid rich-text selection".into());
    }
    let start = byte_offset(&text, start).ok_or("Invalid rich-text selection")?;
    let end = byte_offset(&text, end).ok_or("Invalid rich-text selection")?;
    let mut out = Vec::new();
    let mut offset = 0;
    for run in runs {
        append(
            &mut out,
            &run.text[..start.saturating_sub(offset).min(run.text.len())],
            &run.attributes,
        );
        offset += run.text.len();
    }
    for run in inserted {
        append(&mut out, &run.text, &run.attributes);
    }
    offset = 0;
    for run in runs {
        append(
            &mut out,
            &run.text[end.saturating_sub(offset).min(run.text.len())..],
            &run.attributes,
        );
        offset += run.text.len();
    }
    Ok(out)
}

/// Apply font attribute changes to a UTF-16 range, preserving all untouched
/// text and attributes. None removes an override so the cell font is inherited.
pub fn format_text_runs(
    runs: &[TextRun],
    selection: [usize; 2],
    changes: &[(&'static str, Option<String>)],
    remaining: &mut usize,
) -> Result<Vec<TextRun>, String> {
    let bytes = runs
        .iter()
        .try_fold(0usize, |total, run| {
            let attributes = run.attributes.iter().try_fold(0usize, |n, (key, value)| {
                n.checked_add(key.len())?.checked_add(value.len())
            })?;
            total
                .checked_add(run.text.len())?
                .checked_add(attributes)?
                .checked_add(128)
        })
        .ok_or("Rich-text formatting exceeds the calculation limit")?;
    let added = changes
        .iter()
        .try_fold(0usize, |n, (key, value)| {
            n.checked_add(key.len())?
                .checked_add(value.as_ref().map_or(0, String::len))
        })
        .ok_or("Rich-text formatting exceeds the calculation limit")?;
    *remaining = remaining
        .checked_sub(
            bytes
                .saturating_mul(4)
                .saturating_add(added.saturating_mul(runs.len())),
        )
        .ok_or("Rich-text formatting exceeds the calculation limit")?;
    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
    let [start, end] = selection;
    if start > end {
        return Err("Invalid rich-text selection".into());
    }
    let start = byte_offset(&text, start).ok_or("Invalid rich-text selection")?;
    let end = byte_offset(&text, end).ok_or("Invalid rich-text selection")?;
    if start == end || changes.is_empty() {
        return Ok(runs.to_vec());
    }
    let mut output = Vec::new();
    let mut offset = 0;
    for run in runs {
        let a = start.saturating_sub(offset).min(run.text.len());
        let b = end.saturating_sub(offset).min(run.text.len());
        append(&mut output, &run.text[..a], &run.attributes);
        if b > a {
            let mut attributes = run.attributes.as_ref().clone();
            for (key, value) in changes {
                if let Some(value) = value {
                    if let Some((_, old)) = attributes.iter_mut().find(|(k, _)| k == key) {
                        *old = value.clone();
                    } else {
                        attributes.push((*key, value.clone()));
                    }
                } else {
                    attributes.retain(|(k, _)| k != key);
                }
            }
            append(&mut output, &run.text[a..b], &Arc::new(attributes));
        }
        append(&mut output, &run.text[b..], &run.attributes);
        offset += run.text.len();
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pasted_runs_replace_a_selection_without_losing_surrounding_fonts() {
        let source = runs();
        let insert = vec![TextRun {
            text: "B👩‍💻".into(),
            attributes: Arc::new(vec![("underline", "double".into())]),
        }];
        let out = splice_text_runs(&source, [2, 4], &insert, &mut 10000).unwrap();
        assert_eq!(
            out.iter().map(|r| r.text.as_str()).collect::<String>(),
            "aaB👩‍💻aa"
        );
        assert_eq!(out[0].attributes, source[0].attributes);
        assert_eq!(out[1].attributes, insert[0].attributes);
        assert_eq!(out[2].attributes, source[1].attributes);
        let deleted = splice_text_runs(&out, [2, 8], &[], &mut 10000).unwrap();
        assert_eq!(
            deleted.iter().map(|r| r.text.as_str()).collect::<String>(),
            "aaaa"
        );
        assert!(splice_text_runs(&out, [4, 5], &[], &mut 10000).is_err());
        assert!(splice_text_runs(&source, [0, 7], &insert, &mut 10000).is_err());
        assert!(splice_text_runs(&source, [4, 2], &insert, &mut 10000).is_err());
        assert!(splice_text_runs(&source, [0, 0], &insert, &mut 0).is_err());
    }
    #[test]
    fn pasted_equal_text_retains_the_replacement_fonts_and_coalesces() {
        let source = runs();
        let inserted = vec![TextRun {
            text: "aaa".into(),
            attributes: source[1].attributes.clone(),
        }];
        let out = splice_text_runs(&source, [0, 3], &inserted, &mut 10000).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].text, "aaaaaa");
        assert_eq!(out[0].attributes, source[1].attributes);
        assert!(
            splice_text_runs(&source, [0, 6], &[], &mut 10000)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            splice_text_runs(&[], [0, 0], &inserted, &mut 10000).unwrap()[0].text,
            "aaa"
        );
    }
    fn runs() -> Vec<TextRun> {
        [
            TextRun {
                text: "aaa".into(),
                attributes: Arc::new(vec![("bold", "1".into())]),
            },
            TextRun {
                text: "aaa".into(),
                attributes: Arc::new(vec![("italic", "1".into())]),
            },
        ]
        .into()
    }
    #[test]
    fn selection_disambiguates_repeated_characters() {
        let edited = edit_text_runs(&runs(), "aaaaa", Some([1, 2]), &mut 10000).unwrap();
        assert_eq!(edited[0].text, "aa");
        assert_eq!(edited[1].text, "aaa");
        let edited = edit_text_runs(&runs(), "aaaaaaa", Some([4, 4]), &mut 10000).unwrap();
        assert_eq!(edited[0].text, "aaa");
        assert_eq!(edited[1].text, "aaaa");
    }
    #[test]
    fn insertions_inherit_left_font_and_replacements_use_first_removed_font() {
        let inserted = edit_text_runs(&runs(), "aaa!aaa", Some([3, 3]), &mut 10000).unwrap();
        assert_eq!(inserted[0].text, "aaa!");
        assert_eq!(inserted[1].text, "aaa");
        let replaced = edit_text_runs(&runs(), "aaa!aa", Some([3, 4]), &mut 10000).unwrap();
        assert_eq!(replaced[0].text, "aaa");
        assert_eq!(replaced[1].text, "!aa");
    }
    #[test]
    fn unicode_boundaries_are_not_split() {
        let runs = vec![TextRun {
            text: "A👩‍💻é漢字".into(),
            attributes: Arc::new(vec![("bold", "1".into())]),
        }];
        let edited = edit_text_runs(&runs, "A🙂é漢字", Some([1, 6]), &mut 10000).unwrap();
        assert_eq!(edited[0].text, "A🙂é漢字");
        assert_eq!(edited[0].attributes, runs[0].attributes);
        assert!(edit_text_runs(&runs, "bad", Some([2, 6]), &mut 10000).is_err());
        assert!(edit_text_runs(&runs, "bad", Some([5, 1]), &mut 10000).is_err());
        assert!(edit_text_runs(&runs, "bad", Some([100, 100]), &mut 10000).is_err());
    }
    #[test]
    fn plain_input_without_selection_and_budget_exhaustion() {
        let edited = edit_text_runs(&runs(), "aaa!aaa", None, &mut 10000).unwrap();
        assert_eq!(edited[0].text, "aaa!");
        assert_eq!(edited[1].text, "aaa");
        assert!(edit_text_runs(&runs(), "aaa!aaa", None, &mut 1).is_err());
        assert_eq!(
            edit_text_runs(&runs(), "", None, &mut 10000).unwrap()[0].text,
            ""
        );
    }
    #[test]
    fn formatting_splits_runs_preserves_other_attributes_and_coalesces_resets() {
        let original = runs();
        let formatted = format_text_runs(
            &original,
            [1, 5],
            &[("color", Some("FF123456".into()))],
            &mut 10000,
        )
        .unwrap();
        assert_eq!(
            formatted
                .iter()
                .map(|r| r.text.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "aa", "aa", "a"]
        );
        assert_eq!(
            *formatted[1].attributes,
            vec![("bold", "1".into()), ("color", "FF123456".into())]
        );
        assert_eq!(
            *formatted[2].attributes,
            vec![("italic", "1".into()), ("color", "FF123456".into())]
        );
        let reset = format_text_runs(&formatted, [1, 5], &[("color", None)], &mut 10000).unwrap();
        assert!(reset == original);
    }
    #[test]
    fn formatting_unicode_empty_ranges_and_limits() {
        let source = vec![TextRun {
            text: "A👩‍💻Z".into(),
            attributes: Arc::new(vec![]),
        }];
        let formatted =
            format_text_runs(&source, [1, 6], &[("bold", Some("1".into()))], &mut 10000).unwrap();
        assert_eq!(
            formatted
                .iter()
                .map(|r| r.text.as_str())
                .collect::<Vec<_>>(),
            vec!["A", "👩‍💻", "Z"]
        );
        assert_eq!(*formatted[1].attributes, vec![("bold", "1".into())]);
        assert!(format_text_runs(&source, [2, 6], &[], &mut 10000).is_err());
        assert!(format_text_runs(&source, [0, 8], &[], &mut 10000).is_err());
        assert!(format_text_runs(&source, [2, 1], &[], &mut 10000).is_err());
        assert!(format_text_runs(&source, [0, 7], &[("bold", None)], &mut 1).is_err());
        assert!(
            format_text_runs(&source, [1, 1], &[("bold", None)], &mut 10000).unwrap() == source
        );
    }
}
