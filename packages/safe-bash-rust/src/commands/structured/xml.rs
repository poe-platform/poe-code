use crate::ExecutionBudget;
use super::JsonStrings;
use std::collections::{BTreeSet, HashMap};
pub use office_package_rust::xml::{Node, Element, Document, Parser, parse};

pub(super) fn validate_utf8_declaration(bytes: &[u8]) -> Result<(), String> {
    if !bytes.starts_with(b"<?xml") || !bytes.get(5).is_some_and(u8::is_ascii_whitespace) {
        return Ok(());
    }
    let Some(end) = bytes.windows(2).position(|pair| pair == b"?>") else { return Ok(()) };
    let mut attributes = &bytes[5..end];
    while let Some(equals) = attributes.iter().position(|byte| *byte == b'=') {
        let name = attributes[..equals].trim_ascii();
        let value = attributes[equals + 1..].trim_ascii_start();
        let Some((&quote, value)) = value.split_first() else { break };
        if !matches!(quote, b'\'' | b'"') { break; }
        let Some(end) = value.iter().position(|byte| *byte == quote) else { break };
        if name == b"encoding" {
            let declared = &value[..end];
            if [b"UTF-16".as_slice(), b"UTF-16LE", b"UTF-16BE"].iter()
                .any(|encoding| declared.eq_ignore_ascii_case(encoding))
            {
                return Err(format!("XML input must be valid {}", std::str::from_utf8(declared).unwrap()));
            }
            break;
        }
        attributes = &value[end + 1..];
    }
    Ok(())
}

