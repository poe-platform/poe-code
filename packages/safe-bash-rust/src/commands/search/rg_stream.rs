use super::*;
use std::borrow::Cow;
use std::collections::VecDeque;

const BUFFER: usize = 64 * 1024;

pub(super) struct Output<'a, 'b> {
    buffered: String,
    bytes: usize,
    pub(super) total: usize,
    write: &'a mut CommandWriter<'b>,
    pub(super) result: BuiltinOutcome,
    pub(super) writable: bool,
}

impl<'a, 'b> Output<'a, 'b> {
    pub(super) fn new(write: &'a mut CommandWriter<'b>) -> Self {
        Self {
            buffered: String::new(),
            bytes: 0,
            total: 0,
            write,
            result: ok_out(""),
            writable: true,
        }
    }

    pub(super) fn flush(&mut self) -> bool {
        if !self.buffered.is_empty() {
            self.writable = (self.write)(1, &self.buffered, &mut self.result);
            self.buffered.clear();
            self.bytes = 0;
        }
        self.writable
    }

    pub(super) fn report(&mut self, message: &str, silent: bool) {
        if self.flush() && !silent {
            self.writable = (self.write)(2, message, &mut self.result);
        }
    }

    pub(super) fn abort(mut self, message: &str, silent: bool) -> BuiltinOutcome {
        if !message.starts_with("rg: Execution aborted:") {
            self.report(message, silent);
        }
        self.result.exit_code = 2;
        self.result
    }

    pub(super) fn put(&mut self, text: &str) -> bool {
        let len = stream_byte_len(text);
        self.total += len;
        if self.bytes + len > BUFFER && !self.flush() {
            return false;
        }
        if len >= BUFFER {
            self.writable = (self.write)(1, text, &mut self.result);
        } else {
            self.bytes += len;
            self.buffered.push_str(text);
        }
        self.writable
    }
}

// Count complete records only. The needle contains no record delimiter, so
// occurrence counts can search the whole slice, even across invalid UTF-8.
fn literal_count(mut bytes: &[u8], needle: &[u8], occurrences: bool) -> usize {
    if occurrences && needle.len() == 1 {
        return crate::commands::count_byte(bytes, needle[0]);
    }
    let mut n = 0;
    while let Some(i) = find_binary_literal(bytes, needle) {
        n += 1;
        bytes = &bytes[i + needle.len()..];
        if !occurrences {
            let Some(end) = bytes.iter().position(|&b| b == b'\n') else {
                break;
            };
            bytes = &bytes[end + 1..];
        }
    }
    n
}

