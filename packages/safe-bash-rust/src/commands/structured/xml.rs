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

pub(super) fn to_json(nodes: &[Node], plus: bool, force_list: &BTreeSet<String>) -> String {
    enum Part<'a> { Element(&'a Element), Key(&'a str), Text(String), Punctuation(char) }
    let mut out = String::from("{");
    let mut pending = Vec::new();
    let quote = JsonStrings::JavaScript;
    // A validated document has one root. Comments and instructions have no JSON value.
    for node in nodes {
        if let Node::Element(el) = node {
            let array = force_list.contains(&el.tag);
            if array { pending.push(Part::Punctuation(']')); }
            pending.push(Part::Element(el));
            if array { pending.push(Part::Punctuation('[')); }
            pending.push(Part::Key(&el.tag));
        }
    }
    while let Some(part) = pending.pop() {
        let el = match part {
            Part::Punctuation(c) => { out.push(c); continue; }
            Part::Text(s) => { quote.quote(s.trim_matches(xml_json_space), &mut out).unwrap(); continue; }
            Part::Key(key) => { quote.quote(key, &mut out).unwrap(); out.push(':'); continue; }
            Part::Element(el) => el,
        };
        let mut text = String::new();
        let mut groups: Vec<Vec<&Element>> = Vec::new();
        let mut indices = HashMap::new();
        for child in &el.children {
            match child {
                Node::Text(s, _) | Node::Cdata(s) => text.push_str(s),
                Node::Element(child) => {
                    let i = *indices.entry(&child.tag).or_insert_with(|| { groups.push(Vec::new()); groups.len() - 1 });
                    groups[i].push(child);
                }
                Node::Markup(_) => {}
            }
        }
        let trimmed = text.trim_matches(xml_json_space);
        if el.attrs.is_empty() && groups.is_empty() {
            if !plus && trimmed.is_empty() { out.push_str("null"); }
            else { quote.quote(trimmed, &mut out).unwrap(); }
            continue;
        }
        out.push('{');
        for (i, (key, val)) in el.attrs.iter().enumerate() {
            if i != 0 { out.push(','); }
            out.push_str(if plus { "\"+@" } else { "\"@" });
            out.push_str(key); // XML names cannot contain JSON string delimiters.
            out.push_str("\":");
            quote.quote(val, &mut out).unwrap();
        }
        pending.push(Part::Punctuation('}'));
        if !trimmed.is_empty() {
            pending.push(Part::Text(text));
            pending.push(Part::Key(if plus { "+content" } else { "#text" }));
            pending.push(Part::Punctuation(','));
        }
        for (i, group) in groups.into_iter().enumerate().rev() {
            let name = &group[0].tag;
            if group.len() == 1 && !force_list.contains(name) { pending.push(Part::Element(group[0])); }
            else {
                pending.push(Part::Punctuation(']'));
                for (j, child) in group.into_iter().enumerate().rev() {
                    pending.push(Part::Element(child));
                    if j != 0 { pending.push(Part::Punctuation(',')); }
                }
                pending.push(Part::Punctuation('['));
            }
            pending.push(Part::Key(name));
            if i != 0 || !el.attrs.is_empty() { pending.push(Part::Punctuation(',')); }
        }
    }
    out.push('}');
    out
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
