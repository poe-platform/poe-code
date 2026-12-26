use super::*;
use std::borrow::Cow;
use std::collections::VecDeque;
use std::fmt::Write;

const BUFFER: usize = 65536;
const INVALID: &str =
    "bounded regex unsupported: literal patterns and subjects require valid non-NUL UTF-8 bytes";

fn contains_literal(
    line: &[u8],
    patterns: &[String],
    budget: &ExecutionBudget,
) -> Result<bool, String> {
    for pattern in patterns {
        budget.tick_iteration()?;
        let needle = pattern.as_bytes();
        if needle.is_empty() {
            return Ok(true);
        }
        if needle.len() > line.len() {
            continue;
        }
        // Overlap windows so a literal crossing a work checkpoint still matches.
        // Charge every searched buffer, including the overlap for long patterns.
        for start in (0..=line.len() - needle.len()).step_by(BUFFER) {
            let end = line.len().min(start + BUFFER + needle.len() - 1);
            for _ in (start..end).step_by(BUFFER) {
                budget.tick_iteration()?;
            }
            if find_binary_literal(&line[start..end], needle).is_some() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

struct Output<'a, 'b> {
    bytes: Vec<u8>,
    write: &'a mut CommandWriter<'b>,
    result: BuiltinOutcome,
    line_buffered: bool,
}

impl Output<'_, '_> {
    fn flush(&mut self) -> Result<(), String> {
        if !self.bytes.is_empty() {
            let ok = (self.write)(1, &bytes_to_stream_string(&self.bytes), &mut self.result);
            self.bytes.clear();
            if !ok {
                return Err(String::new());
            }
        }
        Ok(())
    }

    fn piece(&mut self, bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() {
            return Ok(());
        }
        if self.line_buffered || bytes.len() > 16384 {
            self.flush()?;
            if !(self.write)(1, &bytes_to_stream_string(bytes), &mut self.result) {
                return Err(String::new());
            }
        } else {
            if self.bytes.len() + bytes.len() > BUFFER {
                self.flush()?;
            }
            self.bytes.extend_from_slice(bytes);
        }
        Ok(())
    }

    fn record(&mut self, bytes: &[u8], spans: &[(usize, usize)]) -> Result<(), String> {
        let mut end = 0;
        for &(a, b) in spans {
            self.piece(&bytes[end..a])?;
            self.piece(b"\x1b[01;31m\x1b[K")?;
            self.piece(&bytes[a..b])?;
            self.piece(b"\x1b[m\x1b[K")?;
            end = b;
        }
        self.piece(&bytes[end..])
    }
}

struct Records<'a> {
    label: &'a str,
    named: bool,
    delimiter: u8,
    number: usize,
    number_width: usize,
    offset: usize,
    count: usize,
    binary: bool,
    covered: usize,
    after: usize,
    before: VecDeque<(usize, usize, Vec<u8>, Vec<(usize, usize)>)>,
    color: bool,
}

impl Records<'_> {
    fn prefix(&self, cfg: &GrepConfig, number: usize, offset: usize, sep: char) -> String {
        let mut s = String::new();
        if self.named {
            s.push_str(self.label);
            s.push(if cfg.null_delim { '\0' } else { sep });
        }
        if cfg.line_number {
            let _ = write!(s, "{number:>width$}{sep}", width = self.number_width);
        }
        if cfg.byte_offset {
            let _ = write!(s, "{offset:>width$}{sep}", width = self.number_width);
        }
        if !s.is_empty() && cfg.initial_tab {
            s.push('\t');
        }
        s
    }

    fn batch(
        &mut self,
        cfg: &GrepConfig,
        rx: &ZeroRegex,
        fixed_patterns: Option<&[String]>,
        budget: &ExecutionBudget,
        rows: &[Cow<[u8]>],
        end: bool,
        pooled: bool,
        group: &mut bool,
        selected: &mut bool,
        out: &mut Output,
    ) -> Result<bool, String> {
        let limit = cfg.max_count.unwrap_or(usize::MAX);
        let display =
            !(cfg.count_only || cfg.files_without_match || cfg.files_with_matches || cfg.quiet);
        let mut spans = Vec::new();
        for line in rows {
            // Invalid UTF-8 changes classification at this record. Under -o,
            // only the selected bytes are candidates for publication.
            if !self.binary && !cfg.only_matching && cfg.grep_input != GrepInput::CLocale
                && std::str::from_utf8(line).is_err()
            {
                if cfg.ignore_binary {
                    return Ok(false);
                }
                if cfg.binary == RgBinary::Binary {
                    self.binary = true;
                } else if matches!(cfg.grep_input, GrepInput::Bounded(_)) {
                    return Err(INVALID.into());
                }
            }
            if self.binary {
                budget.tick_iteration()?;
            }
            let context = display && !self.binary && cfg.context && !(cfg.invert && cfg.only_matching);
            self.number += 1;
            let offset = self.offset;
            self.offset += line.len() + 1;
            spans.clear();
            let extract =
                display && !self.binary && (self.color || cfg.only_matching && !cfg.invert);
            let memory = budget.alloc_guard.scope();
            let mut error = String::new();
            let mut span_error = None;
            let matched = (self.count < limit || self.color && self.after > 0)
                && if let Some(patterns) = fixed_patterns.filter(|_| !extract) {
                    // Admit the record without allocating the regex VM's decoded copy.
                    memory.reserve(line.len())?;
                    contains_literal(line, patterns, budget)?
                } else {
                    rx.scan_bounded(
                        line,
                        false,
                        |bytes| {
                            budget
                                .tick_iteration()
                                .and_then(|()| memory.reserve(bytes))
                                .map_err(|message| error = message)
                                .ok()
                        },
                        |a, b, _| {
                            if extract && a < b {
                                if let Err(e) =
                                    memory.reserve(std::mem::size_of::<(usize, usize)>())
                                {
                                    span_error = Some(e);
                                    return false;
                                }
                                spans.push((a, b));
                            }
                            extract
                        },
                    )
                    .ok_or(error)?
                };
            if let Some(error) = span_error {
                return Err(error);
            }
            let found = self.count < limit && matched != cfg.invert;
            if found {
                self.count += 1;
                *selected = true;
                if cfg.quiet || cfg.files_with_matches || cfg.files_without_match {
                    return Ok(false);
                }
                if self.binary && display {
                    out.flush()?;
                    let SearchFiles::Grep(files) = &cfg.files else {
                        unreachable!()
                    };
                    if !(out.write)(
                        2,
                        &format!("{}: {}: binary file matches\n", files.name, self.label),
                        &mut out.result,
                    ) {
                        return Err(String::new());
                    }
                    return Ok(false);
                }
                if context {
                    let first = self.before.front().map_or(self.number, |r| r.0);
                    if *group
                        && (self.covered == 0 || first > self.covered + 1)
                        && let Some(sep) = &cfg.context_separator
                    {
                        let mut sep = sep.as_bytes().to_vec();
                        sep.push(self.delimiter);
                        out.piece(&sep)?;
                    }
                    *group = true;
                    while let Some((n, off, prev, highlights)) = self.before.pop_front() {
                        if !cfg.only_matching {
                            out.piece(self.prefix(cfg, n, off, '-').as_bytes())?;
                            out.record(&prev, &highlights)?;
                            out.piece(&[self.delimiter])?;
                        }
                    }
                    self.covered = self.number;
                    self.after = cfg.after_ctx;
                }
                if display && cfg.only_matching {
                    for &(a, b) in &spans {
                        if cfg.grep_input != GrepInput::CLocale
                            && (cfg.ignore_binary || cfg.binary == RgBinary::Binary)
                            && std::str::from_utf8(&line[a..b]).is_err()
                        {
                            out.flush()?;
                            if cfg.binary == RgBinary::Binary {
                                let SearchFiles::Grep(files) = &cfg.files else { unreachable!() };
                                if !(out.write)(2, &format!("{}: {}: binary file matches\n", files.name, self.label), &mut out.result) {
                                    return Err(String::new());
                                }
                            }
                            return Ok(false);
                        }
                        out.piece(self.prefix(cfg, self.number, offset + a, ':').as_bytes())?;
                        let highlight = [(0, b - a)];
                        out.record(&line[a..b], if self.color { &highlight } else { &[] })?;
                        out.piece(&[self.delimiter])?;
                    }
                } else if display {
                    if pooled
                        && !(self.named
                            || cfg.line_number
                            || cfg.byte_offset
                            || out.line_buffered
                            || self.color)
                        && out.bytes.len() + line.len() < BUFFER
                    {
                        out.bytes.extend_from_slice(line);
                        out.bytes.push(self.delimiter);
                    } else {
                        out.piece(self.prefix(cfg, self.number, offset, ':').as_bytes())?;
                        out.record(line, if self.color { &spans } else { &[] })?;
                        out.piece(&[self.delimiter])?;
                    }
                }
            } else if self.after > 0 && !self.binary {
                if !cfg.only_matching {
                    out.piece(self.prefix(cfg, self.number, offset, '-').as_bytes())?;
                    out.record(line, if self.color { &spans } else { &[] })?;
                    out.piece(&[self.delimiter])?;
                }
                self.covered = self.number;
                self.after -= 1;
            } else if context && cfg.before_ctx > 0 {
                if self.before.len() == cfg.before_ctx {
                    self.before.pop_front();
                }
                self.before.push_back((
                    self.number,
                    offset,
                    line.to_vec(),
                    if self.color {
                        spans.clone()
                    } else {
                        Vec::new()
                    },
                ));
            }
            if self.count == limit && (self.binary || self.after == 0) {
                return Ok(false);
            }
        }
        if end || out.line_buffered || out.bytes.len() >= 8192 {
            out.flush()?;
        }
        Ok(true)
    }
}

pub(super) fn run(
    rx: ZeroRegex,
    fixed_patterns: Option<&[String]>,
    targets: Vec<String>,
    mut stdin: CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &crate::ExecutionBudget,
    cfg: &GrepConfig,
    line_buffered: bool,
    color: bool,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let SearchFiles::Grep(files) = &cfg.files else {
        unreachable!()
    };
    let mut out = Output {
        bytes: Vec::new(),
        write,
        result: ok_out(""),
        line_buffered: line_buffered || cfg.only_matching,
    };
    let mut failed = false;
    let mut selected = false;
    let mut group = false;
    let compressed = files.name == "zgrep";
    let mut input_remaining = budget.limits.max_input_bytes;
    let mut decoded_remaining = budget.limits.max_memory_bytes;
    let delimiter = if cfg.null_data { 0 } else { b'\n' };
    let binary_count = cfg.count_only && cfg.binary == RgBinary::Binary && !cfg.null_data;
    let is_delimiter = |b: u8| b == delimiter || binary_count && b == 0;
    let presence = !cfg.null_data
        && !cfg.invert
        && (cfg.quiet || cfg.files_with_matches || cfg.files_without_match);
    let presence_literal = rx
        .literal
        .as_deref()
        .and_then(|literal| std::str::from_utf8(literal).ok())
        .or(rx.ascii_folded_literal.as_deref())
        .filter(|s| !s.is_empty() && !s.contains('\n') && presence);
    for input in files.inputs(&targets, cwd, fs, budget) {
        let (label, path, explicit) = match input {
            SearchInput::Stdin => (
                if compressed && (cfg.files_with_matches || cfg.files_without_match) {
                    "-".to_owned()
                } else {
                    cfg.stdin_label
                        .as_deref()
                        .unwrap_or("(standard input)")
                        .to_owned()
                },
                None,
                true,
            ),
            SearchInput::File(name, path, explicit) => (
                if compressed && !(cfg.files_with_matches || cfg.files_without_match) {
                    cfg.stdin_label.clone().unwrap_or(name)
                } else {
                    name
                },
                Some(path),
                explicit,
            ),
            SearchInput::Error(e) => {
                failed = true;
                if !cfg.no_messages && !(out.write)(2, &e, &mut out.result) {
                    break;
                }
                continue;
            }
        };
        if compressed {
            group = false;
        }
        let named = !cfg.no_filename && (cfg.with_filename || targets.len() > 1 || !explicit);
        let mut records = Records {
            label: &label,
            named,
            delimiter,
            count: 0,
            binary: false,
            number: 0,
            number_width: if cfg.initial_tab && (cfg.line_number || cfg.byte_offset) {
                path.as_deref()
                    .filter(|_| !compressed)
                    .and_then(|path| super::super::operand_stat(fs, budget, path, true).ok())
                    .filter(|stat| stat.metadata.kind == VfsEntryKind::File)
                    .map_or(19, |stat| {
                        stat.metadata.size.saturating_add(1).to_string().len()
                    })
            } else {
                0
            },
            offset: 0,
            covered: 0,
            after: 0,
            before: VecDeque::new(),
            color,
        };
        let mut pending = Vec::new();
        let size = if cfg.max_count.is_some()
            || cfg.quiet
            || cfg.files_with_matches
            || cfg.files_without_match
        {
            1
        } else {
            128
        };
        let mut active = true;
        let mut batch_error = None;
        let mut scan = |chunk: &[u8]| {
            if cfg.max_count == Some(0) {
                return false;
            }
            // NULs classify the entire input chunk before early match selection.
            if !cfg.null_data && chunk.contains(&0) {
                if cfg.ignore_binary {
                    active = false;
                    return false;
                }
                if cfg.binary == RgBinary::Binary {
                    records.binary = true;
                }
            }
            // A nonempty literal without a newline cannot cross records. In
            // byte mode ASCII literals also match verbatim in invalid UTF-8.
            // A regex hit still needs record-local assertions and match ordering.
            // Only skip complete records when all required prefixes are absent.
            let skip_complete = presence
                && (if let Some(runs) = &rx.separated_runs {
                    runs.find(chunk, 0, true).is_none()
                } else {
                    rx.class_run
                        .as_ref()
                        .is_some_and(|r| r.first(chunk).is_none())
                        || !rx.required_literals.is_empty()
                            && std::str::from_utf8(chunk).is_ok_and(|s| {
                                let subject = rx.literal_subject(s);
                                !rx.required_literals.iter().any(|p| subject.contains(p))
                            })
                });
            if !records.binary
                && (skip_complete || presence_literal.is_some())
                && let Some(end) = chunk.iter().rposition(|&b| b == b'\n')
                && (presence_literal.is_some_and(str::is_ascii)
                    && !cfg.ignore_binary
                    && cfg.binary != RgBinary::Binary
                    && matches!(cfg.grep_input, GrepInput::Bytes)
                    || [pending.as_slice(), chunk]
                        .iter()
                        .all(|s| !s.contains(&0) && std::str::from_utf8(s).is_ok()))
            {
                let mut complete = &chunk[..end + 1];
                let mut hit = false;
                if !pending.is_empty() {
                    let first = complete.iter().position(|&b| b == b'\n').unwrap();
                    pending.extend_from_slice(&complete[..first]);
                    hit = rx.scan(&pending, false, |_, _, _| false);
                    pending.clear();
                    complete = &complete[first + 1..];
                }
                if hit || !skip_complete && rx.scan(complete, false, |_, _, _| false) {
                    records.count = 1;
                    selected = true;
                    active = false;
                    return false;
                }
                pending.extend_from_slice(&chunk[end + 1..]);
                return true;
            }
            let mut batch = Vec::new();
            let mut length = 0;
            let mut pooled = pending.is_empty();
            let mut parts = chunk.split_inclusive(|&b| is_delimiter(b)).peekable();
            while let Some(part) = parts.next() {
                let Some((_, line)) = part.split_last().filter(|(b, _)| is_delimiter(**b)) else {
                    pending.extend_from_slice(part);
                    break;
                };
                let row = if pending.is_empty() {
                    Cow::Borrowed(line)
                } else {
                    pending.extend_from_slice(line);
                    Cow::Owned(std::mem::take(&mut pending))
                };
                length += row.len();
                batch.push(row);
                let next = parts.peek().and_then(|p| {
                    p.split_last()
                        .filter(|(b, _)| is_delimiter(**b))
                        .map(|(_, line)| line)
                });
                if batch.len() == size
                    || length >= BUFFER
                    || next.is_none_or(|r| length + r.len() > BUFFER)
                {
                    match records.batch(
                        cfg,
                        &rx,
                        fixed_patterns,
                        budget,
                        &batch,
                        next.is_none(),
                        pooled,
                        &mut group,
                        &mut selected,
                        &mut out,
                    ) {
                        Ok(true) => {}
                        Ok(false) => {
                            active = false;
                            return false;
                        }
                        Err(e) => {
                            batch_error = Some(e);
                            return false;
                        }
                    }
                    batch.clear();
                    length = 0;
                    pooled = true;
                }
            }
            true
        };
        let read = if compressed {
            super::super::gzip_input::read(
                &mut stdin,
                path.as_deref().unwrap_or("-"),
                fs,
                budget,
                &mut input_remaining,
                &mut decoded_remaining,
                &mut scan,
            )
        } else if let Some(path) = path {
            (|| {
                if cfg.max_count == Some(0) {
                    return Ok(());
                }
                if path.is_empty() {
                    return Err("ENOENT: no such file or directory ''".into());
                }
                use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
                // Admit the retained file's size before its first content read.
                let options = FuseReadOptions {
                    resolution: budget.fuse_path_options(&path)?,
                    chunk_size: Some(BUFFER),
                    max_bytes: Some(budget.limits.max_input_bytes),
                    ..Default::default()
                };
                let stream = run_fuse_future(read_fuse_file_stream(fs, &stream_string_to_bytes(&path), &options))
                    .map_err(|error| super::super::coreutils::stream_file_error(
                        crate::commands::operand_read_error(budget, error), "readStream", &path,
                    ))?;
                let mut next = super::super::coreutils::record_reader(stream, budget, path, false)?;
                let mut bytes = Vec::new();
                loop {
                    next(&mut bytes)?;
                    if bytes.is_empty() || !scan(&bytes) {
                        return Ok(());
                    }
                }
            })()
        } else if cfg.max_count == Some(0) {
            Ok(())
        } else {
            stdin.read_stdin(&mut scan)
        };
        let mut error = batch_error.or_else(|| read.err());
        if active && error.is_none() && !pending.is_empty() {
            error = records
                .batch(
                    cfg,
                    &rx,
                    fixed_patterns,
                    budget,
                    &[Cow::Owned(pending)],
                    true,
                    false,
                    &mut group,
                    &mut selected,
                    &mut out,
                )
                .err();
        }
        if out.flush().is_err() {
            failed = true;
            break;
        }
        if let Some(e) = error {
            failed = true;
            if e.is_empty() {
                break;
            }
            if (compressed && cfg.max_count == Some(0) || !cfg.no_messages || e == INVALID)
                && !(out.write)(2, &format!("{}: {e}\n", files.name), &mut out.result)
            {
                break;
            }
            if e == INVALID {
                break;
            }
            if !(compressed && cfg.max_count == Some(0)) {
                continue;
            }
        }
        if cfg.quiet && !(compressed && (cfg.files_with_matches || cfg.files_without_match)) {
            if records.count != 0 && !compressed {
                out.result.exit_code = 0;
                return out.result;
            }
        } else if cfg.files_with_matches || cfg.files_without_match {
            if cfg.files_with_matches && records.count > 0
                || cfg.files_without_match && records.count == 0
            {
                let sep = if cfg.null_delim { '\0' } else { '\n' };
                if !(out.write)(1, &format!("{label}{sep}"), &mut out.result) {
                    failed = true;
                    break;
                }
            }
        } else if cfg.count_only && cfg.max_count != Some(0) {
            let mut s = String::new();
            if named {
                s.push_str(&label);
                s.push(if cfg.null_delim { '\0' } else { ':' });
            }
            let _ = write!(s, "{}{}", records.count, delimiter as char);
            if !(out.write)(1, &s, &mut out.result) {
                failed = true;
                break;
            }
        }
    }
    out.result.exit_code = if failed { 2 } else { i32::from(!selected) };
    out.result
}
