use crate::ExecutionBudget;
use super::{JVal, FuseFileSystem, jq_json::Parser};
use crate::vfs::ChunkReader;
use std::{borrow::Cow, cell::Cell, collections::VecDeque, fmt::Write, ops::Range, rc::Rc};

pub(super) type Publisher<'a> = dyn FnMut(u32, &str) -> bool + 'a;

#[derive(Default)]
pub(super) struct JqInputs<'a> {
    reader: Option<Values<'a>>,
    pub publish: Option<Box<Publisher<'a>>>,
    pub warnings: String,
    errors: VecDeque<Diagnostic>,
    pub remaining_output: usize,
    pub reads_input: bool,
    pub file_error: Option<String>,
}

struct Diagnostic {
    text: String,
    line: Option<(Range<usize>, Rc<Cell<Option<usize>>>)>,
}

impl JqInputs<'_> {
    pub fn file_input_failed(&self) -> bool {
        self.reader
            .as_ref()
            .is_some_and(|reader| reader.bytes.file_input_failed)
    }

    pub fn publish_staged(&mut self, fd: u32, text: &mut String) -> bool {
        if let Some(publish) = &mut self.publish
            && !text.is_empty()
        {
            let ok = publish(fd, text);
            text.clear();
            return ok;
        }
        true
    }

    pub fn report(&mut self, error: &str, null_input: bool) -> Result<(), std::fmt::Error> {
        let mut text = String::from("jq: error (at ");
        let mut pending = None;
        if let Some(v) = &mut self.reader
            && let Some(name) = &v.bytes.name
        {
            text.push_str(&diagnostic(name, usize::MAX));
            let b = &mut v.bytes;
            text.push(':');
            let start = text.len();
            let newline = if b.at == 0 {
                b.more_newlines == Some(true)
            } else {
                b.chunk[b.at - 1] != b'\n' && b.segment_newline
            };
            let line = b.line + usize::from(newline);
            write!(text, "{line}")?;
            if !null_input
                && !v.raw
                && !v.eof
                && !newline
                && b.at != 0
                && b.chunk[b.at - 1] != b'\n'
            {
                let observed = b.pending_line.get_or_insert_with(Rc::default).clone();
                pending = Some((start..text.len(), observed));
            }
        } else {
            text.push_str("<unknown>");
        }
        writeln!(text, "): {}", diagnostic(error, 1000))?;
        self.remaining_output = self
            .remaining_output
            .checked_sub(text.len())
            .ok_or(std::fmt::Error)?;
        self.errors.push_back(Diagnostic {
            text,
            line: pending,
        });
        Ok(())
    }

    pub fn flush_errors(
        &mut self,
        stderr: &mut String,
        force: bool,
    ) -> Result<(), std::fmt::Error> {
        while let Some(error) = self.errors.front() {
            if let Some((range, observed)) = &error.line
                && let Some(n) = observed.get()
            {
                let old = stderr.len();
                stderr.push_str(&error.text[..range.start]);
                write!(stderr, "{n}")?;
                stderr.push_str(&error.text[range.end..]);
                let extra = stderr.len() - old - error.text.len();
                self.remaining_output = self
                    .remaining_output
                    .checked_sub(extra)
                    .ok_or(std::fmt::Error)?;
            } else if !force && error.line.is_some() {
                break;
            } else {
                stderr.push_str(&error.text);
            }
            self.errors.pop_front();
        }
        Ok(())
    }

    pub fn next(&mut self) -> Result<Option<JVal>, (i32, String)> {
        let Some(values) = &mut self.reader else {
            return Ok(None);
        };
        let result = values.pull(
            &mut self.warnings,
            &mut self.remaining_output,
            &mut self.publish,
        );
        if result.is_err() {
            values.done = true;
        }
        match result {
            Err((2, e)) => {
                self.file_error = Some(e.clone());
                Err((2, e))
            }
            r => r,
        }
    }
}