enum Part<'a> {
    Document(&'a [Node]),
    Element(&'a Element),
    Key(String),
    Text(String),
    Array(Vec<Part<'a>>),
    Punctuation(char),
}

pub(super) fn to_json(nodes: &[Node], plus: bool, force_list: &BTreeSet<String>) -> String {
    let mut out = String::new();
    render_json(vec![Part::Document(nodes)], plus, force_list, &mut out);
    out
}

fn render_json(mut pending: Vec<Part<'_>>, plus: bool, force_list: &BTreeSet<String>, out: &mut String) {
    let quote = JsonStrings::JavaScript;
    while let Some(part) = pending.pop() {
        let (children, attrs, document) = match part {
            Part::Punctuation(c) => { out.push(c); continue; }
            Part::Text(s) => { quote.quote(&s, out).unwrap(); continue; }
            Part::Key(key) => { quote.quote(&key, out).unwrap(); out.push(':'); continue; }
            Part::Array(values) => {
                out.push('[');
                pending.push(Part::Punctuation(']'));
                for (i, value) in values.into_iter().enumerate().rev() {
                    pending.push(value);
                    if i != 0 { pending.push(Part::Punctuation(',')); }
                }
                continue;
            }
            Part::Document(nodes) => (nodes, &[][..], true),
            Part::Element(el) => (el.children.as_slice(), el.attrs.as_slice(), false),
        };
        let mut text = String::new();
        let mut segments = Vec::new();
        let mut groups: Vec<(&str, &str, Vec<Part<'_>>)> = Vec::new();
        let mut indices = HashMap::new();
        for child in children {
            let (prefix, name, value) = match child {
                Node::Text(s, _) | Node::Cdata(s) => {
                    if plus {
                        let trimmed = s.trim_matches(xml_json_space);
                        if !trimmed.is_empty() { segments.push(Part::Text(trimmed.to_owned())); }
                    } else {
                        text.push_str(s);
                    }
                    continue;
                }
                Node::Element(child) => ("", child.tag.as_str(), Part::Element(child)),
                Node::Markup(markup) if plus => {
                    let Some(instruction) = markup.strip_prefix("<?").and_then(|s| s.strip_suffix("?>")) else { continue };
                    // The parser uses one ASCII space between the target and
                    // its data; Unicode whitespace can be part of either value.
                    let (name, value) = instruction.split_once(' ').unwrap_or((instruction, ""));
                    ("+p_", name, Part::Text(value.to_owned()))
                }
                Node::Markup(_) => continue,
            };
            let i = *indices.entry((prefix, name)).or_insert_with(|| {
                groups.push((prefix, name, Vec::new()));
                groups.len() - 1
            });
            groups[i].2.push(value);
        }
        if !plus {
            let trimmed = text.trim_matches(xml_json_space);
            if !trimmed.is_empty() { segments.push(Part::Text(trimmed.to_owned())); }
        }
        let content = match segments.len() {
            0 => None,
            1 => segments.pop(),
            _ => Some(Part::Array(segments)),
        };
        if !document && attrs.is_empty() && groups.is_empty() {
            if let Some(content) = content { pending.push(content); }
            else { out.push_str("null"); }
            continue;
        }
        let mut fields = Vec::new();
        let mut content = content;
        if plus && let Some(content) = content.take() {
            fields.push(("+content".to_owned(), content));
        }
        for (key, value) in attrs {
            fields.push((format!("{}{key}", if plus { "+@" } else { "@" }), Part::Text(value.clone())));
        }
        for (prefix, name, mut values) in groups {
            let value = if values.len() == 1 && !force_list.contains(name) {
                values.pop().unwrap()
            } else {
                Part::Array(values)
            };
            fields.push((format!("{prefix}{name}"), value));
        }
        if let Some(content) = content {
            fields.push(("#text".to_owned(), content));
        }
        out.push('{');
        pending.push(Part::Punctuation('}'));
        for (i, (key, value)) in fields.into_iter().enumerate().rev() {
            pending.push(value);
            pending.push(Part::Key(key));
            if i != 0 { pending.push(Part::Punctuation(',')); }
        }
    }
}

fn xml_json_space(c: char) -> bool {
    c == '\u{feff}' || c != '\u{85}' && c.is_whitespace()
}

#[derive(Clone, Copy)]
pub(in crate::commands) enum Escaping {
    Ascii,
    Unicode,
    Canonical,
    Utf16,
    SingleByte,
}

impl Escaping {
    pub fn text(self, value: &str, low: Option<u16>) -> String {
        let Some(unit) = low else { return self.escape(value, false) };
        let tail = &value[char::REPLACEMENT_CHARACTER.len_utf8()..];
        let prefix = match self {
            Self::Ascii => format!("&#x{unit:X};"),
            Self::SingleByte => format!("&#{unit};"),
            // XML cannot contain NUL. Preserve this raw UTF-16 unit across the
            // string serializer until the encoder writes it to the byte stream.
            Self::Utf16 => format!("\0{}", char::from_u32(u32::from(unit) - 0xdc00 + 1).unwrap()),
            Self::Unicode | Self::Canonical => char::REPLACEMENT_CHARACTER.to_string(),
        };
        prefix + &self.escape(tail, false)
    }

    pub fn escape(self, text: &str, attr: bool) -> String {
        use std::fmt::Write;
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' if !attr || !matches!(self, Self::Canonical) => out.push_str("&gt;"),
                '"' if attr => out.push_str("&quot;"),
                '\r' | '\t' | '\n' if attr || c == '\r' => {
                    if matches!(self, Self::Canonical) {
                        write!(out, "&#x{:X};", c as u32).unwrap();
                    } else {
                        write!(out, "&#{};", c as u32).unwrap();
                    }
                }
                c if !c.is_ascii() && matches!(self, Self::Ascii) => {
                    write!(out, "&#x{:X};", c as u32).unwrap()
                }
                c => out.push(c),
            }
        }
        out
    }
}

pub(in crate::commands) struct EncodedOutput<'a> {
    pub bytes: Vec<u8>,
    pub encoding: Option<&'a str>,
    pub limit: usize,
}

impl std::fmt::Write for EncodedOutput<'_> {
    fn write_str(&mut self, text: &str) -> std::fmt::Result {
        let first = self.bytes.is_empty();
        let mut append = |part: &[u8]| {
            if part.len() > self.limit - self.bytes.len() { return Err(std::fmt::Error); }
            self.bytes.extend_from_slice(part);
            Ok(())
        };
        match self.encoding {
            Some(enc @ ("UTF-16" | "UTF-16LE" | "UTF-16BE")) => {
                if enc == "UTF-16" && first { append(&[0xff, 0xfe])?; }
                let mut units = text.encode_utf16();
                while let Some(unit) = units.next() {
                    let unit = if unit == 0 { 0xdc00 + units.next().unwrap() - 1 } else { unit };
                    let bytes = if enc == "UTF-16BE" { unit.to_be_bytes() } else { unit.to_le_bytes() };
                    append(&bytes)?;
                }
            }
            Some(enc @ ("US-ASCII" | "ISO-8859-1")) if !text.is_ascii() => {
                let ceiling = if enc == "US-ASCII" { 127 } else { 255 };
                for c in text.chars() {
                    if c as u32 <= ceiling { append(&[c as u8])?; }
                    else { append(format!("&#{};", c as u32).as_bytes())?; }
                }
            }
            _ => append(text.as_bytes())?,
        }
        Ok(())
    }
}

