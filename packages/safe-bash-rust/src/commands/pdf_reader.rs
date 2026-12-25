// Classic cross-reference tables and page content streams (PDF 32000-1, sections 7 and 9).
use super::{PdfDoc, PdfPage};
use std::collections::{BTreeMap, BTreeSet};

#[path = "pdf_attachments.rs"]
pub(super) mod attachments;
#[path = "pdf_rewrite.rs"]
mod pdf_rewrite;
#[path = "pdf_rotation.rs"]
mod pdf_rotation;
pub(super) use pdf_rewrite::{Layer, PageEdits, empty_pdf, rewrite, validate_page_ranges};
pub(super) use pdf_rotation::{Rotation, pdftk_selection, rotations, visit_range};
#[path = "pdf_json_input.rs"]
mod pdf_json_input;
pub(super) use pdf_json_input::JsonDocument;
#[path = "pdf_copy.rs"]
mod pdf_copy;
pub(super) use pdf_copy::{
    CairoPdfLayout, ImageRead, NativeImage, PageOutput, PageSource, RasterBackend, RasterOptions,
    TextOptions,
};

#[path = "pdf_pptx.rs"]
mod pdf_pptx;


#[path = "pdf_docx.rs"]
mod pdf_docx;
pub(super) use pdf_docx::render_docx;

#[path = "pdf_office.rs"]
mod pdf_office;
pub(super) use pdf_office::render_office;
#[path = "pdf_image.rs"]
mod pdf_image;
#[path = "pdf_document.rs"]
mod pdf_document;
pub(super) use pdf_document::{render_document, render_slides};

#[path = "pdf_svg.rs"]
mod pdf_svg;
pub(super) use pdf_svg::render_svg;

#[path = "pdf_fields.rs"]
mod pdf_fields;
#[path = "pdf_fill.rs"]
mod pdf_fill;
#[path = "pdf_form_font.rs"]
mod pdf_form_font;
#[path = "pdf_form_appearance.rs"]
mod pdf_form_appearance;
#[path = "pdf_form_data.rs"]
mod pdf_form_data;
pub(super) use pdf_fields::report as field_report;

#[path = "pdf_update.rs"]
mod pdf_update;
pub(super) use pdf_update::Updates;

#[path = "pdf_render.rs"]
mod pdf_render;
pub(in crate::commands) use pdf_render::image_pdf;
pub(super) use pdf_render::render_html;

#[path = "pdf_filters.rs"]
mod pdf_filters;

#[path = "pdf_string.rs"]
mod pdf_string;

#[path = "pdf_encrypt.rs"]
mod pdf_encrypt;
pub(super) use pdf_encrypt::{PreservedEncryption, encrypt_document};

#[path = "pdf_security.rs"]
mod pdf_security;
pub(super) use pdf_security::{PASSWORD, UNSUPPORTED, qpdf_password_report};
use std::borrow::Cow;
type Dict<'a> = Vec<(Cow<'a, [u8]>, Value<'a>)>;

type ObjectId = (usize, usize);

/// Retain one operand identity and admit read buffers and collection capacity
/// before asking the provider or allocator for them.
pub(super) fn collect_operand(
    fs: &dyn crate::vfs::fuse::FuseFileSystem,
    budget: &crate::ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
    path: &str,
) -> Result<Vec<u8>, String> {
    use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
    let options = FuseReadOptions {
        resolution: budget.fuse_path_options(path)?,
        max_bytes: Some(budget.limits.max_input_bytes),
        chunk_size: Some(65536),
        ..Default::default()
    };
    let mut stream = run_fuse_future(read_fuse_file_stream(fs, &crate::vfs::stream_string_to_bytes(path), &options))
        .map_err(|error| crate::commands::operand_read_error(budget, error))?;
    stream.limit_to_open_size();
    let size = if stream.stat().metadata.mode & 0o170000 == 0o100000 {
        Some(stream.stat().metadata.size)
    } else { None };
    // Drop the Vec before its admission on every error path.
    let mut capacity_charge = memory.reserve_temporary(0)?;
    let mut output = Vec::new();
    loop {
        // Grow the read window with the existing collection capacity. This
        // preserves its doubling sequence even when the provider returns short
        // reads, so batching cannot inflate a later low-memory growth peak.
        let mut chunk_size = output.capacity().clamp(4096, 65536);
        let request = loop {
            let request = size.map_or(chunk_size, |size| size.saturating_sub(output.len() as u64).min(chunk_size as u64) as usize);
            let needed = output.len().saturating_add(request);
            let growth = if needed > output.capacity() {
                needed.max(output.capacity().saturating_mul(2))
            } else { 0 };
            // Keep the original 4 KiB path available at tight allowances. The
            // old capacity is already charged; include both new allocations.
            if chunk_size == 4096 || request.saturating_add(growth) <= memory.remaining_bytes() {
                break request;
            }
            chunk_size = (chunk_size / 2).max(4096);
        };
        let _chunk_charge = memory.reserve_temporary(request)?;
        let Some(chunk) = stream.next_bounded(chunk_size) else { break; };
        let chunk = chunk.map_err(|error| crate::commands::operand_read_error(budget, error))?;
        let needed = output.len().checked_add(chunk.len()).ok_or(WORKING_MEMORY_LIMIT)?;
        if needed > output.capacity() {
            let capacity = needed.max(output.capacity().saturating_mul(2));
            // Reallocation may keep both buffers alive until it completes.
            let next_capacity_charge = memory.reserve_temporary(capacity)?;
            output.try_reserve_exact(capacity - output.len()).map_err(|_| WORKING_MEMORY_LIMIT)?;
            capacity_charge = next_capacity_charge;
        }
        output.extend_from_slice(&chunk);
    }
    // Transfer the final capacity to the existing operation owner. Callers may
    // move the returned Vec into other PDF structures sharing this scope.
    std::mem::forget(capacity_charge);
    Ok(output)
}

pub(super) fn collect_stdin(
    stdin: &mut crate::commands::CommandInput<'_>,
    budget: &crate::ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
) -> Result<Vec<u8>, String> {
    budget.check_cancelled()?;
    if let Some(source) = stdin.file {
        source.admit_bounded_read()?;
        // The retained stdin reader and collector coexist until each
        // bounded read finishes. Reserve before pulling any bytes.
        let _scratch = memory.reserve_temporary(65536usize.saturating_add(stdin.text.len().saturating_mul(4)))?;
        let mut bytes = Vec::new();
        loop {
            let mut eof = false;
            source.read(stdin.text, 4096, |chunk, end| {
                eof = end;
                let needed = bytes.len().saturating_add(chunk.len());
                if needed > bytes.capacity() {
                    let capacity = needed.max(bytes.capacity().saturating_mul(2));
                    memory.reserve(capacity)?;
                    bytes.try_reserve_exact(capacity - bytes.len()).map_err(|_| WORKING_MEMORY_LIMIT)?;
                }
                bytes.extend_from_slice(chunk);
                Ok((true, chunk.len()))
            })?;
            if eof { break; }
        }
        Ok(bytes)
    } else {
        let size = crate::vfs::stream_byte_len(stdin.text);
        if size > budget.limits.max_input_bytes {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", budget.limits.max_input_bytes)));
        }
        memory.reserve(size)?;
        Ok(crate::vfs::stream_string_to_bytes(stdin.text))
    }
}