#[allow(clippy::too_many_arguments)]
pub(super) fn lines(
    cfg: &GrepConfig,
    rx: &ZeroRegex,
    inputs: impl Iterator<Item = Result<SearchInput, String>>,
    multiple_files: bool,
    mut stdin: CommandInput,
    fs: &dyn FuseFileSystem,
    budget: &crate::ExecutionBudget,
    replacement: Option<&[RgReplacementPart]>,
    capture: bool,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut out = Output::new(write);
    let term = if cfg.null_data { '\0' } else { '\n' };
    let detects_binary = !cfg.null_data && cfg.binary != RgBinary::Text;
    let delimiter = |&b: &u8| b == term as u8 || detects_binary && b == 0;
    let limit = cfg.max_count.unwrap_or(usize::MAX);
    let display =
        !cfg.quiet && !(cfg.count_only || cfg.files_with_matches || cfg.files_without_match);
    // An exact literal (or an obligatory regex prefix) must occur within a
    // matching record. Context and inverted searches still visit every row.
    let required = rx
        .literal
        .as_deref()
        .and_then(|literal| std::str::from_utf8(literal).ok())
        .or_else(|| std::str::from_utf8(&rx.anchored_prefix).ok())
        .filter(|s| !s.is_empty());
    // The ASCII-record matcher relaxes -w's endpoint assertions. For a
    // literal starting and ending in a word character both matchers agree,
    // so skipping empty windows cannot change which records get selected.
    let word_literal = rx.word_regexp
        && rx
            .literal
            .as_deref()
            .and_then(|literal| std::str::from_utf8(literal).ok())
            .or(rx.ascii_folded_literal.as_deref())
            .is_some_and(|lit| {
                let bytes = lit.as_bytes();
                is_word_char(char::from(bytes[0]))
                    && is_word_char(char::from(bytes[bytes.len() - 1]))
            });
    let skip_blocks = (rx.class_run.is_some()
        || required.is_some()
        || rx.ascii_folded_literal.is_some()
        || !rx.required_literals.is_empty())
        && (cfg.ascii_record_rx.is_none() || word_literal)
        && !cfg.invert
        && cfg.before_ctx == 0
        && cfg.after_ctx == 0;
    // Filename and quiet modes need only one occurrence. A nonempty plain
    // ASCII literal without a delimiter cannot span two complete records.
    let plain_literal = rx.literal.as_deref().and_then(|literal| std::str::from_utf8(literal).ok()).filter(|s| {
        !s.is_empty()
            && s.is_ascii()
            && !s.contains(['\n', '\r', '\0'])
            && !rx.word_regexp
            && cfg.ascii_record_rx.is_none()
            && !cfg.stats
            && !cfg.json_output
            && !cfg.invert
            && !cfg.null_data
    });
    let presence_literal =
        plain_literal.filter(|_| cfg.quiet || cfg.files_with_matches || cfg.files_without_match);
    let count_literal = plain_literal.filter(|_| {
        cfg.count_only
            && presence_literal.is_none()
            && cfg.max_count.is_none()
            && cfg.before_ctx == 0
            && cfg.after_ctx == 0
    });
    let occurrences = cfg.count_matches || cfg.only_matching;
    // A required case-sensitive ASCII literal cannot be supplied by malformed
    // UTF-8. Look for it in the bytes before decoding or splitting records.
    let byte_needle = required
        .or(match rx.required_literals.as_slice() {
            [s] if !rx.fold_required_literals => Some(s.as_str()),
            _ => None,
        })
        .filter(|s| {
            cfg!(any(target_os = "linux", target_os = "macos")) && !s.is_empty() && s.is_ascii()
        })
        .map(str::as_bytes);
    // Filename/quiet mode only needs to verify records that contain a mandatory
    // literal. The full matcher still decides boundaries, groups and captures.
    let candidate = rx
        .separated_runs
        .as_ref()
        .and_then(|runs| {
            let needle = match runs.literal_ends.as_slice() {
                [end] if end.len() > runs.separator.len() => end.as_slice(),
                _ => runs.separator.as_slice(),
            };
            Some(needle).filter(|s| s.len() > byte_needle.map_or(0, |b| b.len()))
        })
        .or(byte_needle)
        .filter(|s| {
            !s.is_empty()
                && s.is_ascii()
                && !s.iter().any(|b| matches!(b, b'\r' | b'\n' | 0))
                && cfg.ascii_record_rx.is_none()
                && !cfg.stats
                && !cfg.json_output
                && !cfg.invert
                && !cfg.null_data
                && (cfg.quiet || cfg.files_with_matches || cfg.files_without_match)
        });
    let mut headings = std::collections::BTreeSet::new();
    let mut previous_label = String::new();
    let mut previous_line = 0;
    let (
        mut searches,
        mut matched_files,
        mut matched_lines,
        mut total_matches,
        mut total_searched,
        mut total_printed,
    ) = (0, 0, 0, 0, 0, 0);
    let (mut found, mut failed) = (false, false);
    for input in inputs {
        let input = match input {
            Ok(i) => i,
            Err(e) => return out.abort(&e, cfg.no_messages),
        };
        let (label, path, explicit) = match input {
            SearchInput::Stdin => ("<stdin>".to_owned(), None, true),
            SearchInput::File(label, path, explicit) => (label, Some(path), explicit),
            SearchInput::Error(e) => {
                failed = true;
                out.report(&e, cfg.no_messages);
                if !out.writable {
                    break;
                }
                continue;
            }
        };
        let filename = !cfg.no_filename && (cfg.with_filename || multiple_files || !explicit);
        let escaped = if cfg.json_output {
            json_escape_str(&label)
        } else {
            String::new()
        };
        let output_start = out.total;
        let (mut number, mut offset, mut count, mut after, mut last_printed) = (0, 0, 0, 0, 0);
        let (mut matches, mut searched, mut last_selected_end) = (0, 0, 0);
        let mut before = VecDeque::<(Vec<u8>, Vec<(usize, usize)>, usize, usize)>::new();
        let mut pending = Vec::new();
        let mut binary_offset = None;
        let mut received = 0;
        let mut skipped = false;
        let mut piece = String::new();
        let mut batch = |rows: &[Cow<[u8]>],
                         terminated: bool,
                         binary: Option<usize>,
                         skipped: (usize, usize)| {
            let rx = cfg
                .ascii_record_rx
                .as_ref()
                .filter(|_| rows.iter().all(|r| r.is_ascii() && !r.contains(&0)))
                .unwrap_or(rx);
            for row in rows {
                number += 1;
                let base = offset;
                offset += row.len() + usize::from(terminated);
                let subject = if cfg.crlf {
                    row.strip_suffix(b"\r").unwrap_or(row)
                } else {
                    row
                };
                let mut replacements = BTreeMap::new();
                let spans = match_spans(
                    rx,
                    subject,
                    base,
                    !terminated,
                    true,
                    capture,
                    replacement,
                    &mut replacements,
                );
                searched = offset;
                let inverted_tail = cfg.invert && count >= limit && after != 0 && !terminated;
                let selected = spans.is_empty() == cfg.invert || inverted_tail;
                if selected {
                    last_selected_end = offset;
                }
                if let Some(off) = binary.filter(|_| display && !cfg.json_output) {
                    if count > 0 || selected {
                        if count == 0 {
                            count = 1;
                            if !cfg.invert {
                                matches += spans.len();
                            }
                        }
                        out.put(&format!(
                            "{}binary file matches (found \"\\0\" byte around offset {off})\n",
                            if filename {
                                format!("{label}: ")
                            } else {
                                String::new()
                            }
                        ));
                        return false;
                    }
                    if cfg.before_ctx != 0 {
                        return false;
                    }
                    continue;
                }
                let mut emit = |line: &[u8],
                                spans: &[(usize, usize)],
                                n: usize,
                                off: usize,
                                selected,
                                ending| {
                    if cfg.json_output {
                        if cfg.quiet {
                            return true;
                        }
                        if last_printed == 0 && !out.put(&rg_json_begin(&escaped)) {
                            return false;
                        }
                        last_printed = n;
                        return out.put(&rg_json_record(
                            &escaped,
                            line,
                            (ending != 0).then_some(term as u8),
                            n,
                            off,
                            selected,
                            spans,
                        ));
                    }
                    if cfg.heading && filename && !headings.contains(&label) {
                        if !headings.is_empty() && !out.put("\n") {
                            return false;
                        }
                        if !out.put(&format!(
                            "{}{}",
                            rg_style(&label, "\x1b[35m", cfg.rg_color),
                            if cfg.null_delim { '\0' } else { '\n' }
                        )) {
                            return false;
                        }
                        headings.insert(label.clone());
                    } else if previous_line != 0
                        && (previous_label != label || n > previous_line + 1)
                        && (cfg.before_ctx != 0 || cfg.after_ctx != 0)
                        && let Some(sep) = &cfg.context_separator
                        && !out.put(&format!("{sep}\n"))
                    {
                        return false;
                    }
                    last_printed = n;
                    if cfg.before_ctx != 0 || cfg.after_ctx != 0 {
                        if previous_label != label {
                            previous_label.clone_from(&label);
                        }
                        previous_line = n;
                    }
                    piece.clear();
                    render_search_record(
                        cfg,
                        &mut piece,
                        line,
                        spans,
                        off,
                        n,
                        ending,
                        selected,
                        (filename && !cfg.heading).then_some(label.as_str()),
                        true,
                        replacement.is_some(),
                        &replacements,
                        term,
                        |record| {
                            let ok = out.put(record);
                            record.clear();
                            ok
                        },
                    )
                };
                if selected && count < limit {
                    count += 1;
                    if !cfg.invert {
                        matches += spans.len();
                    }
                    if !cfg.stats
                        && (cfg.quiet && !cfg.json_output
                            || cfg.files_with_matches
                            || cfg.files_without_match)
                    {
                        return false;
                    }
                    if display {
                        while let Some((prev, matches, n, off)) = before.pop_front() {
                            if !emit(&prev, &matches, n, off, false, 1) {
                                return false;
                            }
                        }
                        if !emit(row, &spans, number, base, true, usize::from(terminated)) {
                            return false;
                        }
                        after = cfg.after_ctx;
                    }
                } else if after > 0 {
                    if selected {
                        count += 1;
                        if !cfg.invert || inverted_tail {
                            matches += spans.len();
                        }
                    }
                    if !emit(row, &spans, number, base, selected, usize::from(terminated)) {
                        return false;
                    }
                    after -= 1;
                } else if cfg.before_ctx > 0 && display {
                    if before.len() == cfg.before_ctx {
                        before.pop_front();
                    }
                    before.push_back((row.to_vec(), spans, number, base));
                }
                if count >= limit && after == 0 {
                    searched =
                        last_selected_end.max(if cfg.invert || !terminated { base } else { 0 });
                    return false;
                }
            }
            if skipped.0 != 0 {
                number += skipped.0;
                offset += skipped.1;
                searched = offset;
            }
            out.flush()
        };
        let mut literal_hit = false;
        let mut bulk_count = 0;
        let mut consume = |chunk: &[u8]| {
            if detects_binary && binary_offset.is_none() && chunk.contains(&0) {
                binary_offset = chunk.iter().position(|&b| b == 0).map(|n| received + n);
            }
            if binary_offset.is_some() && !explicit && cfg.binary == RgBinary::Auto {
                skipped = true;
                return false;
            }
            received += chunk.len();
            if let Some(literal) = count_literal
                && binary_offset.is_none()
            {
                let Some(end) = chunk.iter().rposition(|&b| b == b'\n') else {
                    pending.extend_from_slice(chunk);
                    return true;
                };
                let mut complete = &chunk[..=end];
                if !pending.is_empty() {
                    let first = complete.iter().position(|&b| b == b'\n').unwrap();
                    pending.extend_from_slice(&complete[..=first]);
                    bulk_count += literal_count(&pending, literal.as_bytes(), occurrences);
                    pending.clear();
                    complete = &complete[first + 1..];
                }
                bulk_count += literal_count(complete, literal.as_bytes(), occurrences);
                pending.extend_from_slice(&chunk[end + 1..]);
                return true;
            }
            if let Some(needle) = presence_literal.map(str::as_bytes).or(candidate)
                && binary_offset.is_none()
                && let Some(end) = chunk.iter().rposition(|&b| b == b'\n')
            {
                let mut complete = &chunk[..end + 1];
                // Finish a record carried over from an earlier read first.
                let split_hit = if pending.is_empty() {
                    false
                } else {
                    let first = complete.iter().position(|&b| b == b'\n').unwrap();
                    pending.extend_from_slice(&complete[..first]);
                    let found = if presence_literal.is_some() {
                        find_binary_literal(&pending, needle).is_some()
                    } else {
                        rx.scan(
                            if cfg.crlf {
                                pending.strip_suffix(b"\r").unwrap_or(&pending)
                            } else {
                                &pending
                            },
                            false,
                            |_, _, _| false,
                        )
                    };
                    pending.clear();
                    complete = &complete[first + 1..];
                    found
                };
                let mut hit = split_hit;
                while !hit && let Some(at) = find_binary_literal(complete, needle) {
                    if presence_literal.is_some() {
                        hit = true;
                        break;
                    }
                    let start = complete[..at]
                        .iter()
                        .rposition(|&b| b == b'\n')
                        .map_or(0, |i| i + 1);
                    let end = at + complete[at..].iter().position(|&b| b == b'\n').unwrap();
                    let row = &complete[start..end];
                    hit = rx.scan(
                        if cfg.crlf {
                            row.strip_suffix(b"\r").unwrap_or(row)
                        } else {
                            row
                        },
                        false,
                        |_, _, _| false,
                    );
                    complete = &complete[end + 1..];
                }
                if hit {
                    literal_hit = true;
                    return false;
                }
                pending.extend_from_slice(&chunk[end + 1..]);
                return true;
            }
            // Filter smaller windows of large reads: a match elsewhere in the
            // same read need not send every record through the matcher.
            let window = if skip_blocks && binary_offset.is_none() {
                2048
            } else {
                chunk.len().max(1)
            };
            let mut rest = chunk;
            while !rest.is_empty() {
                // A single native literal search can rule out several adjacent
                // windows. Keep candidate windows aligned and retain the partial
                // first and last records exactly as for a single skipped window.
                let (len, literal_miss) = if skip_blocks
                    && binary_offset.is_none()
                    && let Some(needle) = byte_needle
                {
                    match find_binary_literal(rest, needle) {
                        None => (rest.len(), true),
                        Some(i) if i >= window => (i / window * window, true),
                        Some(_) => (window.min(rest.len()), false),
                    }
                } else {
                    (window.min(rest.len()), false)
                };
                let (chunk, next) = rest.split_at(len);
                rest = next;
                if binary_offset.is_none()
                    && skip_blocks
                    && (if byte_needle.is_some() {
                        literal_miss
                    } else if let Ok(text) = std::str::from_utf8(chunk) {
                        if let Some(runs) = &rx.separated_runs {
                            runs.find(chunk, 0, true).is_none()
                        } else {
                            rx.class_run
                                .as_ref()
                                .is_none_or(|r| r.first(chunk).is_none())
                                && !required.is_some_and(|s| text.contains(s))
                                && !rx
                                    .ascii_folded_literal
                                    .as_ref()
                                    .is_some_and(|_| rx.is_match(text))
                                && (rx.required_literals.is_empty() || {
                                    let subject = rx.literal_subject(text);
                                    !rx.required_literals.iter().any(|s| subject.contains(s))
                                })
                        }
                    } else {
                        false
                    })
                {
                    let Some(end) = chunk.iter().rposition(|&b| b == term as u8) else {
                        pending.extend_from_slice(chunk);
                        continue;
                    };
                    // The first record may have started in a previous chunk. Match
                    // it normally; retain the last fragment for the next chunk.
                    let (mut complete, tail) = chunk.split_at(end + 1);
                    let first = if pending.is_empty() {
                        None
                    } else {
                        let end = complete.iter().position(|&b| b == term as u8).unwrap();
                        pending.extend_from_slice(&complete[..end]);
                        complete = &complete[end + 1..];
                        Some(Cow::Owned(std::mem::take(&mut pending)))
                    };
                    let lines = crate::commands::count_byte(complete, term as u8);
                    if !batch(first.as_slice(), true, None, (lines, complete.len())) {
                        return false;
                    }
                    pending.extend_from_slice(tail);
                    continue;
                }
                let size = if cfg.max_count.is_some()
                    || cfg.quiet && !cfg.json_output
                    || cfg.files_with_matches
                    || cfg.files_without_match
                    || binary_offset.is_some() && display && !cfg.json_output
                {
                    1
                } else {
                    128
                };
                let mut rows = Vec::new();
                let mut bytes = 0;
                let mut parts = chunk.split_inclusive(delimiter).peekable();
                while let Some(part) = parts.next() {
                    if !part.last().is_some_and(delimiter) {
                        pending.extend_from_slice(part);
                        break;
                    }
                    let line = &part[..part.len() - 1];
                    let row = if pending.is_empty() {
                        Cow::Borrowed(line)
                    } else {
                        pending.extend_from_slice(line);
                        Cow::Owned(std::mem::take(&mut pending))
                    };
                    bytes += row.len();
                    rows.push(row);
                    if rows.len() == size
                        || bytes >= BUFFER
                        || parts.peek().is_none_or(|p| {
                            !p.last().is_some_and(delimiter) || bytes + p.len() - 1 > BUFFER
                        })
                    {
                        if !batch(&rows, true, binary_offset, (0, 0)) {
                            return false;
                        }
                        rows.clear();
                        bytes = 0;
                    }
                }
            }
            true
        };
        let read = if let Some(path) = &path {
            stdin.read_operand(path, "/", fs, budget, false, &mut consume)
        } else {
            stdin.read_stdin(consume)
        };
        if read.is_ok() && !skipped && !pending.is_empty() {
            batch(&[Cow::Owned(pending)], false, binary_offset, (0, 0));
        }
        if !out.writable {
            break;
        }
        if let Err(e) = read {
            if e.starts_with("Execution aborted:") {
                return out.abort(&format!("rg: {e}\n"), cfg.no_messages);
            }
            failed = true;
            out.report(&format!("rg: {e}\n"), cfg.no_messages);
            if !out.writable {
                break;
            }
            continue;
        }
        let matched = literal_hit || bulk_count != 0 || count != 0;
        let select_file = if cfg.files_without_match {
            !matched && !skipped
        } else {
            matched
        };
        found |= select_file;
        let printed = if display { out.total - output_start } else { 0 };
        // JSON summaries aggregate the searches that emitted begin/end events.
        if !cfg.json_output || last_printed != 0 {
            searches += 1;
            matched_files += usize::from(matched);
            matched_lines += count;
            total_matches += matches;
            total_searched += searched;
            total_printed += printed;
        }
        if cfg.json_output && last_printed != 0 {
            out.put(&rg_json_end(
                &escaped,
                binary_offset,
                searched,
                printed,
                count,
                matches,
            ));
        } else if !cfg.quiet {
            if (cfg.files_with_matches || cfg.files_without_match) && select_file {
                out.put(&format!(
                    "{}{}",
                    rg_style(&label, "\x1b[35m", cfg.rg_color),
                    if cfg.null_delim { '\0' } else { '\n' }
                ));
            } else if cfg.count_only && (matched || cfg.include_zero) && !skipped {
                let amount = if !cfg.invert && (cfg.only_matching || cfg.count_matches) {
                    matches
                } else {
                    count
                };
                let amount = amount + bulk_count;
                let prefix = if filename {
                    format!(
                        "{}{}",
                        rg_style(&label, "\x1b[35m", cfg.rg_color),
                        if cfg.null_delim { '\0' } else { ':' }
                    )
                } else {
                    String::new()
                };
                out.put(&format!("{prefix}{amount}{term}"));
            }
        }
        if !out.writable || cfg.quiet && found && !cfg.json_output && !cfg.stats {
            break;
        }
    }
    if out.writable {
        if cfg.json_output {
            out.put(&rg_json_summary(
                total_printed,
                total_searched,
                matched_lines,
                total_matches,
                searches,
                matched_files,
            ));
        } else if cfg.stats {
            out.put(&rg_stats(
                total_matches,
                matched_lines,
                matched_files,
                searches,
                total_printed,
                total_searched,
            ));
        }
        if out.writable {
            out.flush();
        }
    }
    out.result.exit_code = if !out.writable || failed && !(cfg.quiet && found) {
        2
    } else {
        i32::from(!found)
    };
    out.result
}