pub(super) enum Source<'a> {
    ShellJson(Option<&'a str>),
    Stream(Option<ChunkReader<'a>>),
    Json(Option<&'a str>),
    Xml(Option<super::super::CommandInput<'a>>, std::collections::BTreeSet<String>, usize),
}

struct Bytes<'a> {
    files: std::vec::IntoIter<String>,
    remaining: usize,
    raw: bool,
    file_input_failed: bool,
    stdin: Source<'a>,
    cwd: &'a str,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    chunk: Cow<'a, [u8]>,
    reader: Option<ChunkReader<'a>>,
    xml_items: Option<super::xml::Items<'a>>,
    pending_line: Option<Rc<Cell<Option<usize>>>>,
    at: usize,
    name: Option<String>,
    line: usize,
    more_newlines: Option<bool>,
    segment_end: usize,
    segment_newline: bool,
    nul_prefix: Option<std::vec::IntoIter<u8>>,
}

// A raw value may join file tails, but each file decodes its own bytes.
fn input_file<'a>(
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    path: String,
    shell_text: bool,
    raw: bool,
) -> Result<ChunkReader<'a>, String> {
    let opened = crate::commands::coreutils::open_record_input(&path, "/", fs, budget, false, 65536);
    let read_error = move |e| {
        let e = super::super::coreutils::stream_file_error(e, "readStream", &path);
        if shell_text {
            crate::vfs::host_text(&e).into_owned()
        } else {
            e
        }
    };
    let mut next = opened.map_err(&read_error)?;
    let next: ChunkReader = Box::new(move |chunk| next(chunk).map_err(&read_error));
    Ok(if raw { raw_lines(next, budget) } else { next })
}

// Decode a raw line as one byte sequence even when UTF-8 straddles input chunks.
fn raw_lines<'a>(mut next: ChunkReader<'a>, budget: &'a ExecutionBudget) -> ChunkReader<'a> {
    let mut chunk = Vec::new();
    let mut at = 0;
    let mut eof = false;
    let limit = budget.limits.max_memory_bytes;
    Box::new(move |line| {
        line.clear();
        while !eof {
            if at == chunk.len() {
                next(&mut chunk)?;
                at = 0;
                if chunk.is_empty() {
                    eof = true;
                    break;
                }
            }
            let rest = &chunk[at..];
            let newline = rest.iter().position(|b| *b == b'\n');
            let count = newline.map_or(rest.len(), |n| n + 1);
            if count > limit.saturating_sub(line.len()) {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", limit)));
            }
            line.extend_from_slice(&rest[..count]);
            at += count;
            if newline.is_some() {
                break;
            }
        }
        Ok(())
    })
}