#[derive(Clone)]
enum Value<'a> {
    Word(Cow<'a, [u8]>),
    String { bytes: Vec<u8>, hex: bool },
    Ref(ObjectId),
    Array(Vec<Value<'a>>),
    Dict(Dict<'a>),
}

impl<'a> Value<'a> {
    fn allocation_bytes(&self) -> usize {
        let content = match self {
            Self::Word(bytes) => bytes.len().saturating_mul(8),
            Self::String { bytes, .. } => bytes.len().saturating_mul(16),
            Self::Ref(_) => 64,
            Self::Array(items) => items.iter().fold(0usize, |size, item| size.saturating_add(item.allocation_bytes())),
            Self::Dict(entries) => entries.iter().fold(0usize, |size, (key, value)| size.saturating_add(key.len().saturating_mul(8)).saturating_add(value.allocation_bytes())),
        };
        content.saturating_add(256)
    }

    fn into_owned(self) -> Value<'static> {
        match self {
            Self::Word(w) => Value::Word(Cow::Owned(w.into_owned())),
            Self::String { bytes, hex } => Value::String { bytes, hex },
            Self::Ref(r) => Value::Ref(r),
            Self::Array(a) => Value::Array(a.into_iter().map(Value::into_owned).collect()),
            Self::Dict(d) => Value::Dict(
                d.into_iter()
                    .map(|(k, v)| (Cow::Owned(k.into_owned()), v.into_owned()))
                    .collect(),
            ),
        }
    }

    fn get(&self, key: &[u8]) -> Option<&Self> {
        match self {
            Self::Dict(d) => d.iter().rev().find(|(k, _)| *k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    fn set_stream_length(&mut self, length: usize) -> Option<()> {
        let Self::Dict(entries) = self else {
            return None;
        };
        let mut found = false;
        entries.retain_mut(|(key, value)| {
            if key.as_ref() != b"Length" {
                return true;
            }
            if found {
                return false;
            }
            *value = Self::Word(length.to_string().into_bytes().into());
            found = true;
            true
        });
        if !found {
            entries.push((
                b"Length".into(),
                Self::Word(length.to_string().into_bytes().into()),
            ));
        }
        Some(())
    }

    fn word(&self) -> Option<&[u8]> {
        match self {
            Self::Word(w) => Some(w),
            _ => None,
        }
    }
    fn number(&self) -> Option<f64> {
        std::str::from_utf8(self.word()?).ok()?.parse().ok()
    }
    fn poppler_number(&self) -> Option<f64> {
        let token = std::str::from_utf8(self.word()?).ok()?;
        let Some((whole, fraction)) = token.split_once('.') else {
            return token.parse().ok();
        };
        let digits = whole.strip_prefix(['+', '-']).unwrap_or(whole);
        if !digits
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
        {
            return token.parse().ok();
        }
        let mut number = if digits.is_empty() && !fraction.is_empty() {
            0.
        } else {
            digits.parse::<f64>().ok()?
        };
        // Poppler adds each decimal digit in sequence. Even one ulp can
        // change which side of a fixed-point pixel boundary the value lands on.
        let mut place = 0.1;
        for digit in fraction.bytes() {
            number += f64::from(digit - b'0') * place;
            place *= 0.1;
        }
        Some(if whole.starts_with('-') {
            -number
        } else {
            number
        })
    }
    fn rectangle(&self, number: fn(&Self) -> Option<f64>) -> Option<[f64; 4]> {
        let Self::Array(items) = self else {
            return None;
        };
        let [x0, y0, x1, y1] = items.as_slice() else {
            return None;
        };
        let rect = [number(x0)?, number(y0)?, number(x1)?, number(y1)?];
        rect.iter().all(|v| v.is_finite()).then_some(rect)
    }
    fn reference(&self) -> Option<ObjectId> {
        match self {
            Self::Ref(r) => Some(*r),
            _ => None,
        }
    }
}

fn uint(s: &[u8]) -> Option<usize> {
    std::str::from_utf8(s).ok()?.parse().ok()
}

pub(super) const TOKEN_LIMIT: &str = "PDF parser token limit exceeded";
pub(super) type Memory = Option<std::sync::Arc<crate::budget::alloc::AllocationScope>>;
pub(super) const WORKING_MEMORY_LIMIT: &str = "PDF working-memory byte limit exceeded";
pub(super) const DECODED_BYTE_LIMIT: &str = "PDF decoded byte limit exceeded";

#[derive(Clone)]
struct Tokens {
    memory: Memory,
    remaining: usize,
    exceeded: bool,
}

impl Tokens {
    fn new(remaining: usize) -> Self {
        Self { remaining, exceeded: false, memory: None }
    }

    fn reserve(&self, bytes: usize) -> Option<()> {
        if let Some(memory) = &self.memory { memory.reserve(bytes).ok()?; }
        Some(())
    }

    fn consume(&mut self, count: usize) -> Option<()> {
        match self.remaining.checked_sub(count) {
            Some(remaining) if !self.exceeded => {
                self.reserve(count.checked_mul(256)?)?;
                self.remaining = remaining;
                Some(())
            }
            _ => {
                self.exceeded = true;
                None
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn skip(&mut self) {
        loop {
            self.0 = self.0.trim_ascii_start();
            if !self.0.starts_with(b"%") {
                break;
            }
            self.0 = self
                .0
                .iter()
                .position(|&b| matches!(b, b'\r' | b'\n'))
                .map_or(&[], |end| &self.0[end..]);
        }
    }

    // A bad length can point anywhere in binary data. Probe only the fixed
    // keyword and charge skipped comments and whitespace against the scan budget.
    fn keyword(&mut self, word: &[u8], budget: &mut usize) -> Option<bool> {
        let whitespace = |b| matches!(b, 0 | 9 | 10 | 12 | 13 | 32);
        let mut comment = false;
        while let Some((&b, rest)) = self.0.split_first() {
            if !comment && b != b'%' && !whitespace(b) {
                break;
            }
            *budget = budget.checked_sub(1)?;
            comment = (comment || b == b'%') && !matches!(b, b'\n' | b'\r');
            self.0 = rest;
        }
        Some(
            self.eat(word)
                && self
                    .0
                    .first()
                    .is_none_or(|&b| whitespace(b) || b"()<>[]{}/%".contains(&b)),
        )
    }

    fn eat(&mut self, token: &[u8]) -> bool {
        if let Some(rest) = self.0.strip_prefix(token) {
            self.0 = rest;
            return true;
        }
        false
    }

    fn word(&mut self) -> Option<&'a [u8]> {
        self.skip();
        let start = usize::from(self.0.starts_with(b"/"));
        let end = start
            + self.0[start..]
                .iter()
                .position(|&b| b.is_ascii_whitespace() || b"()<>[]{}/%".contains(&b))
                .unwrap_or(self.0.len() - start);
        if end == 0 {
            return None;
        }
        let (word, rest) = self.0.split_at(end);
        self.0 = rest;
        Some(word)
    }

    fn object_header(&mut self) -> Option<ObjectId> {
        let id = (uint(self.word()?)?, uint(self.word()?)?);
        (self.word()? == b"obj").then_some(id)
    }

    fn byte(&mut self) -> Option<u8> {
        let (&b, rest) = self.0.split_first()?;
        self.0 = rest;
        Some(b)
    }

    fn value(&mut self, depth: usize, tokens: &mut Tokens, preserve_hex: bool) -> Option<Value<'a>> {
        tokens.consume(1)?;
        if depth > 64 {
            return None;
        }
        self.skip();
        if self.eat(b"<<") {
            let mut dict = Vec::new();
            loop {
                self.skip();
                if self.eat(b">>") {
                    return Some(Value::Dict(dict));
                }
                let key = self.word()?.strip_prefix(b"/")?;
                dict.push((key.into(), self.value(depth + 1, tokens, preserve_hex)?));
            }
        }
        if self.eat(b"[") {
            let mut arr = Vec::new();
            loop {
                self.skip();
                if self.eat(b"]") {
                    return Some(Value::Array(arr));
                }
                arr.push(self.value(depth + 1, tokens, preserve_hex)?);
            }
        }
        if self.eat(b"(") {
            let mut bytes = Vec::new();
            let mut level = 1;
            loop {
                let mut b = self.byte()?;
                match b {
                    b'(' => level += 1,
                    b')' => {
                        level -= 1;
                        if level == 0 {
                            return Some(Value::String { bytes, hex: false });
                        }
                    }
                    b'\\' => {
                        b = match self.byte()? {
                            b'n' => b'\n',
                            b'r' => b'\r',
                            b'b' => 8,
                            b't' => b'\t',
                            b'f' => 12,
                            b'\r' => {
                                self.eat(b"\n");
                                continue;
                            }
                            b'\n' => continue,
                            digit @ b'0'..=b'7' => {
                                let mut n = digit - b'0';
                                for _ in 0..2 {
                                    if !matches!(self.0.first(), Some(b'0'..=b'7')) {
                                        break;
                                    }
                                    n = n.wrapping_mul(8) + (self.byte()? - b'0');
                                }
                                n
                            }
                            other => other,
                        };
                    }
                    b'\r' => {
                        self.eat(b"\n");
                        b = b'\n';
                    }
                    _ => {}
                }
                if bytes.len() == bytes.capacity() { tokens.reserve(bytes.capacity().saturating_mul(2).max(8))?; }
                bytes.push(b);
            }
        }
        if self.eat(b"<") {
            let mut bytes = Vec::new();
            let mut high = None;
            loop {
                let b = self.byte()?;
                if b == b'>' {
                    break;
                }
                if matches!(b, 0 | 9 | 10 | 12 | 13 | 32) {
                    continue;
                }
                let digit = (b as char).to_digit(16)? as u8;
                if let Some(h) = high.take() {
                    if bytes.len() == bytes.capacity() { tokens.reserve(bytes.capacity().saturating_mul(2).max(8))?; }
                bytes.push(h | digit)
                } else {
                    high = Some(digit << 4)
                }
            }
            if let Some(h) = high {
                if bytes.len() == bytes.capacity() { tokens.reserve(bytes.capacity().saturating_mul(2).max(8))?; }
                bytes.push(h)
            }
            // Parsed files normalize to literal strings; generated graph edits retain their format.
            return Some(Value::String {
                bytes,
                hex: preserve_hex,
            });
        }
        let word = self.word()?;
        if let Some(id) = uint(word) {
            let mut probe = *self;
            if let Some(generation) = probe.word().and_then(uint)
                && probe.word() == Some(b"R")
            {
                *self = probe;
                return Some(Value::Ref((id, generation)));
            }
        }
        Some(Value::Word(word.into()))
    }
}

const CP1252: &[char] = &[
    '€', '�', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '�', 'Ž', '�', '�', '‘', '’',
    '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '�', 'ž', 'Ÿ',
];

fn text(bytes: &[u8]) -> String {
    if let Some(utf16) = bytes.strip_prefix(&[0xfe, 0xff]) {
        return char::decode_utf16(
            utf16
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_be_bytes([p[0], p[1]])),
        )
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    }
    bytes
        .iter()
        .map(|&b| {
            if (128..160).contains(&b) {
                CP1252[(b - 128) as usize]
            } else {
                char::from(b)
            }
        })
        .collect()
}

fn content_text(bytes: &[u8], tokens: &mut Tokens) -> Option<String> {
    let mut c = Cursor(bytes);
    let mut last: Option<Value<'_>> = None;
    let mut out = String::new();
    let mut in_text = false;
    let mut new_line = false;
    let mut baseline = 0.0;
    let mut previous_line = None;
    let mut font_size = 12.0;
    let mut leading = 0.0;
    loop {
        c.skip();
        if c.0.is_empty() {
            return Some(out);
        }
        let v = c.value(0, tokens, false)?;
        match v.word() {
            Some(b"BI") => {
                pdf_copy::pdf_content_edit::inline(&mut c, tokens, None).ok()?;
                last = None;
                continue;
            }
            Some(b"BT") => {
                in_text = true;
                baseline = 0.0;
                new_line = true;
            }
            Some(b"ET") => in_text = false,
            Some(b"Tf") => font_size = last.as_ref()?.number()?.abs(),
            Some(b"TL") => leading = last.as_ref()?.number()?,
            Some(op @ (b"Tm" | b"Td" | b"TD")) => {
                let y = last.as_ref()?.number()?;
                if op == b"Tm" {
                    baseline = y;
                } else {
                    baseline += y;
                    if op == b"TD" {
                        leading = -y;
                    }
                }
                new_line = true;
            }
            Some(b"T*") => {
                baseline -= leading;
                new_line = true;
            }
            Some(op @ (b"Tj" | b"TJ" | b"'" | b"\"")) if in_text => {
                if matches!(op, b"'" | b"\"") {
                    baseline -= leading;
                    new_line = true;
                }
                if new_line && !out.is_empty() {
                    out.push('\n');
                    if previous_line.is_some_and(|(y, size)| y - baseline > size * 1.9) {
                        out.push('\n');
                    }
                }
                previous_line = Some((baseline, font_size));
                match last.take() {
                    Some(Value::String { bytes: b, .. }) => out.push_str(&text(&b)),
                    Some(Value::Array(a)) => {
                        for part in a {
                            if let Value::String { bytes: b, .. } = part {
                                out.push_str(&text(&b));
                            }
                        }
                    }
                    _ => {}
                }
                new_line = false;
            }
            _ => {}
        }
        last = Some(v);
    }
}

#[derive(Clone, Copy)]
enum Location {
    File(usize),
    Missing,
    Member { container: usize, ordinal: usize },
}

struct ObjectStream<'a> {
    bytes: Cow<'a, [u8]>,
    members: Vec<(usize, usize)>, // object number and decoded byte offset
}

enum OffsetRepair {
    Strict,
    OnError,
    Scanned,
}

// An explicit read-command capability. Strict readers never receive one.
// Check a single diagnostic against the output budget before committing files,
// even when several streams or reader passes recover.
pub(super) struct FlateRecovery<'a> {
    budget: &'a crate::ExecutionBudget,
    pub(super) memory: std::sync::Arc<crate::budget::alloc::AllocationScope>,
    quiet: bool,
    recovered: std::cell::Cell<bool>,
}

impl<'a> FlateRecovery<'a> {
    pub(super) fn new(budget: &'a crate::ExecutionBudget, quiet: bool) -> Self {
        Self { budget, memory: budget.alloc_guard.scope(), quiet, recovered: std::cell::Cell::new(false) }
    }

    fn record(&self) -> Result<(), String> {
        self.budget.check_cancelled()?;
        if !self.recovered.get() {
            if !self.quiet && Self::WARNING.len() > self.budget.remaining_output_bytes() {
                return Err("PDF output byte limit exceeded".into());
            }
            self.recovered.set(true);
        }
        Ok(())
    }

    const WARNING: &'static str = "Syntax Warning: Recovered complete Flate stream with missing zlib checksum\n";

    pub(super) fn warning(&self) -> &'static str {
        if self.recovered.get() && !self.quiet { Self::WARNING } else { "" }
    }

    pub(super) fn check_output(&self, bytes: usize) -> Result<(), &'static str> {
        if bytes.saturating_add(self.warning().len()) > self.budget.remaining_output_bytes() {
            Err("PDF output byte limit exceeded\n")
        } else { Ok(()) }
    }

    pub(super) fn failure(&self, error: &str) -> super::BuiltinOutcome {
        let error = if self.memory.failed() || matches!(error, WORKING_MEMORY_LIMIT | DECODED_BYTE_LIMIT) {
            self.budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", self.budget.limits.max_memory_bytes))
        } else {
            self.budget.check_cancelled().err().unwrap_or_else(|| error.into())
        };
        super::err_out(&if self.quiet { String::new() } else { format!("{error}\n") }, 1)
    }

    pub(super) fn outcome(&self, stdout: &str) -> super::BuiltinOutcome {
        if let Err(error) = self.budget.check_cancelled() { return self.failure(&error); }
        if self.memory.failed() { return self.failure(WORKING_MEMORY_LIMIT); }
        if let Err(error) = self.check_output(crate::vfs::stream_byte_len(stdout)) { return super::err_out(if self.quiet { "" } else { error }, 1); }
        super::BuiltinOutcome { stdout: stdout.into(), stderr: self.warning().into(), exit_code: 0 }
    }
}