pub(super) fn resolve_output<'a>(
    fs: &'a dyn crate::vfs::fuse::FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<crate::vfs::fuse_runtime::FusePublicationTarget<'a>, String> {
    if path == "/" { return Err("EISDIR: illegal operation on a directory '/'".into()); }
    crate::vfs::fuse_runtime::resolve_fuse_publication_target(
        fs, &crate::vfs::stream_string_to_bytes(path), &budget.fuse_path_options(path)?,
    ).map_err(|e| crate::commands::coreutils::stream_file_error(e, "lookup", path))
}

pub(super) fn write_output(
    fs: &dyn crate::vfs::fuse::FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    mut target: crate::vfs::fuse_runtime::FusePublicationTarget<'_>,
    bytes: &[u8],
) -> Result<(), String> {
    use crate::vfs::fuse::{FuseMutationOptions, FusePublicationOptions};
    use crate::vfs::fuse_runtime::run_fuse_future;
    use crate::vfs::VfsEntryKind;

    let operation = budget.fuse_path_options(path)?.operation;
    if let Some(entry) = &target.entry {
        if entry.stat.metadata.kind != VfsEntryKind::File {
            return Err(if entry.stat.metadata.kind == VfsEntryKind::Directory {
                format!("EISDIR: illegal operation on a directory '{path}'")
            } else {
                format!("EINVAL: invalid argument '{path}'")
            });
        }
        if !entry.stat.preserve_identity_publication {
            return Err(format!("ENOTSUP: operation not supported, publish '{path}'"));
        }
    } else if !fs.getattr(target.parent, None, &crate::vfs::fuse::FuseGetattrOptions {
        operation: operation.clone(), expected: None,
    })?.atomic_publication {
        return Err(format!("ENOTSUP: operation not supported, publish '{path}'"));
    }
    let options = FusePublicationOptions {
        mutation: FuseMutationOptions { operation, ancestors: &target.ancestors, ..Default::default() },
        expected: target.expected_revision()?,
        mode: Some(target.entry.as_ref().map_or(0o666, |entry| entry.stat.metadata.mode & 0o7777)),
        preserve_identity: target.entry.is_some(),
        ..Default::default()
    };
    budget.add_output_bytes(bytes.len())?;
    let result = run_fuse_future(fs.publish(
        target.parent, &target.name, Box::new(crate::commands::FuseBytesSource::new(bytes)), &options,
    )).and_then(|published| fs.forget(published.entry.ino, 1))
        .map_err(|error| crate::commands::coreutils::stream_file_error(
            error, "publish", &crate::vfs::bytes_to_stream_string(&target.name),
        ));
    result.and(target.forget())
}

// Shared by whole-document XML commands and xq's item stream.
#[derive(Default)]
pub(super) struct Decoder {
    pub encoding: Option<&'static str>,
    bytes: Vec<u8>,
    started: bool,
}