impl Bytes<'_> {
    fn advance(&mut self, b: u8) {
        if self.at == self.segment_end {
            // jq scans at most 16 KiB of the physical chunk before emitting a value.
            let end = self.chunk.len().min(self.at.saturating_add(16384));
            let newline = self.chunk[self.at..end].iter().position(|&c| c == b'\n');
            self.segment_end = newline.map_or(end, |n| self.at + n + 1);
            self.segment_newline = newline.is_some();
            if self.segment_newline
                && let Some(line) = self.pending_line.take()
            {
                line.set(Some(self.line + 1));
            }
        }
        self.at += 1;
        if b == b'\n' {
            self.line += 1;
            self.more_newlines = None;
        }
    }
    fn has_newline(&mut self) -> bool {
        *self
            .more_newlines
            .get_or_insert_with(|| self.chunk[self.at..].contains(&b'\n'))
    }

    fn next_json_byte(
        &mut self,
        warnings: &mut String,
        remaining: &mut usize,
        publish: &mut Option<Box<Publisher<'_>>>,
    ) -> Result<Option<u8>, (i32, String)> {
        if let Some(prefix) = &mut self.nul_prefix {
            if let Some(b) = prefix.next() {
                return Ok(Some(b));
            }
            self.nul_prefix = None;
        }
        let Some(b) = self.peek(warnings, remaining, publish)? else {
            return Ok(None);
        };
        if b == 0 && !self.has_newline() {
            // jq ignores an unterminated NUL suffix. Later operands may
            // terminate it, so only retain the prefix that might need replay.
            let mut prefix = Some(Vec::new());
            let limit = self.budget.limits.max_memory_bytes;
            loop {
                let rest = &self.chunk[self.at..];
                self.at = self.chunk.len();
                if self.files.len() == 0 && self.reader.is_none() {
                    return Ok(None);
                }
                if let Some(saved) = &mut prefix {
                    if rest.len() <= limit.saturating_sub(saved.len()) {
                        saved.extend_from_slice(rest);
                    } else if self.reader.is_some() {
                        return Err((5, self.budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", limit))));
                    } else {
                        prefix = None;
                    }
                }
                if self.peek(warnings, remaining, publish)?.is_none() {
                    return Ok(None);
                }
                if self.has_newline() {
                    let mut saved = prefix
                        .ok_or_else(|| (5, self.budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", limit))))?
                        .into_iter();
                    let first = saved.next();
                    self.nul_prefix = Some(saved);
                    return Ok(first);
                }
            }
        }
        self.advance(b);
        Ok(Some(b))
    }

    fn peek(
        &mut self,
        warnings: &mut String,
        remaining: &mut usize,
        publish: &mut Option<Box<Publisher<'_>>>,
    ) -> Result<Option<u8>, (i32, String)> {
        while self.at == self.chunk.len() {
            if let Some(items) = &mut self.xml_items {
                let Source::Xml(_, force_list, _) = &self.stdin else {
                    unreachable!()
                };
                let value = items
                    .next(&mut self.remaining, self.budget, force_list)
                    .map_err(|e| {
                        let code =
                            if e.starts_with("Invalid XML:") || e.starts_with("XML input must be valid ") {
                                1
                            } else if e.starts_with("Execution aborted:") {
                                5
                            } else {
                                2
                            };
                        (code, e)
                    })?;
                self.at = 0;
                self.more_newlines = None;
                self.segment_end = 0;
                self.segment_newline = false;
                if let Some(json) = value {
                    self.chunk = Cow::Owned(json.into_bytes());
                    break;
                }
                self.xml_items = None;
                self.chunk = Cow::Borrowed(&[]);
            }
            if let Some(next) = &mut self.reader {
                next(self.chunk.to_mut()).map_err(|e| (2, e))?;
                self.at = 0;
                self.more_newlines = None;
                self.segment_end = 0;
                self.segment_newline = false;
                if !self.chunk.is_empty() {
                    break;
                }
                self.reader = None;
                self.pending_line = None;
            }
            let Some(path) = self.files.next() else {
                return Ok(None);
            };
            if path == "-"
                && (matches!(self.stdin, Source::Xml(None, ..))
                    || self.raw && matches!(self.stdin, Source::Stream(None)))
            {
                continue;
            }
            let shell_text = !matches!(self.stdin, Source::Json(_));
            self.name = Some(if path == "-" {
                "<stdin>".into()
            } else {
                if shell_text {
                    crate::vfs::host_text(&path).into_owned()
                } else {
                    path.clone()
                }
            });
            self.at = 0;
            self.line = 0;
            self.pending_line = None;
            self.segment_end = 0;
            self.segment_newline = false;
            self.chunk = Cow::Borrowed(&[]);
            self.chunk = match &mut self.stdin {
                Source::Xml(input, force_list, depth) => {
                    if *depth > 0 {
                        let read = if path == "-" {
                            let mut input = input.take();
                            Box::new(move |chunk: &mut Vec<u8>| {
                                chunk.clear();
                                if let Some(input) = &mut input { input.next_stdin_chunk(chunk)?; }
                                Ok(())
                            }) as ChunkReader
                        } else {
                            let full = crate::vfs::path::absolute_operand(self.cwd, &path);
                            input_file(self.fs, self.budget, full, true, false).map_err(|e| (2, e))?
                        };
                        self.xml_items = Some(super::xml::Items::new(read, *depth));
                        continue;
                    }
                    let full =
                        (path != "-").then(|| crate::vfs::path::absolute_operand(self.cwd, &path));
                    let parser = super::xml::Parser::new(Some("UTF-8"), None, true);
                    let dom = match super::read_xml_operand(
                        self.fs, self.budget,
                        full.as_deref().map(|p| (p, usize::MAX)),
                        input,
                        &mut self.remaining,
                        parser, false,
                    ) {
                        Ok(dom) => dom,
                        Err((2, error)) if full.is_some() => {
                            let error = crate::vfs::host_text(&error).into_owned();
                            let Some((code, reason)) = error.split_once(": ") else {
                                return Err((2, error));
                            };
                            if code == "EPIPE"
                                || !code.starts_with('E')
                                || !code.bytes().all(|b| b.is_ascii_uppercase())
                            {
                                return Err((2, error));
                            }
                            self.file_input_failed = true;
                            let reason = if code == "ELOOP" {
                                "too many symbolic links encountered"
                            } else {
                                reason.split_once(", ").map_or(reason, |(reason, _)| reason)
                            };
                            let mut chars = reason.chars();
                            let first = chars
                                .next()
                                .map_or_else(String::new, |c| c.to_uppercase().collect());
                            let mut sink = super::json_format::LimitedText {
                                text: warnings,
                                remaining,
                            };
                            writeln!(
                                sink,
                                "jq: error: Could not open file {}: {first}{}",
                                diagnostic(&crate::vfs::host_text(&path), usize::MAX),
                                chars.as_str()
                            )
                            .map_err(|_| {
                                (5, self.budget.record_exceeded(crate::ShellLimits::limit_error(
                                    "maxOutputBytes",
                                    self.budget.limits.max_output_bytes,
                                )))
                            })?;
                            if let Some(write) = publish {
                                let ok = write(2, warnings);
                                warnings.clear();
                                if !ok {
                                    return Err((2, String::new()));
                                }
                            }
                            continue;
                        }
                        Err((code, msg)) => {
                            return Err((code, if code == 2 {
                                crate::vfs::host_text(&msg).into_owned()
                            } else {
                                msg
                            }));
                        }
                    };
                    let mut json = super::xml::to_json(&dom.nodes, false, force_list);
                    json.push('\n');
                    Cow::Owned(json.into_bytes())
                }
                Source::Stream(input) if path == "-" => {
                    if let Some(next) = input.take() {
                        self.reader = Some(if self.raw {
                            raw_lines(next, self.budget)
                        } else {
                            next
                        });
                    }
                    continue;
                }
                Source::Json(input) if path == "-" => {
                    Cow::Borrowed(input.take().unwrap_or_default().as_bytes())
                }
                Source::ShellJson(input) if path == "-" => {
                    let text = input.take().unwrap_or_default();
                    if text.contains(crate::vfs::is_stream_byte) {
                        Cow::Owned(crate::vfs::stream_string_to_bytes(text))
                    } else {
                        Cow::Borrowed(text.as_bytes())
                    }
                }
                Source::Json(_) | Source::ShellJson(_) | Source::Stream(_) => {
                    let full = crate::vfs::path::absolute_operand(self.cwd, &path);
                    self.reader = Some(
                        input_file(self.fs, self.budget, full, shell_text, self.raw).map_err(|e| (2, e))?,
                    );
                    continue;
                }
            };
            self.more_newlines = None;
        }
        Ok(Some(self.chunk[self.at]))
    }
}

struct Values<'a> {
    bytes: Bytes<'a>,
    raw: bool,
    slurp: bool,
    sequence: bool,
    parser: Parser,
    stream_errors: bool,
    stream: bool,
    failed: bool,
    line: usize,
    column: usize,
    eof: bool,
    done: bool,
}

impl Values<'_> {
    fn value(
        &mut self,
        warnings: &mut String,
        remaining: &mut usize,
        publish: &mut Option<Box<Publisher<'_>>>,
    ) -> Result<Option<JVal>, (i32, String)> {
        if self.raw {
            let mut line = String::new();
            let limit = self.bytes.budget.limits.max_memory_bytes;
            while self.bytes.peek(warnings, remaining, publish)?.is_some() {
                let b = &mut self.bytes;
                let rest = &b.chunk[b.at..];
                let newline = if b.reader.is_some() {
                    rest.ends_with(b"\n").then(|| rest.len() - 1)
                } else {
                    rest.iter().position(|&byte| byte == b'\n')
                };
                let end = newline.map_or(rest.len(), |n| n + usize::from(self.slurp));
                let mut text = &rest[..end];
                // The raw reader decodes each line or file tail in 64 KiB
                // blocks, carrying a possible code point into the next block.
                while text.len() > 65536 {
                    let mut lead = 65536;
                    while lead > 65533 && text[lead] & 0xc0 == 0x80 {
                        lead -= 1;
                    }
                    let n = if lead + super::jq_json::utf8_width(text[lead]) > 65536 {
                        lead
                    } else {
                        65536
                    };
                    super::jq_json::push_utf8(&mut line, &text[..n]);
                    if line.len() > limit {
                        return Err((5, b.budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", limit))));
                    }
                    text = &text[n..];
                }
                super::jq_json::push_utf8(&mut line, text);
                if line.len() > limit {
                    return Err((5, b.budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", limit))));
                }
                b.at += newline.map_or(rest.len(), |n| n + 1);
                if newline.is_some() {
                    b.line += 1;
                    b.more_newlines = None;
                    if !self.slurp {
                        break;
                    }
                }
            }
            return Ok(Some(JVal::Str(line)));
        }

        loop {
            if let Some(event) = self.parser.events.pop_front() {
                return Ok(Some(event));
            }
            if self.eof {
                return Ok(None);
            }
            let byte = self.bytes.next_json_byte(warnings, remaining, publish)?;
            let separator = self.sequence && byte == Some(0x1e);
            if let Some(b) = byte {
                if b == b'\n' {
                    self.line += 1;
                    self.column = 0;
                } else {
                    self.column += 1;
                }
            } else {
                self.eof = true;
            }
            let mut reported = None;
            if !self.failed {
                let parsed = match byte {
                    Some(b) if !separator => self.parser.feed(b),
                    _ => self.parser.finish(self.sequence, self.eof),
                };
                if let Err(detail) = parsed {
                    self.parser.events.clear();
                    let (line, column) = if detail.starts_with("Potentially truncated")
                        || detail == "Truncated value"
                    {
                        (self.line, self.column)
                    } else {
                        (self.parser.line, self.parser.column)
                    };
                    let message = if detail == "Malformed BOM" {
                        detail.into()
                    } else {
                        format!("{detail} at line {line}, column {column}")
                    };
                    if self.stream_errors {
                        reported = Some(JVal::Array(vec![
                            JVal::Str(message),
                            JVal::Array(self.parser.path()),
                        ]));
                    } else if self.sequence {
                        let suffix = if separator || self.eof {
                            ""
                        } else {
                            " (need RS to resync)"
                        };
                        use std::fmt::Write;
                        let mut sink = super::json_format::LimitedText {
                            text: warnings,
                            remaining,
                        };
                        writeln!(sink, "jq: ignoring parse error: {message}{suffix}").map_err(
                            |_| {
                                let budget = self.bytes.budget;
                                (
                                    5,
                                    budget.record_exceeded(crate::ShellLimits::limit_error(
                                        "maxOutputBytes",
                                        budget.limits.max_output_bytes,
                                    )),
                                )
                            },
                        )?;
                        if let Some(write) = publish {
                            let ok = write(2, warnings);
                            warnings.clear();
                            if !ok {
                                return Err((2, String::new()));
                            }
                        }
                    } else {
                        return Err((5, format!("parse error: {message}")));
                    }
                    self.failed = true;
                }
            }
            if separator || (!self.sequence && self.failed && byte == Some(b'\n')) {
                let events = std::mem::take(&mut self.parser.events);
                let yq = self.parser.yq;
                self.parser = Parser::new(self.stream, self.line, self.column);
                self.parser.yq = yq;
                self.parser.events = events;
                self.failed = false;
            }
            if reported.is_some() {
                return Ok(reported);
            }
        }
    }
    fn pull(
        &mut self,
        warnings: &mut String,
        remaining: &mut usize,
        publish: &mut Option<Box<Publisher<'_>>>,
    ) -> Result<Option<JVal>, (i32, String)> {
        if self.done {
            return Ok(None);
        }
        if self.slurp {
            self.done = true;
            if self.raw {
                return self.value(warnings, remaining, publish);
            }
            let mut all = Vec::new();
            while let Some(v) = self.value(warnings, remaining, publish)? {
                all.push(v);
            }
            return Ok(Some(JVal::Array(all)));
        }
        if self.raw && self.bytes.peek(warnings, remaining, publish)?.is_none() {
            return Ok(None);
        }
        self.value(warnings, remaining, publish)
    }
}

pub(super) fn files<'a>(
    mut files: Vec<String>,
    stdin: Source<'a>,
    cwd: &'a str,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    raw: bool,
    slurp: bool,
    sequence: bool,
    stream: bool,
    stream_errors: bool,
    yq: bool,
) -> JqInputs<'a> {
    if files.is_empty() {
        files.push("-".into());
    }
    // yq consumes the JSON internally before formatting its own output.
    let remaining_output = if matches!(&stdin, Source::Json(_)) {
        usize::MAX
    } else {
        budget.remaining_output_bytes()
    };
    let mut parser = Parser::new(stream, 1, 0);
    parser.yq = yq;
    let values = Values {
        bytes: Bytes {
            files: files.into_iter(),
            remaining: budget.limits.max_input_bytes,
            raw,
            file_input_failed: false,
            stdin,
            cwd,
            fs,
            budget,
            chunk: Cow::Borrowed(&[]),
            reader: None,
            xml_items: None,
            pending_line: None,
            at: 0,
            name: None,
            line: 0,
            more_newlines: None,
            segment_end: 0,
            segment_newline: false,
            nul_prefix: None,
        },
        raw,
        slurp,
        sequence,
        parser,
        stream_errors,
        stream,
        failed: sequence,
        line: 1,
        column: 0,
        eof: false,
        done: false,
    };
    JqInputs {
        publish: None,
        reader: Some(values),
        file_error: None,
        warnings: String::new(),
        errors: VecDeque::new(),
        remaining_output,
        reads_input: false,
    }
}

pub(super) fn diagnostic(text: &str, max_units: usize) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    let mut units = 0;
    for c in text.chars() {
        if units == max_units {
            break;
        }
        units += c.len_utf16();
        if units > max_units {
            out.push(char::REPLACEMENT_CHARACTER);
            break;
        }
        match c {
            '\x08' => out.push_str("\\b"),
            '\x0b' => out.push_str("\\v"),
            '\x0c' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\n' | '\t' => out.push(c),
            c if c.is_control() => {
                for b in c.encode_utf8(&mut [0; 4]).bytes() {
                    write!(out, "\\{b:03o}").unwrap();
                }
            }
            c => out.push(c),
        }
    }
    out
}