struct Objects<'a> {
    bytes: &'a [u8],
    qpdf: bool,
    repaired: BTreeMap<ObjectId, Value<'a>>,
    security: Option<pdf_security::Security>,
    authentication_attempts: usize,
    offset_repair: OffsetRepair,
    xref: BTreeMap<ObjectId, (Location, usize)>, // location and newest-revision traversal order
    streams: BTreeMap<usize, ObjectStream<'a>>,
    loading: BTreeSet<usize>,
    tokens: Tokens,
    remaining_bytes: usize,
    decoded_byte_limit_exceeded: bool,
    preserve_hex: bool,
    decode_error: Option<String>,
    flate_recovery: Option<&'a FlateRecovery<'a>>,
    recovered_trailer: Option<Value<'a>>,
    xref_loop: bool,
    recovered_objects: BTreeSet<usize>,
    recovery_diagnostics: Vec<(String, String)>,
    warned_objects: BTreeSet<ObjectId>,
    recovered_streams: BTreeSet<usize>,
}

impl<'a> Objects<'a> {
    fn resource_error(&self) -> Option<&'static str> {
        if self.tokens.memory.as_ref().is_some_and(|memory| memory.failed())
            || self.flate_recovery.is_some_and(|recovery| recovery.memory.failed()) {
            Some(WORKING_MEMORY_LIMIT)
        } else if self.tokens.exceeded {
            Some(TOKEN_LIMIT)
        } else if self.decoded_byte_limit_exceeded {
            Some(DECODED_BYTE_LIMIT)
        } else {
            None
        }
    }

    fn new(bytes: &'a [u8], limits: &crate::ShellLimits) -> Self {
        Self {
            bytes,
            qpdf: false,
            repaired: BTreeMap::new(),
            security: None,
            authentication_attempts: 0,
            offset_repair: OffsetRepair::Strict,
            xref: BTreeMap::new(),
            streams: BTreeMap::new(),
            loading: BTreeSet::new(),
            tokens: Tokens::new(limits.max_pdf_parser_tokens),
            remaining_bytes: limits.max_memory_bytes,
            decoded_byte_limit_exceeded: false,
            preserve_hex: false,
            decode_error: None,
            flate_recovery: None,
            recovered_trailer: None,
            xref_loop: false,
            recovered_objects: BTreeSet::new(),
            recovery_diagnostics: Vec::new(),
            warned_objects: BTreeSet::new(),
            recovered_streams: BTreeSet::new(),
        }
    }

    fn object_stream(&mut self, number: usize) -> Option<ObjectStream<'a>> {
        let (&id, _) = self.xref.range((number, 0)..=(number, usize::MAX)).next()?;
        let Location::File(_) = self.xref[&id].0 else {
            return None;
        };
        let (mut dict, c) = self.object(id)?;
        if dict.get(b"Type")?.word()? != b"/ObjStm" {
            return None;
        }
        let count = uint(dict.get(b"N")?.word()?)?;
        let first = uint(dict.get(b"First")?.word()?)?;
        self.tokens.consume(count)?;
        self.remaining_bytes = self
            .remaining_bytes
            .checked_sub(count.checked_mul(std::mem::size_of::<(usize, usize)>())?)?;
        let encoded = self.raw_stream(id, &mut dict, c)?;
        let bytes = self.decode(&dict, encoded)?;
        let mut header = Cursor(bytes.get(..first)?);
        let mut members = Vec::with_capacity(count);
        for _ in 0..count {
            let number = uint(header.word()?)?;
            let offset = first.checked_add(uint(header.word()?)?)?;
            if number == 0
                || offset >= bytes.len()
                || members.last().is_some_and(|&(_, pos)| pos >= offset)
            {
                return None;
            }
            members.push((number, offset));
        }
        header.skip();
        if !header.0.is_empty() {
            return None;
        }
        Some(ObjectStream { bytes, members })
    }

    fn object(&mut self, id: ObjectId) -> Option<(Value<'a>, Cursor<'a>)> {
        if let Some(value) = self.repaired.get(&id) {
            self.tokens.consume(1)?;
            self.tokens.reserve(value.allocation_bytes())?;
            return Some((value.clone(), Cursor(b"endobj")));
        }
        let (mut v, c) = self.stored_object(id)?;
        if v.get(b"Type").and_then(Value::word) == Some(b"/Page") {
            let Value::Dict(entries) = &mut v else { return None; };
            if let Some(last) = entries.iter().rposition(|(key, _)| key.as_ref() == b"Contents") {
                let original = entries.len();
                let mut index = 0;
                entries.retain(|(key, _)| {
                    let keep = key.as_ref() != b"Contents" || index == last;
                    index += 1;
                    keep
                });
                if entries.len() != original {
                    self.recovery_warning(id, format!(" (object {} {})", id.0, id.1),
                        "dictionary has duplicated key /Contents; last occurrence overrides earlier ones".into())?;
                }
            }
        }
        // Compressed members have already been decrypted with their container's key.
        if let Some(security) = &self.security
            && matches!(self.xref.get(&id)?.0, Location::File(_))
        {
            self.tokens.reserve(v.allocation_bytes())?;
            security.strings(id, &mut v);
        }
        Some((v, c))
    }

    fn recovery_warning(&mut self, id: ObjectId, context: String, message: String) -> Option<()> {
        if !self.warned_objects.contains(&id) {
            self.tokens.consume(1)?;
            self.remaining_bytes = self.remaining_bytes.checked_sub(context.len() + message.len() + std::mem::size_of::<(ObjectId, String, String)>() * 2)?;
            self.warned_objects.insert(id);
            self.recovery_diagnostics.push((context, message));
        }
        Some(())
    }

    fn stored_object(&mut self, id: ObjectId) -> Option<(Value<'a>, Cursor<'a>)> {
        let offset = match self.xref.get(&id)?.0 {
            Location::File(pos) => pos,
            Location::Missing => {
                self.recovery_warning(id, String::new(), format!("object {} {} not found in file after regenerating cross reference table", id.0, id.1))?;
                return Some((Value::Word(b"null".as_slice().into()), Cursor(b"endobj")));
            }
            Location::Member { container, ordinal } => {
                if !self.streams.contains_key(&container) {
                    if self.loading.len() >= 64 || !self.loading.insert(container) {
                        return None;
                    }
                    let stream = self.object_stream(container);
                    self.loading.remove(&container);
                    self.streams.insert(container, stream?);
                }
                let stream = self.streams.get(&container)?;
                let &(number, start) = stream.members.get(ordinal)?;
                if number != id.0 {
                    return None;
                }
                let end = stream
                    .members
                    .get(ordinal + 1)
                    .map_or(stream.bytes.len(), |r| r.1);
                let bytes = stream.bytes.get(start..end)?;
                self.remaining_bytes = self.remaining_bytes.checked_sub(bytes.len())?;
                let value = Cursor(bytes)
                    .value(0, &mut self.tokens, self.preserve_hex)?
                    .into_owned();
                return Some((value, Cursor(b"endobj")));
            }
        };
        let bytes = self.bytes;
        let preserve_hex = self.preserve_hex;
        let parse = |offset, tokens: &mut Tokens| {
            let mut c = Cursor(bytes.get(offset..)?);
            if c.object_header()? != id {
                return None;
            }
            Some((c.value(0, tokens, preserve_hex)?, c))
        };
        if offset == 0 && !matches!(self.offset_repair, OffsetRepair::Strict) {
            self.recovery_warning(id, format!(" (object {} {})", id.0, id.1),
                "object has offset 0 - a common error handled correctly by qpdf and most other applications".into())?;
            return Some((Value::Word(b"null".as_slice().into()), Cursor(b"endobj")));
        }
        if let Some(object) = parse(offset, &mut self.tokens) {
            return Some(object);
        }
        let header = bytes.get(offset..).and_then(|b| Cursor(b).object_header());
        if header == Some(id) { return None; }
        if matches!(self.offset_repair, OffsetRepair::OnError) {
            let expected = if header.is_some() {
                format!("expected {} {} obj", id.0, id.1)
            } else { "expected n n obj".into() };
            self.recovery_diagnostics.extend([
                (String::new(), "file is damaged".into()),
                (format!(" (object {} {}, offset {offset})", id.0, id.1), expected),
                (String::new(), "Attempting to reconstruct cross-reference table".into()),
            ]);
            let mut offsets = BTreeMap::new();
            let mut scanner = Objects::new(bytes, &Default::default());
            scanner.tokens = self.tokens.clone();
            scanner.remaining_bytes = self.remaining_bytes;
            let scanned = pdf_repair::scan(&mut scanner, self.qpdf, |id, at| { offsets.insert(id, at); });
            self.tokens = scanner.tokens;
            self.remaining_bytes = scanner.remaining_bytes;
            self.recovery_diagnostics.extend(scanner.recovery_diagnostics);
            self.repaired.extend(scanner.repaired);
            self.offset_repair = OffsetRepair::Strict;
            let trailers = scanned?;
            if self.qpdf { self.recovered_trailer = trailers.into_iter().last(); }
            // A damaged row invalidates the complete table. Keep old missing
            // entries as null, and include objects discovered in the file.
            for (&key, &at) in &offsets {
                let order = self.xref.len();
                self.xref.entry(key).or_insert((Location::File(at), order)).0 = Location::File(at);
            }
            for (&key, (location, _)) in &mut self.xref {
                if matches!(location, Location::File(_)) && !offsets.contains_key(&key) {
                    *location = Location::Missing;
                }
            }
            self.offset_repair = OffsetRepair::Scanned;
            self.recovered_objects.insert(id.0);
            return self.stored_object(id);
        }
        None
    }

    // Return the terminal (non-stream) value and its owner while preserving
    // any intermediate indirect references in the parent dictionary.
    fn lookup_value(&mut self, node: &Value<'a>) -> Option<(Option<ObjectId>, Value<'a>)> {
        let (owner, value, stream) = self.lookup_object(node)?;
        stream.is_none().then_some((owner, value))
    }

    fn lookup_object(
        &mut self,
        node: &Value<'a>,
    ) -> Option<(Option<ObjectId>, Value<'a>, Option<Cursor<'a>>)> {
        let mut value = node.clone();
        let mut owner = None;
        let mut seen = std::collections::BTreeSet::new();
        while let Value::Ref(id) = value {
            if !seen.insert(id) {
                return None;
            }
            let (v, mut cursor) = self.object(id)?;
            cursor.skip();
            if cursor.0.starts_with(b"stream") {
                return Some((Some(id), v, Some(cursor)));
            }
            owner = Some(id);
            value = v;
        }
        Some((owner, value, None))
    }

    fn resolve(&mut self, value: &Value<'a>) -> Option<Value<'a>> {
        match value.reference() {
            Some(id) => Some(self.object(id)?.0),
            None => Some(value.clone()),
        }
    }

    fn tree_pairs(
        &mut self,
        root: Option<&Value<'a>>,
        key: &[u8],
    ) -> Option<Vec<(Value<'a>, Value<'a>)>> {
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let mut pending: Vec<_> = root.cloned().into_iter().collect();
        while let Some(node) = pending.pop() {
            if let Some(id) = node.reference()
                && !seen.insert(id)
            {
                continue;
            }
            let node = self.resolve(&node)?;
            if let Some(Value::Array(pairs)) = node.get(key).and_then(|v| self.resolve(v)) {
                let mut items = pairs.into_iter();
                while let (Some(k), Some(v)) = (items.next(), items.next()) {
                    entries.push((k, v));
                }
            }
            if let Some(Value::Array(kids)) = node.get(b"Kids").and_then(|v| self.resolve(v)) {
                pending.extend(kids.into_iter().rev());
            }
        }
        Some(entries)
    }

    fn labels(&mut self, root: Option<&Value<'a>>) -> Option<Vec<(usize, Value<'a>)>> {
        let mut labels = Vec::new();
        for (key, data) in self.tree_pairs(root, b"Nums")? {
            let Some(index) = self.resolve(&key).and_then(|v| uint(v.word()?)) else {
                continue;
            };
            let value = self.resolve(&data)?;
            let mut fields = Vec::new();
            for k in [b"S".as_slice(), b"St", b"P"] {
                if let Some(v) = value.get(k).and_then(|v| self.resolve(v))
                    && match (k, &v) {
                        (b"S", Value::Word(w)) => w.starts_with(b"/"),
                        (b"St", Value::Word(w)) => uint(w).is_some(),
                        (b"P", Value::String { .. }) => true,
                        _ => false,
                    }
                {
                    if let Value::String { bytes: prefix, .. } = &v {
                        self.remaining_bytes = self.remaining_bytes.checked_sub(prefix.len())?;
                    }
                    fields.push((k.into(), v));
                }
            }
            labels.push((index, Value::Dict(fields)));
        }
        Some(labels)
    }

    fn stream(&mut self, dict: &Value<'_>, mut c: Cursor<'a>) -> Option<&'a [u8]> {
        if !c.keyword(b"stream", &mut self.remaining_bytes)? {
            return None;
        }
        let mut delimiter = Cursor(c.0);
        while matches!(delimiter.0.first(), Some(b' ' | b'\t')) {
            self.remaining_bytes = self.remaining_bytes.checked_sub(1)?;
            delimiter.0 = &delimiter.0[1..];
        }
        // Horizontal padding is syntax only when followed by a line ending.
        if delimiter.eat(b"\r\n") || delimiter.eat(b"\r") || delimiter.eat(b"\n") {
            c = delimiter;
        }
        let payload = c.0;
        let length = dict.get(b"Length").and_then(|v| match v.reference() {
            Some(r) => uint(self.object(r)?.0.word()?),
            None => uint(v.word()?),
        });
        let mut endobj = None;
        if let Some(n) = length
            && let Some(tail) = payload.get(n..)
        {
            if Cursor(tail).keyword(b"endstream", &mut self.remaining_bytes)? {
                return Some(&payload[..n]);
            }
            // A missing endstream is recoverable at the declared boundary.
            // Bound the existing marker search here so it cannot eat later objects.
            let mut end = Cursor(tail);
            if end.keyword(b"endobj", &mut self.remaining_bytes)? {
                endobj = Some(payload.len() - end.0.len() - b"endobj".len());
            }
        }
        let mut first = None;
        for (offset, window) in payload[..endobj.unwrap_or(payload.len())].windows(9).enumerate() {
            self.remaining_bytes = self.remaining_bytes.checked_sub(1)?;
            if window != b"endstream" {
                continue;
            }
            if self.qpdf && !Cursor(&payload[offset..]).keyword(b"endstream", &mut self.remaining_bytes)? {
                continue;
            }
            first.get_or_insert(offset);
            if self.qpdf || Cursor(&payload[offset + 9..]).keyword(b"endobj", &mut self.remaining_bytes)? {
                first = Some(offset);
                break;
            }
        }
        let data = &payload[..first.or(endobj)?];
        let offset = self.bytes.len().checked_sub(payload.len())?;
        if !self.recovered_streams.contains(&offset) {
            self.remaining_bytes = self
                .remaining_bytes
                .checked_sub(std::mem::size_of::<usize>() * 4)?;
            self.recovered_streams.insert(offset);
        }
        // QPDF recovery counts every byte up to the terminator, including line endings.
        Some(data)
    }

    fn decoded_stream(&mut self, id: ObjectId) -> Option<std::borrow::Cow<'a, [u8]>> {
        let (mut dict, c) = self.object(id)?;
        let stream = self.raw_stream(id, &mut dict, c)?;
        self.decode(&dict, stream)
    }

    // Contents arrays form one byte sequence, including tokens and inline data.
    // Keep the single-stream borrow and bound multi-stream staging to one page.
    fn decoded_contents<'m>(
        &mut self,
        streams: &[ObjectId],
        memory: &'m Memory,
    ) -> Option<(std::borrow::Cow<'a, [u8]>, Option<crate::budget::alloc::AllocationReservation<'m>>)> {
        if let [id] = streams { return Some((self.decoded_stream(*id)?, None)); }
        let limit = self.remaining_bytes;
        let mut joined = Vec::new();
        let mut admission = None;
        for &id in streams {
            let part = self.decoded_stream(id)?;
            let size = joined.len().checked_add(part.len())?;
            if size > joined.capacity() {
                let capacity = size.max(joined.capacity().saturating_mul(2)).min(limit);
                let next = memory.as_ref().map(|m| m.reserve_temporary(capacity)).transpose().ok()?;
                joined.try_reserve_exact(capacity.checked_sub(joined.len())?).ok()?;
                admission = next;
            }
            joined.extend_from_slice(&part);
        }
        Some((std::borrow::Cow::Owned(joined), admission))
    }

    fn xref_revision(
        &mut self,
        offset: usize,
        record: &mut impl FnMut(usize, Option<(usize, Location)>),
    ) -> Option<Value<'a>> {
        let mut c = Cursor(self.bytes.get(offset..)?);
        let head = c.word()?;
        if head == b"xref" {
            loop {
                let first = c.word()?;
                if first == b"trailer" {
                    break;
                }
                let first = uint(first)?;
                let count = uint(c.word()?)?;
                self.tokens.consume(count)?;
                for id in first..first.checked_add(count)? {
                    let pos = uint(c.word()?)?;
                    let generation = uint(c.word()?)?;
                    let flag = c.word()?;
                    record(
                        id,
                        (flag == b"n").then_some((generation, Location::File(pos))),
                    );
                }
            }
            return c.value(0, &mut self.tokens, false);
        }
        uint(head)?;
        uint(c.word()?)?;
        if c.word()? != b"obj" {
            return None;
        }
        let dict = c.value(0, &mut self.tokens, false)?;
        let Value::Array(widths) = dict.get(b"W")? else {
            return None;
        };
        let [a, b, d] = widths.as_slice() else {
            return None;
        };
        let (a, b, d) = (uint(a.word()?)?, uint(b.word()?)?, uint(d.word()?)?);
        let width = a.checked_add(b)?.checked_add(d)?;
        if width == 0 {
            return None;
        }
        let size = uint(dict.get(b"Size")?.word()?)?;
        let ranges = match dict.get(b"Index") {
            None => vec![(0, size)],
            Some(Value::Array(v)) if v.len() % 2 == 0 => v
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| Some((uint(p[0].word()?)?, uint(p[1].word()?)?)))
                .collect::<Option<Vec<_>>>()?,
            _ => return None,
        };
        let stream = self.stream(&dict, c)?;
        let data = self.decode(&dict, Cow::Borrowed(stream))?;
        let mut bytes = data.as_ref();
        let mut field = |n| {
            let (head, tail) = bytes.split_at_checked(n)?;
            bytes = tail;
            head.iter()
                .try_fold(0usize, |v, &b| v.checked_mul(256)?.checked_add(b.into()))
        };
        for (first, count) in ranges {
            self.tokens.consume(count)?;
            for id in first..first.checked_add(count)? {
                let ty = if a == 0 { 1 } else { field(a)? };
                let pos = field(b)?;
                let generation = field(d)?;
                match ty {
                    0 => record(id, None),
                    1 => record(id, Some((generation, Location::File(pos)))),
                    2 => record(
                        id,
                        Some((
                            0,
                            Location::Member {
                                container: pos,
                                ordinal: generation,
                            },
                        )),
                    ),
                    _ => return None,
                }
            }
        }
        Some(dict)
    }

}