impl Decoder {
    pub fn decode(&mut self, part: &[u8]) -> Result<String, String> {
        self.bytes.extend_from_slice(part);
        let bytes = &mut self.bytes;
        if self.encoding.is_none() {
            let declaration_start = bytes.len().saturating_sub(part.len() + 1);
            if b"<?xml".starts_with(bytes)
                || bytes.starts_with(b"<?xml")
                    && bytes.get(5).is_some_and(u8::is_ascii_whitespace)
                    && !bytes[declaration_start..]
                        .windows(2)
                        .any(|pair| pair == b"?>")
                || bytes.len() == 1 && matches!(bytes[0], 0xff | 0xfe)
            {
                return Ok(String::new());
            }
            validate_utf8_declaration(bytes)?;
            self.encoding = Some(if bytes.starts_with(&[0xff, 0xfe]) {
                "UTF-16LE"
            } else if bytes.starts_with(&[0xfe, 0xff]) {
                "UTF-16BE"
            } else {
                "UTF-8"
            });
        }
        let invalid = || format!("XML input must be valid {}", self.encoding.unwrap());
        let (end, mut text) = if self.encoding == Some("UTF-8") {
            let end = match std::str::from_utf8(bytes) {
                Ok(_) => bytes.len(),
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => return Err(invalid()),
            };
            (end, std::str::from_utf8(&bytes[..end]).unwrap().to_owned())
        } else {
            let unit = |pair: &[u8]| {
                if self.encoding == Some("UTF-16LE") {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            };
            let mut end = bytes.len() & !1;
            if end >= 2 && (0xd800..=0xdbff).contains(&unit(&bytes[end - 2..end])) {
                end -= 2;
            }
            let text = char::decode_utf16(
                bytes[..end]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| unit(pair)),
            )
            .collect::<Result<String, _>>()
            .map_err(|_| invalid())?;
            (end, text)
        };
        if !self.started && !text.is_empty() {
            self.started = true;
            if text.starts_with('\u{feff}') {
                text.drain(..3);
            }
        }
        bytes.drain(..end);
        Ok(text)
    }

    pub fn finish(&mut self) -> Result<String, String> {
        if self.encoding.is_none() {
            return String::from_utf8(std::mem::take(&mut self.bytes))
                .map_err(|_| "XML input must be valid UTF-8".to_owned());
        }
        if !self.bytes.is_empty() {
            return Err(format!(
                "XML input must be valid {}",
                self.encoding.unwrap()
            ));
        }
        Ok(String::new())
    }
}

pub(super) struct Items<'a> {
    read: crate::vfs::ChunkReader<'a>,
    parser: Option<Parser<'static>>,
    decoder: Decoder,
    bytes: Vec<u8>,
    byte_at: usize,
    text: String,
    text_at: usize,
}

impl<'a> Items<'a> {
    pub fn new(read: crate::vfs::ChunkReader<'a>, depth: usize) -> Self {
        let mut parser = Parser::new(Some("UTF-8"), None, true);
        parser.item_depth = depth;
        Self {
            read,
            parser: Some(parser),
            decoder: Decoder::default(),
            bytes: Vec::new(),
            byte_at: 0,
            text: String::new(),
            text_at: 0,
        }
    }

    pub fn next(
        &mut self,
        remaining: &mut usize,
        budget: &ExecutionBudget,
        force_list: &BTreeSet<String>,
    ) -> Result<Option<String>, String> {
        while let Some(parser) = &mut self.parser {
            budget.check_cancelled()?;
            if let Some(Node::Element(item)) = parser.take_items().pop() {
                let mut json = String::new();
                render_json(vec![Part::Element(&item)], false, force_list, &mut json);
                json.push('\n');
                return Ok(Some(json));
            }
            if self.text_at < self.text.len() {
                // A completed element always ends at '>'. Stop there so jq can
                // consume it before parsing a later item or malformed tail.
                let rest = &self.text[self.text_at..];
                let count = rest.find('>').map_or(rest.len(), |n| n + 1);
                parser.feed(&rest[..count])?;
                self.text_at += count;
                continue;
            }
            if self.byte_at == self.bytes.len() {
                (self.read)(&mut self.bytes)?;
                self.byte_at = 0;
                *remaining = remaining.checked_sub(self.bytes.len()).ok_or_else(|| {
                    budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    ))
                })?;
                if self.bytes.is_empty() {
                    parser.feed(&self.decoder.finish()?)?;
                    self.parser.take().unwrap().finish()?;
                    return Ok(None);
                }
            }
            let end = (self.byte_at + 4096).min(self.bytes.len());
            self.text = self.decoder.decode(&self.bytes[self.byte_at..end])?;
            self.byte_at = end;
            self.text_at = 0;
            parser.expected_encoding = self.decoder.encoding;
        }
        Ok(None)
    }
}