pub(super) fn header_version(bytes: &[u8]) -> Option<String> {
    let head = &bytes[..bytes.len().min(1024)];
    let start = head.windows(5).position(|w| w == b"%PDF-")? + 5;
    Some(
        bytes[start..bytes.len().min(start + 3)]
            .iter()
            .copied()
            .map(char::from)
            .collect(),
    )
}

/// A catalog version can raise, but never lower, the header's PDF version.
fn effective_version(bytes: &[u8], catalog: &Value<'_>) -> Option<String> {
    let mut version = header_version(bytes)?;
    if let Some(value) = catalog.get(b"Version").and_then(Value::word).and_then(|v| v.strip_prefix(b"/"))
        && value.len() == 3 && value[0].is_ascii_digit() && value[1] == b'.' && value[2].is_ascii_digit()
        && let Ok(value) = std::str::from_utf8(value)
        && value > version.as_str()
    {
        version = value.into();
    }
    Some(version)
}

fn last_xref(bytes: &[u8]) -> Option<usize> {
    let offset_pos = bytes.windows(9).rposition(|w| w == b"startxref")? + 9;
    let offset: f64 = std::str::from_utf8(Cursor(&bytes[offset_pos..]).word()?)
        .ok()?
        .parse()
        .ok()?;
    (offset >= 0. && offset < bytes.len() as f64 && offset.fract() == 0.).then_some(offset as usize)
}

#[path = "pdf_repair.rs"]
mod pdf_repair;
#[path = "pdf_page_repair.rs"]
mod pdf_page_repair;

pub(super) const NO_PAGE_TREE: &str = "unable to find page tree";
pub(super) const NO_RECOVERED_PAGES: &str = "unable to find any pages while recovering damaged file";
pub(super) const NO_CATALOG: &str = "Unable to repair PDF: no /Type /Catalog object found";
pub(super) const NO_ROOT: &str = "unable to find /Root dictionary";
pub(super) const NO_TRAILER: &str = "unable to find trailer dictionary while recovering damaged file";
pub(super) fn encryption_status(bytes: &[u8], password: &str, memory: Memory, limits: &crate::ShellLimits) -> Result<bool, &'static str> {
    header_version(bytes).ok_or("Invalid PDF header: missing %PDF- signature")?;
    let (objects, _) = index(bytes, password, true, limits, memory)?;
    Ok(objects.security.is_some())
}

fn index<'a>(bytes: &'a [u8], password: &str, qpdf: bool, limits: &crate::ShellLimits, memory: Memory) -> Result<(Objects<'a>, Value<'a>), &'static str> {
    let result = (|| {
    if let Some(memory) = &memory { memory.reserve(bytes.len().saturating_mul(2).saturating_add(1024)).map_err(|_| WORKING_MEMORY_LIMIT)?; }
    if limits.max_memory_bytes == 0 { return Err(DECODED_BYTE_LIMIT); }
    let mut objects = Objects::new(bytes, limits);
    objects.tokens.memory = memory.clone();
    if let Some(memory) = &memory { objects.remaining_bytes = memory.remaining_bytes(); }
    let trailer = strict_index(&mut objects, qpdf);
    if let Some(error) = objects.resource_error() { return Err(error); }
    if let Some(trailer) = trailer {
        objects.qpdf = qpdf;
        objects.authenticate(&trailer, password).map_err(|error| objects.resource_error().unwrap_or(error))?;
        objects.offset_repair = OffsetRepair::OnError;
        let root = trailer.get(b"Root").and_then(Value::reference);
        let catalog = root.and_then(|id| objects.object(id)).map(|(value, _)| value);
        if let Some(error) = objects.resource_error() { return Err(error); }
        if matches!(catalog, Some(Value::Dict(_))) {
            return Ok((objects, trailer));
        }
        if root.is_some() || qpdf {
            return Err(NO_ROOT);
        }
    }
    let (mut objects, trailer) = pdf_repair::recover(bytes, Some(password), qpdf, limits, objects.tokens)?;
    let root = trailer
        .get(b"Root")
        .and_then(Value::reference)
        .ok_or(NO_CATALOG)?;
    if qpdf && !matches!(objects.object(root), Some((Value::Dict(_), _))) {
        return Err(objects.resource_error().unwrap_or(NO_ROOT));
    }
    Ok((objects, trailer))
    })();
    if memory.as_ref().is_some_and(|memory| memory.failed()) { Err(WORKING_MEMORY_LIMIT) } else { result }
}

fn unauthenticated_index<'a>(bytes: &'a [u8], memory: Memory, limits: &crate::ShellLimits) -> Result<(Objects<'a>, Value<'a>), &'static str> {
    let mut objects = Objects::new(bytes, limits);
    objects.tokens.memory = memory.clone();
    objects.tokens.reserve(bytes.len().saturating_mul(2).saturating_add(1024)).ok_or(WORKING_MEMORY_LIMIT)?;
    let trailer = strict_index(&mut objects, true);
    if let Some(error) = objects.resource_error() { return Err(error); }
    if let Some(trailer) = trailer {
        objects.qpdf = true;
        objects.offset_repair = OffsetRepair::OnError;
        Ok((objects, trailer))
    } else {
        let (mut recovered, trailer) = pdf_repair::recover(bytes, None, true, limits, objects.tokens)?;
        recovered.xref_loop = objects.xref_loop;
        Ok((recovered, trailer))
    }
}

// Reading the first dictionary must not touch unrelated objects or content streams.
fn linearization_version(bytes: &[u8]) -> Option<f64> {
    let header = bytes[..bytes.len().min(1024)].windows(5).position(|w| w == b"%PDF-")?;
    let mut cursor = Cursor(&bytes[header..]);
    cursor.object_header()?;
    let dict = cursor.value(0, &mut Tokens::new(bytes.len()), false)?;
    let version = dict.get(b"Linearized")?.number()?;
    (cursor.word() == Some(b"endobj") && version > 0.
        && dict.get(b"L").and_then(Value::number) == Some((bytes.len() - header) as f64))
        .then_some(version)
}

pub(super) fn is_linearized(bytes: &[u8]) -> bool {
    // QPDF requires version 1; Poppler accepts any positive numeric marker.
    linearization_version(bytes).is_some_and(|version| version.floor() == 1.)
}

#[derive(Clone, Copy)]
pub(super) enum RecoveryInspection<'a> {
    Index,
    Object(&'a str),
    Pages,
    PageContents,
    All { pages: bool },
}

pub(super) fn recovery_warnings(bytes: &[u8], password: &str, input: &str, inspection: RecoveryInspection<'_>, memory: Memory, limits: &crate::ShellLimits) -> String {
    let indexed = unauthenticated_index(bytes, memory, limits);
    let mut reconstruction: Vec<(String, String)> = Vec::new();
    if indexed.as_ref().is_ok_and(|(objects, _)| objects.recovered_trailer.is_some()) || matches!(indexed, Err(NO_TRAILER)) {
        let cause = bytes.windows(9).rposition(|w| w == b"startxref")
            .and_then(|at| Cursor(&bytes[at + 9..]).word())
            .and_then(uint);
        reconstruction.extend([
            (String::new(), "file is damaged".into()),
            match cause {
                _ if indexed.as_ref().is_ok_and(|(objects, _)| objects.xref_loop) =>
                    (String::new(), "loop detected following xref tables".into()),
                Some(offset) => (format!(" (offset {offset})"), "xref not found".into()),
                None => (String::new(), "can't find startxref".into()),
            },
            (String::new(), "Attempting to reconstruct cross-reference table".into()),
        ]);
    }
    let reconstruction = reconstruction.iter().map(|(context, message)| format!("WARNING: {input}{context}: {message}\n")).collect::<String>();
    let Ok((mut objects, trailer)) = indexed else {
        if reconstruction.is_empty() { return reconstruction; }
        // qpdf retries parse failures with each password encoding, then retries
        // the original password to report its final error. Reuse the bounded
        // candidate set without rescanning the damaged file for each encoding.
        let candidates = pdf_security::password_encodings::candidates(&crate::vfs::stream_string_to_bytes(password)).len();
        let mut scanner = Objects::new(bytes, limits);
        // Preserve bounded scan diagnostics even when no trailer can be recovered.
        let _ = pdf_repair::scan(&mut scanner, true, |_, _| {});
        let mut warnings = reconstruction;
        warnings.extend(scanner.recovery_diagnostics.iter().map(|(context, message)| format!("WARNING: {input}{context}: {message}\n")));
        return warnings.repeat(candidates + usize::from(candidates > 1));
    };
    let authenticated = objects.authenticate(&trailer, password).is_ok();
    let mut page_warnings = String::new();
    if authenticated {
        let catalog = trailer.get(b"Root").and_then(Value::reference).and_then(|id| objects.object(id)).map(|v| v.0);
        if catalog.as_ref().is_some_and(|value| {
            matches!(value, Value::Dict(_))
                && !value.get(b"Type").and_then(|kind| objects.lookup_value(kind))
                    .is_some_and(|(_, kind)| kind.word() == Some(b"/Catalog"))
        }) {
            let warning = format!("WARNING: {input}: Catalog: setting missing or invalid /Type entry to /Catalog\n");
            if let Some(left) = objects.remaining_bytes.checked_sub(warning.len()) {
                objects.remaining_bytes = left;
                page_warnings.push_str(&warning);
            }
        }
        // Stop inspection at a missing page-tree root, matching qpdf's fatal
        // initialization error. Valid roots expand only for page operations.
        let valid_page_tree = catalog.as_ref().and_then(|catalog| catalog.get(b"Pages"))
            .and_then(|pages| objects.lookup_object(pages))
            .is_some_and(|(_, pages, stream)| matches!(pages, Value::Dict(_)) && stream.is_none());
        let mut content_ids = std::collections::VecDeque::new();
        if valid_page_tree && matches!(inspection, RecoveryInspection::Pages | RecoveryInspection::PageContents | RecoveryInspection::All { pages: true }) {
            if let Some(root) = trailer.get(b"Root").and_then(Value::reference)
                && let Some((pages, tree, warnings)) = objects.repair_pages(root, 0, input) {
                page_warnings.push_str(&warnings);
                if matches!(inspection, RecoveryInspection::PageContents) {
                    for id in pages {
                        let Some(page) = objects.page_dict(id, &tree) else { continue; };
                        let Some((owner, contents, stream)) = page.get(b"Contents").and_then(|v| objects.lookup_object(v)) else { continue; };
                        match (owner, contents, stream) {
                            (Some(id), _, Some(_)) => { content_ids.push_back(id); }
                            (_, Value::Array(items), None) => {
                                for item in items {
                                    if let Some((Some(id), _, Some(_))) = objects.lookup_object(&item) {
                                        content_ids.push_back(id);
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        let mut ids: BTreeSet<_> = match inspection {
            _ if !valid_page_tree => BTreeSet::new(),
            RecoveryInspection::Object("trailer") => {
                [b"Root".as_slice(), b"Info", b"Encrypt"].iter().filter_map(|key| trailer.get(key).and_then(Value::reference)).collect()
            }
            RecoveryInspection::Object(spec) => {
                let mut parts = spec.split([',', ' ']);
                parts.next().and_then(|v| v.parse().ok()).map(|number| (number, parts.next().and_then(|v| v.parse().ok()).unwrap_or(0))).into_iter().collect()
            }
            RecoveryInspection::All { .. } => objects.xref.keys().copied().collect(),
            _ => BTreeSet::new(),
        };
        let mut visited = BTreeSet::new();
        while let Some(id) = content_ids.pop_front().or_else(|| ids.pop_first()) {
            if !visited.insert(id) { continue; }
            if matches!(inspection, RecoveryInspection::All { .. })
                && matches!(objects.xref.get(&id).map(|row| row.0), Some(Location::Missing))
                && !objects.repaired.contains_key(&id)
            {
                continue;
            }
            let count = objects.xref.len();
            if let Some((node, mut cursor)) = objects.object(id) {
                cursor.skip();
                if cursor.0.starts_with(b"stream") && let Some(stream) = objects.stream(&node, cursor) {
                    let start = stream.as_ptr() as usize - bytes.as_ptr() as usize;
                    // A declared length can preserve the stream even when its
                    // object terminator is missing. Warn only on inspection.
                    if !objects.recovered_streams.contains(&start) {
                        let mut end = Cursor(&bytes[start + stream.len()..]);
                        if end.keyword(b"endstream", &mut objects.remaining_bytes) == Some(true)
                            && end.keyword(b"endobj", &mut objects.remaining_bytes) == Some(false)
                        {
                            objects.recovery_warning(id,
                                format!(" (object {} {}, offset {})", id.0, id.1, bytes.len() - end.0.len()),
                                "expected endobj".into());
                        }
                    }
                }
            }
            if matches!(inspection, RecoveryInspection::All { .. }) && objects.xref.len() != count {
                ids.extend(objects.xref.keys().filter(|id| !visited.contains(*id)).copied());
            }
        }
    }
    let mut warnings = reconstruction.repeat(objects.authentication_attempts.max(1));
    warnings.extend(objects.recovery_diagnostics.iter().map(|(context, message)| format!("WARNING: {input}{context}: {message}\n")));
    warnings.push_str(&page_warnings);
    warnings.extend(objects.recovered_streams.into_iter().map(|offset| format!("WARNING: {input}: Recovered stream length at byte offset {offset}\n")));
    warnings
}

fn strict_index<'a>(objects: &mut Objects<'a>, qpdf: bool) -> Option<Value<'a>> {
    let bytes = objects.bytes;
    // PDF offsets start at the header, even when the file has a leading prefix.
    let header = bytes[..bytes.len().min(1024)]
        .windows(5)
        .position(|w| w == b"%PDF-")?;
    let mut offset = last_xref(bytes)?.checked_add(header)?;
    // Keep the first traversal position for inspection, but the last row
    // in that revision determines the object's generation, offset or deletion.
    let mut rows = BTreeMap::new();
    let mut revisions = BTreeSet::new();
    let mut latest = Vec::new();
    loop {
        if !revisions.insert(offset) {
            objects.xref_loop = true;
            return None;
        }
        objects.tokens.consume(1)?;
        let mut record = |id, location| {
            let order = rows.len();
            let row = rows.entry(id).or_insert((offset, order, location));
            if row.0 == offset {
                row.2 = location;
            }
        };
        let trailer = objects.xref_revision(offset, &mut record)?;
        let hybrid = trailer
            .get(b"XRefStm")
            .map(|v| uint(v.word()?)?.checked_add(header));
        let supplement = match hybrid {
            Some(Some(p)) if p != offset => Some(objects.xref_revision(p, &mut record)?),
            Some(None) => return None,
            _ => None,
        };
        let prev = trailer
            .get(b"Prev")
            .map(|v| uint(v.word()?)?.checked_add(header));
        for (position, trailer) in std::iter::once(trailer).chain(supplement).enumerate() {
            let Value::Dict(entries) = trailer else {
                return None;
            };
            for (key, value) in entries {
                // QPDF requires Root in the newest physical trailer.
                if qpdf && key.as_ref() == b"Root" && (revisions.len() > 1 || position > 0) {
                    continue;
                }
                // Keep application roots and the physical trailer's fields.
                // Older revisions and hybrid supplements only fill inherited
                // document references, not unrelated stream dictionary keys.
                if (revisions.len() == 1 && position == 0 || matches!(
                    key.as_ref(),
                    b"Root" | b"Info" | b"ID" | b"Size" | b"Encrypt"
                )) && !latest.iter().any(|(k, _)| *k == key)
                {
                    latest.push((key, value));
                }
            }
        }
        match prev {
            Some(Some(p)) => offset = p,
            None => break,
            _ => return None,
        }
    }
    let trailer = Value::Dict(latest);
    // Include free entries: /Size describes the xref extent, not live objects.
    let highest = rows.last_key_value().map_or(0, |(&number, _)| number);
    if let Some(size) = trailer.get(b"Size").and_then(Value::word).and_then(uint)
        && highest.checked_add(1) != Some(size)
    {
        objects.recovery_diagnostics.push((String::new(), format!(
            "reported number of objects ({size}) is not one plus the highest object number ({highest})"
        )));
    }
    objects.xref = rows
        .into_iter()
        .filter_map(|(id, (_, order, location))| {
            location.map(|(generation, pos)| ((id, generation), (pos, order)))
        })
        .collect();
    for (location, _) in objects.xref.values_mut() {
        if let Location::File(offset) = location {
            *offset = offset.checked_add(header)?;
        }
    }
    Some(trailer)
}

#[path = "pdf_metadata.rs"]
mod pdf_metadata;
pub(super) use pdf_metadata::{INFO_TAGS, edit_info, xml_metadata};

pub(super) fn read(
    bytes: &[u8],
    password: &str,
    memory: Memory,
    limits: &crate::ShellLimits,
    flate_recovery: Option<&FlateRecovery<'_>>,
) -> Result<(PdfDoc, Option<pdf_security::Security>), &'static str> {
    let (mut objects, trailer) = index(bytes, password, false, limits, memory)?;
    objects.flate_recovery = flate_recovery;
    let doc = read_pages(bytes, &mut objects, trailer, true);
    if let Some(error) = objects.resource_error() { return Err(error); }
    Ok((doc.ok_or("Invalid PDF object graph")?, objects.security))
}

// Summary reports use metadata and geometry, never the page content streams.
pub(super) fn read_summary(
    bytes: &[u8],
    password: &str,
    memory: Memory,
    limits: &crate::ShellLimits,
    flate_recovery: Option<&FlateRecovery<'_>>,
) -> Result<(PdfDoc, Option<pdf_security::Security>), &'static str> {
    let (mut objects, trailer) = index(bytes, password, false, limits, memory)?;
    objects.flate_recovery = flate_recovery;
    let doc = read_pages(bytes, &mut objects, trailer, false);
    if let Some(error) = objects.resource_error() { return Err(error); }
    Ok((doc.ok_or("Invalid PDF object graph")?, objects.security))
}

fn read_pages<'a>(bytes: &[u8], objects: &mut Objects<'a>, trailer: Value<'a>, extract_text: bool) -> Option<PdfDoc> {
    let catalog = objects.object(trailer.get(b"Root")?.reference()?)?.0;
    let mut doc = PdfDoc::new();
    doc.version = header_version(bytes)?;
    doc.tagged = catalog.get(b"MarkInfo")
        .and_then(|node| objects.lookup_value(node))
        .and_then(|(_, info)| info.get(b"Marked").and_then(|node| objects.lookup_value(node)))
        .is_some_and(|(_, marked)| marked.word() == Some(b"true"));
    doc.metadata_stream = catalog
        .get(b"Metadata")
        .and_then(|node| objects.lookup_object(node))
        .is_some_and(|(_, _, stream)| stream.is_some());
    if let Some(id_array @ Value::Array(ids)) = trailer.get(b"ID") {
        let mut encoded = Vec::new();
        pdf_rewrite::encode(id_array, &mut encoded).ok()?;
        doc.trailer_id = Some(encoded);
        for (id, target) in ids.iter().zip([&mut doc.pdf_id0, &mut doc.pdf_id1]) {
            if let Value::String { bytes, .. } = id {
                *target = Some(super::hex_enc(bytes));
            }
        }
    }
    if let Some(r) = trailer.get(b"Info").and_then(Value::reference)
        && let Value::Dict(info) = objects.object(r)?.0
    {
        doc.has_info_dictionary = true;
        for (k, v) in info {
            if let Some((_, Value::String { bytes: b, .. })) = objects.lookup_value(&v) {
                let value = pdf_string::decode(&b);
                match k.as_ref() {
                    b"Title" => doc.title.clone_from(&value),
                    b"Author" => doc.author.clone_from(&value),
                    _ => {}
                }
                doc.info.push((pdf_string::name(&k), value));
            }
        }
    }
    for (index, label) in objects.labels(catalog.get(b"PageLabels"))? {
        let start = label
            .get(b"St")
            .and_then(Value::word)
            .and_then(uint)
            .unwrap_or(1);
        let prefix = match label.get(b"P") {
            Some(Value::String { bytes: s, .. }) => pdf_string::decode(s),
            _ => String::new(),
        };
        let style = match label.get(b"S").and_then(Value::word) {
            Some(b"/D") => "DecimalArabicNumerals",
            Some(b"/R") => "UppercaseRomanNumerals",
            Some(b"/r") => "LowercaseRomanNumerals",
            Some(b"/A") => "UppercaseLetters",
            Some(b"/a") => "LowercaseLetters",
            _ => "NoNumber",
        };
        doc.page_labels.push((
            index.checked_add(1)?.to_string(),
            start.to_string(),
            prefix,
            style.into(),
        ));
    }
    let mut page_ids = Vec::new();
    let mut pending = vec![(
        catalog.get(b"Pages")?.clone(),
        [0.0, 0.0, 612.0, 792.0],
        None,
        0,
    )];
    let mut seen = BTreeSet::new();
    while let Some((kid, mut media, mut crop, mut rotation)) = pending.pop() {
        let id = kid.reference();
        let node = match id {
            Some(id) if !seen.insert(id) => continue,
            Some(id) => objects.object(id)?.0,
            None => kid,
        };
        for key in [b"MediaBox".as_slice(), b"CropBox", b"Rotate"] {
            let Some(mut value) = node.get(key) else {
                continue;
            };
            let resolved;
            if let Some(id) = value.reference() {
                resolved = objects.object(id)?.0;
                value = &resolved;
            }
            match key {
                b"MediaBox" => media = value.rectangle(Value::number)?,
                b"CropBox" => crop = Some(value.rectangle(Value::number)?),
                _ => {
                    rotation = std::str::from_utf8(value.word()?)
                        .ok()?
                        .parse::<i32>()
                        .ok()?
                        .rem_euclid(360)
                }
            }
        }
        match node.get(b"Type")?.word()? {
            b"/Pages" => {
                let Value::Array(kids) = objects.resolve(node.get(b"Kids")?)? else {
                    return None;
                };
                for kid in kids.into_iter().rev() {
                    pending.push((kid, media, crop, rotation));
                }
            }
            b"/Page" => {
                page_ids.push(id.unwrap_or_default());
                let mut page = PdfPage {
                    rot: rotation,
                    ..Default::default()
                };
                if extract_text && let Some(contents) = node.get(b"Contents") {
                    let streams = match objects.resolve(contents)? {
                        Value::Array(streams) => streams.iter().map(Value::reference).collect::<Option<Vec<_>>>()?,
                        Value::Dict(_) => vec![contents.reference()?],
                        _ => return None,
                    };
                    let memory = objects.tokens.memory.clone();
                    let (bytes, _admission) = objects.decoded_contents(&streams, &memory)?;
                    page.text = content_text(&bytes, &mut objects.tokens)?;
                }
                let (w, h) = (media[2] - media[0], media[3] - media[1]);
                if doc.pages.is_empty() {
                    doc.page_w = w;
                    doc.page_h = h;
                }
                doc.pages.push(page);
                // Unlike MediaBox and CropBox, ancillary boxes are page-local.
                let ancillary = [b"BleedBox".as_slice(), b"TrimBox", b"ArtBox"].map(|key| {
                    node.get(key)
                        .and_then(|value| objects.resolve(value))
                        .and_then(|value| value.rectangle(Value::number))
                });
                if ancillary.iter().any(Option::is_some) {
                    doc.page_ancillary.insert(doc.pages.len(), ancillary);
                }
                if node.get(b"MediaBox").is_some() && media != [0., 0., w.abs(), h.abs()] {
                    doc.direct_media.insert(doc.pages.len(), media);
                }
                doc.page_media.insert(doc.pages.len(), (w, h, crop));
            }
            _ => return None,
        }
    }
    doc.linearized = linearization_version(bytes).is_some();
    doc.bookmarks = objects
        .outlines(&catalog, &page_ids)?
        .into_iter()
        .map(|outline| (outline.title, outline.level.to_string(), outline.page_index.map_or(0, |index| index + 1).to_string()))
        .collect();
    Some(doc)
}

#[cfg(test)]
#[path = "pdf_token_limit_tests.rs"]
mod token_limit_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qpdf_reconstruction_discovers_headers_inside_stream_payloads() {
        use mcp_protocol_rust::json::{self, Value as Json};
        let fixture = json::parse(include_bytes!("../../tests/fixtures/recovered-offsets.json"), json::Limits::default()).unwrap();
        let Json::String(pdf) = fixture.get("cases").unwrap().get("bad-row.pdf").unwrap().get("pdf").unwrap() else { panic!() };
        let bytes = crate::commands::archive::base64_decode(&String::from_utf16_lossy(pdf)).unwrap();
        for qpdf in [false, true] {
            let (mut objects, _) = index(&bytes, "", qpdf, &Default::default(), None).unwrap();
            assert!(objects.object((8, 0)).is_some());
            assert_eq!(objects.xref.contains_key(&(99, 0)), qpdf);
            if qpdf {
                assert!(matches!(objects.xref[&(99, 0)].0, Location::File(825)));
            }
        }
    }

    #[test]
    fn qpdf_distinguishes_missing_root_from_missing_recovery_trailer() {
        let mut bytes = b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n".to_vec();
        let pages = bytes.len();
        bytes.extend_from_slice(b"2 0 obj << /Type /Pages /Count 0 /Kids [] >> endobj\n");
        let xref = bytes.len();
        bytes.extend_from_slice(format!("xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n{pages:010} 00000 n \ntrailer << /Size 3 >>\nstartxref\n{xref}\n%%EOF\n").as_bytes());
        assert!(index(&bytes, "", false, &Default::default(), None).is_ok(), "non-qpdf repair still discovers the catalog");
        assert_eq!(index(&bytes, "", true, &Default::default(), None).err(), Some(NO_ROOT));
        assert_eq!(encryption_status(&bytes, "", None, &Default::default()), Err(NO_ROOT));
        assert_eq!(recovery_warnings(&bytes, "", "in.pdf", RecoveryInspection::Index, None, &Default::default()), "");
        let damaged = b"%PDF-1.4\ngarbage";
        assert_eq!(index(damaged, "", false, &Default::default(), None).err(), Some(NO_CATALOG));
        assert_eq!(index(damaged, "", true, &Default::default(), None).err(), Some(NO_TRAILER));
    }

    #[test]
    fn recovery_diagnostics_match_native_qpdf_access_patterns() {
        use mcp_protocol_rust::json::{self, Value as Json};
        let fixture = json::parse(include_bytes!("../../tests/fixtures/recovered-offsets.json"), json::Limits::default()).unwrap();
        let Json::Object(cases) = fixture.get("cases").unwrap() else { panic!() };
        for (name, case) in cases {
            let Json::String(pdf) = case.get("pdf").unwrap() else { panic!() };
            let bytes = crate::commands::archive::base64_decode(&String::from_utf16_lossy(pdf)).unwrap();
            let Json::Object(reports) = case.get("reports").unwrap() else { panic!() };
            for (flags, report) in reports {
                let flags = String::from_utf16_lossy(flags);
                let mode = if let Some(spec) = flags.strip_prefix("--show-object=") {
                    RecoveryInspection::Object(spec)
                } else if flags.starts_with("--check") || flags.starts_with("--pages") {
                    RecoveryInspection::All { pages: true }
                } else if flags == "--json --json-key=pages" || flags == "--show-pages" {
                    RecoveryInspection::Pages
                } else if flags == "out.pdf" {
                    RecoveryInspection::All { pages: false }
                } else { RecoveryInspection::Index };
                let Json::String(stderr) = report.get("stderr").unwrap() else { panic!() };
                let expected = String::from_utf16_lossy(stderr).split_inclusive('\n').filter(|line| line.starts_with("WARNING:")).collect::<String>();
                assert_eq!(recovery_warnings(&bytes, "", "in.pdf", mode, None, &Default::default()), expected, "{name:?}/{flags}");
            }
        }
    }

    #[test]
    fn repairing_one_offset_reconstructs_membership_but_zero_offsets_stay_null() {
        let bytes = b"%PDF-1.7\n8 0 obj << /Type /Page >> endobj\n99 0 obj << /Type /Catalog >> endobj\n";
        let mut objects = Objects::new(bytes, &Default::default());
        objects.qpdf = true;
        objects.offset_repair = OffsetRepair::OnError;
        objects.xref.insert((8, 0), (Location::File(1), 0));
        objects.xref.insert((10, 0), (Location::File(2), 1));
        assert!(matches!(objects.object((8, 0)), Some((Value::Dict(_), _))));
        assert!(objects.xref.contains_key(&(99, 0)));
        assert!(matches!(objects.object((10, 0)), Some((Value::Word(v), _)) if v.as_ref() == b"null"));
        let mut objects = Objects::new(bytes, &Default::default());
        objects.qpdf = true;
        objects.offset_repair = OffsetRepair::OnError;
        objects.xref.insert((8, 0), (Location::File(0), 0));
        assert!(matches!(objects.object((8, 0)), Some((Value::Word(v), _)) if v.as_ref() == b"null"));
        assert!(!objects.xref.contains_key(&(99, 0)));
    }

    #[test]
    fn prefixed_pdfs_use_their_xref_instead_of_reconstructing_objects() {
        for bytes in [
            include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-table.pdf").as_slice(),
            include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-stream.pdf").as_slice(),
            include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-incremental.pdf")
                .as_slice(),
            include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-unindexed.pdf").as_slice(),
            include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-linearized.pdf").as_slice(),
        ] {
            let mut objects = Objects::new(bytes, &Default::default());
            let trailer = strict_index(&mut objects, false).expect("header-relative xref");
            let expected = read(&bytes[14..], "", None, &Default::default(), None).unwrap().0;
            let actual = read_pages(bytes, &mut objects, trailer, true).unwrap();
            assert_eq!(actual.pages.len(), 1);
            assert_eq!(actual.page_w, expected.page_w);
            assert_eq!(actual.page_h, expected.page_h);
        }
    }

    #[test]
    fn stream_separator_preserves_payload_and_length_recovery() {
        let payload = b" \t\0\r\nBYTES";
        for padding in ["", " ", "\t", " \t "] {
            for eol in ["\r", "\n", "\r\n"] {
                for length in [payload.len(), 1] {
                    let mut bytes = format!("stream{padding}{eol}").into_bytes();
                    bytes.extend_from_slice(payload);
                    bytes.extend_from_slice(b"\nendstream endobj");
                    let raw_length = length.to_string();
                    let dict = Value::Dict(vec![(
                        b"Length".as_slice().into(),
                        Value::Word(raw_length.as_bytes().into()),
                    )]);
                    let mut objects = Objects::new(&bytes, &Default::default());
                    assert_eq!(
                        objects.stream(&dict, Cursor(&bytes)),
                        Some(if length == payload.len() { payload.as_slice() } else { b" \t\0\r\nBYTES\n" }),
                        "{padding:?}{eol:?}, length {length}"
                    );
                }
            }
        }
    }

    #[test]
    fn qpdf_stream_recovery_requires_a_suffix_boundary() {
        for marker in ["endstreamSuffix", "endstreaming", "endstream", "prefixendstream", "(endstream)"] {
            let payload = format!("q Q\n% {marker}\n0 1 0 rg 12 12 30 30 re f");
            for (length, indirect) in [1, payload.len() + 10000, payload.len()].into_iter().flat_map(|length| [false, true].map(|indirect| (length, indirect))) {
                let length_word = length.to_string();
                let head = format!("6 0 obj {length} endobj\n");
                let bytes = format!("{head}stream\n{payload}\nendstream\nendobj");
                let value = if indirect { Value::Ref((6, 0)) } else { Value::Word(length_word.as_bytes().into()) };
                let dict = Value::Dict(vec![(b"Length".as_slice().into(), value)]);
                let mut objects = Objects::new(bytes.as_bytes(), &Default::default());
                objects.xref.insert((6, 0), (Location::File(0), 0));
                objects.qpdf = true;
                let expected = if length == payload.len() {
                    payload.clone()
                } else if marker == "endstreamSuffix" || marker == "endstreaming" {
                    format!("{payload}\n")
                } else {
                    payload[..payload.find("endstream").unwrap()].to_string()
                };
                assert_eq!(objects.stream(&dict, Cursor(&bytes.as_bytes()[head.len()..])), Some(expected.as_bytes()), "{marker}, {length}, indirect={indirect}");
            }
        }
    }

    #[test]
    fn missing_endstream_recovery_is_bounded_and_budgeted() {
        for qpdf in [false, true] {
            for (bytes, length, expected) in [
                (b"stream\nq Q\nendobj\n6 0 obj << /Length 1 >> stream\nZ\nendstream endobj".as_slice(), b"3".as_slice(), Some(b"q Q\n".as_slice())),
                (b"stream\nq Q\r\n% note\nendobj", b"3", Some(b"q Q\r\n% note\n")),
                // An excessive Length can include a real endstream: keep its old recovery.
                (b"stream\nq Q\nendstream\nendobj", b"13", Some(b"q Q\n")),
                (b"stream\nq Q\nendob", b"3", None),
                (b"stream\nq Q\nendobject", b"3", None),
                (b"stream\nq Q\n6 0 obj 42 endobj", b"3", None),
                (b"stream\nq Q", b"30", None),
            ] {
                let dict = Value::Dict(vec![(b"Length".as_slice().into(), Value::Word(length.into()))]);
                let mut objects = Objects::new(bytes, &Default::default());
                objects.qpdf = qpdf;
                assert_eq!(objects.stream(&dict, Cursor(bytes)), expected, "{bytes:?}/{qpdf}");
                if expected.is_some() {
                    assert_eq!(objects.recovered_streams.len(), 1);
                    let mut low = Objects::new(bytes, &Default::default());
                    low.qpdf = qpdf;
                    low.remaining_bytes = 8;
                    assert!(low.stream(&dict, Cursor(bytes)).is_none());
                    assert!(low.recovered_streams.is_empty());
                }
            }
        }
    }

    #[test]
    fn stream_recovery_must_finish_looking_for_an_endobj_within_budget() {
        let bytes = b"stream\nx\rendstream junk endstream % comment\r\n endobj";
        let dict = Value::Dict(vec![]);
        let mut objects = Objects {
            tokens: Tokens::new(100),
            remaining_bytes: 15,
            ..Objects::new(bytes, &Default::default())
        };
        assert!(objects.stream(&dict, Cursor(bytes)).is_none());
        assert!(objects.recovered_streams.is_empty());
        // Scanning and retaining a new recovery diagnostic both consume the budget.
        objects.remaining_bytes = bytes.len();
        assert!(objects.stream(&dict, Cursor(bytes)).is_none());
        assert!(objects.recovered_streams.is_empty());
        objects.remaining_bytes = bytes.len() + std::mem::size_of::<usize>() * 4;
        assert_eq!(
            objects.stream(&dict, Cursor(bytes)),
            Some(b"x\rendstream junk ".as_slice())
        );
        assert_eq!(objects.recovered_streams.len(), 1);
        // Reading the same recovered stream again does not allocate another record.
        objects.remaining_bytes = bytes.len();
        assert_eq!(
            objects.stream(&dict, Cursor(bytes)),
            Some(b"x\rendstream junk ".as_slice())
        );
        assert_eq!(objects.recovered_streams.len(), 1);
        objects.remaining_bytes = bytes.len() + std::mem::size_of::<usize>() * 4;
        assert_eq!(
            objects.stream(&dict, Cursor(b"stream\r\nx\rendstream junk")),
            Some(b"x\r".as_slice())
        );
    }

    #[test]
    fn compressed_object_must_match_its_header_row_and_stay_within_its_span() {
        for (header, payload, number, ordinal) in [
            ("1 0 2 2 ", "42/Yes", 2, 0),
            ("1 0 2 2 ", "42/Yes", 2, 2),
            ("1 0 2 0 ", "42/Yes", 1, 0),
            ("1 0 2 2 extra ", "42/Yes", 1, 0),
            ("1 0 2 2 ", "[1] true", 1, 0),
        ] {
            let body = format!(
                "7 0 obj << /Type /ObjStm /N 2 /First {} /Length {} >> stream\n{header}{payload}\nendstream",
                header.len(),
                header.len() + payload.len()
            );
            let mut objects = Objects::new(body.as_bytes(), &Default::default());
            objects.xref.insert((7, 0), (Location::File(0), 0));
            objects.xref.insert(
                (number, 0),
                (
                    Location::Member {
                        container: 7,
                        ordinal,
                    },
                    1,
                ),
            );
            assert!(objects.object((number, 0)).is_none());
        }
    }

    #[test]
    fn binary_xref_rejects_truncated_or_oversized_rows() {
        for (w, size, data) in [
            ("1 1 0", 2, &[1, 7, 1][..]),
            ("0 0 0", 2, &[]),
            ("0 1 0", 2_000_000, &[1]),
            ("1 0 0", 1, &[3]),
        ] {
            let head = format!(
                "1 0 obj << /Size {size} /W [{w}] /Length {} >> stream\n",
                data.len()
            );
            let bytes = [head.as_bytes(), data, b"\nendstream endobj"].concat();
            let mut objects = Objects {
                tokens: Tokens::new(1000),
                remaining_bytes: 2048,
                ..Objects::new(&bytes, &Default::default())
            };
            assert!(objects.xref_revision(0, &mut |_, _| {}).is_none());
        }
    }

    #[test]
    fn positioned_text_distinguishes_paragraphs_from_adjacent_lines() {
        let stream = b"BT /F1 10 Tf 1 0 0 1 50 120 Tm (one) Tj ET
            BT 1 0 0 1 50 108 Tm (two) Tj ET
            BT 1 0 0 1 50 84 Tm (three) Tj 0 -12 Td (four) Tj ET";
        assert_eq!(
            content_text(stream, &mut Tokens::new(1000)).unwrap(),
            "one\ntwo\n\nthree\nfour"
        );
    }
}

#[cfg(test)]
#[path = "pdf_byte_limit_tests.rs"]
mod byte_limit_tests;

#[cfg(test)]
#[path = "pdf_contents_sequence_tests.rs"]
mod contents_sequence_tests;

#[cfg(test)]
#[path = "pdf_inspection_memory_tests.rs"]
mod pdf_inspection_memory_tests;

#[cfg(test)]
#[path = "pdf_text_memory_tests.rs"]
mod pdf_text_memory_tests;
