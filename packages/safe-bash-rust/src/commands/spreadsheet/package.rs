//! Lossless XLSX package syntax. Compressed records remain separate named parts;
//! XML is decoded only when inspected or edited, without duplicating it in JSON.
use crate::commands::{
    archive::{TarEntry, base64_encode},
    codecs,
};
use mcp_protocol_rust::{
    formats,
    json::{self, Value as Json},
};
use std::{borrow::Cow, collections::BTreeSet};

#[derive(Clone)]
struct Part {
    name: String,
    offset: usize,
    local: Vec<u8>,
    central: Vec<u8>,
    replacement: Option<Vec<u8>>,
}

#[derive(Clone)]
pub struct XlsxPackage {
    prefix: Vec<u8>,
    parts: Vec<Part>,
    end: Vec<u8>,
    pub(super) projection: Option<[u8; 32]>,
}

fn string(s: &str) -> Json {
    Json::String(s.encode_utf16().collect())
}
fn object(fields: impl IntoIterator<Item = (&'static str, Json)>) -> Json {
    Json::Object(
        fields
            .into_iter()
            .map(|(k, v)| (k.encode_utf16().collect(), v))
            .collect(),
    )
}
fn text(value: Option<&Json>) -> Result<String, String> {
    match value {
        Some(Json::String(s)) => String::from_utf16(s).map_err(|_| "Invalid package text".into()),
        _ => Err("Expected package text".into()),
    }
}
fn bytes(value: Option<&Json>, remaining: &mut usize) -> Result<Vec<u8>, String> {
    let Some(Json::String(s)) = value else {
        return Err("Expected package bytes".into());
    };
    *remaining = remaining
        .checked_sub(s.len())
        .ok_or("XLSX package exceeds limit")?;
    if !formats::is_base64(s) {
        return Err("Invalid package base64".into());
    }
    formats::base64_decode(&String::from_utf16(s).map_err(|_| "Invalid package base64")?)
}

impl XlsxPackage {
    pub fn parse(bytes: &[u8], limit: usize) -> Result<Self, String> {
        let mut remaining = limit
            .checked_sub(bytes.len())
            .ok_or("XLSX package exceeds limit")?;
        let (members, _) = codecs::zip_directory(bytes.len(), |r| Ok(Cow::Borrowed(&bytes[r])))?;
        if members.is_empty() {
            return Err("XLSX package is empty".into());
        }
        let start = members.iter().map(|m| m.local_start).min().unwrap();
        let end = members.iter().map(|m| m.central.end).max().unwrap();
        let mut names = BTreeSet::new();
        let mut parts = Vec::new();
        for member in members {
            if !matches!(member.method, 0 | 8) || !names.insert(member.name.clone()) {
                return Err("Invalid or duplicate XLSX package member".into());
            }
            remaining = remaining
                .checked_sub(member.size)
                .and_then(|n| n.checked_sub(member.name.len() + 256))
                .ok_or("XLSX package exceeds limit")?;
            // Validate CRC and compressed bounds before retaining any record.
            member.decode(Cow::Borrowed(&bytes[member.payload.clone()]), None)?;
            parts.push(Part {
                name: member.name,
                offset: member.local_start,
                local: bytes[member.local_start..member.end].to_vec(),
                central: bytes[member.central].to_vec(),
                replacement: None,
            });
        }
        Ok(Self {
            prefix: bytes[..start].to_vec(),
            parts,
            end: bytes[end..].to_vec(),
            projection: None,
        })
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.parts.iter().map(|p| p.name.as_str())
    }

    fn original(&self, limit: usize) -> Result<Vec<u8>, String> {
        let initial = self
            .prefix
            .len()
            .checked_add(self.end.len())
            .ok_or("XLSX size overflow")?;
        let size = self
            .parts
            .iter()
            .try_fold(initial, |size, p| {
                size.checked_add(p.local.len())?
                    .checked_add(p.central.len())
            })
            .ok_or("XLSX size overflow")?;
        if size > limit {
            return Err("XLSX package exceeds limit".into());
        }
        let mut result = Vec::with_capacity(size);
        result.extend_from_slice(&self.prefix);
        let mut parts: Vec<_> = self.parts.iter().collect();
        parts.sort_by_key(|p| p.offset);
        for part in parts {
            if part.offset != result.len() {
                return Err("Invalid XLSX part offset".into());
            }
            result.extend_from_slice(&part.local);
        }
        for part in &self.parts {
            result.extend_from_slice(&part.central);
        }
        result.extend_from_slice(&self.end);
        Ok(result)
    }

    pub fn part(&self, name: &str, limit: usize) -> Result<Vec<u8>, String> {
        let part = self
            .parts
            .iter()
            .find(|p| p.name == name)
            .ok_or("Missing XLSX part")?;
        if let Some(bytes) = &part.replacement {
            if bytes.len() > limit {
                return Err("XLSX part exceeds limit".into());
            }
            return Ok(bytes.clone());
        }
        let original = self.original(limit)?;
        let (members, _) =
            codecs::zip_directory(original.len(), |r| Ok(Cow::Borrowed(&original[r])))?;
        let member = members
            .iter()
            .find(|m| m.name == name)
            .ok_or("Missing XLSX part")?;
        if member.size > limit {
            return Err("XLSX part exceeds limit".into());
        }
        Ok(member
            .decode(Cow::Borrowed(&original[member.payload.clone()]), None)?
            .into_owned())
    }

    pub fn xml(
        &self,
        name: &str,
        limit: usize,
    ) -> Result<office_package_rust::xml::Document, String> {
        let bytes = self.part(name, limit)?;
        if bytes.len() > limit / 16 {
            return Err("XLSX XML exceeds limit".into());
        }
        let text = super::office_xml::decode(&bytes)?;
        office_package_rust::xml::parse(&text, None, None)
    }

    pub fn replace_part(
        &mut self,
        name: &str,
        content: Vec<u8>,
        limit: usize,
    ) -> Result<(), String> {
        if content.len() > limit {
            return Err("XLSX part exceeds limit".into());
        }
        if name.ends_with(".xml") || name.ends_with(".rels") {
            if content.len() > limit / 16 {
                return Err("XLSX XML exceeds limit".into());
            }
            let text = super::office_xml::decode(&content)?;
            office_package_rust::xml::parse(&text, None, None)?;
        }
        if self.part(name, limit)? == content {
            return Ok(());
        }
        let index = self
            .parts
            .iter()
            .position(|p| p.name == name)
            .ok_or("Missing XLSX part")?;
        self.parts[index].replacement = Some(content);
        let rewritten = self
            .write(limit)
            .and_then(|bytes| Self::parse(&bytes, limit));
        self.parts[index].replacement = None;
        let mut rewritten = rewritten?;
        rewritten.projection = self.projection;
        *self = rewritten;
        Ok(())
    }

    pub fn write(&self, limit: usize) -> Result<Vec<u8>, String> {
        let original = self.original(limit)?;
        if self.parts.iter().all(|p| p.replacement.is_none()) {
            return Ok(original);
        }
        let (members, _) =
            codecs::zip_directory(original.len(), |r| Ok(Cow::Borrowed(&original[r])))?;
        let mut local_order: Vec<_> = (0..self.parts.len()).collect();
        local_order.sort_by_key(|&i| self.parts[i].offset);
        let mut result = self.prefix.clone();
        let mut central = vec![Vec::new(); self.parts.len()];
        for i in local_order {
            let part = &self.parts[i];
            let member = &members[i];
            let (local, mut header, offset64) = if let Some(content) = &part.replacement {
                let entry = TarEntry {
                    name: part.name.clone(),
                    typeflag: member.typeflag,
                    mode: member.mode,
                    mtime_ns: member.mtime as i128 * 1_000_000_000,
                    atime_ns: member.atime.map(|t| t as i128 * 1_000_000_000),
                    uid: 0,
                    gid: 0,
                    linkname: String::new(),
                    content: content.clone(),
                };
                let zip = codecs::serialize_zip_archive(&[entry]);
                let (new, _) = codecs::zip_directory(zip.len(), |r| Ok(Cow::Borrowed(&zip[r])))?;
                (
                    zip[new[0].local_start..new[0].end].to_vec(),
                    zip[new[0].central.clone()].to_vec(),
                    new[0].offset64,
                )
            } else {
                (part.local.clone(), part.central.clone(), member.offset64)
            };
            if let Some(field) = offset64 {
                header[field..field + 8].copy_from_slice(&(result.len() as u64).to_le_bytes());
            } else {
                let offset = u32::try_from(result.len()).map_err(|_| "XLSX offset overflow")?;
                header[42..46].copy_from_slice(&offset.to_le_bytes());
            }
            if result.len().saturating_add(local.len()) > limit {
                return Err("XLSX package exceeds limit".into());
            }
            result.extend_from_slice(&local);
            central[i] = header;
        }
        let offset = result.len();
        for header in central {
            if result.len().saturating_add(header.len()) > limit {
                return Err("XLSX package exceeds limit".into());
            }
            result.extend_from_slice(&header);
        }
        let size = result.len() - offset;
        let mut end = self.end.clone();
        let eocd = if end.starts_with(b"PK\x06\x06") {
            end[40..48].copy_from_slice(&(size as u64).to_le_bytes());
            end[48..56].copy_from_slice(&(offset as u64).to_le_bytes());
            end[64..72].copy_from_slice(&(result.len() as u64).to_le_bytes());
            76
        } else {
            0
        };
        for (at, n) in [(12, size), (16, offset)] {
            let field = &mut end[eocd + at..eocd + at + 4];
            if field != [255; 4] {
                field.copy_from_slice(
                    &u32::try_from(n)
                        .map_err(|_| "XLSX size overflow")?
                        .to_le_bytes(),
                );
            }
        }
        if result.len().saturating_add(end.len()) > limit {
            return Err("XLSX package exceeds limit".into());
        }
        result.extend_from_slice(&end);
        Ok(result)
    }

    pub fn to_json(&self) -> Json {
        let mut result = object([
            ("prefix", string(&base64_encode(&self.prefix))),
            ("end", string(&base64_encode(&self.end))),
            (
                "parts",
                Json::Array(
                    self.parts
                        .iter()
                        .map(|p| {
                            let mut fields = vec![
                                ("name", string(&p.name)),
                                ("offset", Json::Number(p.offset as f64)),
                                ("local", string(&base64_encode(&p.local))),
                                ("central", string(&base64_encode(&p.central))),
                            ];
                            if let Some(content) = &p.replacement {
                                fields.push(("content", string(&base64_encode(content))));
                            }
                            object(fields)
                        })
                        .collect(),
                ),
            ),
        ]);
        if let (Some(hash), Json::Object(fields)) = (&self.projection, &mut result) {
            fields.push((
                "projection".encode_utf16().collect(),
                string(&base64_encode(hash)),
            ));
        }
        result
    }

    pub fn from_json(value: &Json, limit: usize) -> Result<Self, String> {
        let mut remaining = limit;
        let prefix = bytes(value.get("prefix"), &mut remaining)?;
        let end = bytes(value.get("end"), &mut remaining)?;
        let Some(Json::Array(entries)) = value.get("parts") else {
            return Err("Expected XLSX parts".into());
        };
        let mut parts = Vec::new();
        for entry in entries {
            remaining = remaining
                .checked_sub(256)
                .ok_or("XLSX package exceeds limit")?;
            let name = text(entry.get("name"))?;
            remaining = remaining
                .checked_sub(name.len())
                .ok_or("XLSX package exceeds limit")?;
            let offset = match entry.get("offset") {
                Some(Json::Number(n)) if *n >= 0. && *n <= limit as f64 && n.fract() == 0. => {
                    *n as usize
                }
                _ => return Err("Invalid XLSX part offset".into()),
            };
            parts.push(Part {
                name,
                offset,
                local: bytes(entry.get("local"), &mut remaining)?,
                central: bytes(entry.get("central"), &mut remaining)?,
                replacement: None,
            });
        }
        let candidate = Self {
            prefix,
            parts,
            end,
            projection: None,
        };
        let original = candidate.original(limit)?;
        let mut validated = Self::parse(&original, limit)?;
        for (a, b) in candidate.parts.iter().zip(&validated.parts) {
            if a.name != b.name
                || a.offset != b.offset
                || a.local != b.local
                || a.central != b.central
            {
                return Err("XLSX part metadata disagrees with its ZIP record".into());
            }
        }
        if candidate.parts.len() != validated.parts.len()
            || candidate.prefix != validated.prefix
            || candidate.end != validated.end
        {
            return Err("Invalid XLSX package structure".into());
        }
        for (entry, part) in entries.iter().zip(&candidate.parts) {
            if let Some(content) = entry.get("content") {
                validated.replace_part(&part.name, bytes(Some(content), &mut remaining)?, limit)?;
            }
        }
        if let Some(hash) = value.get("projection") {
            validated.projection = Some(
                bytes(Some(hash), &mut remaining)?
                    .try_into()
                    .map_err(|_| "Invalid XLSX projection hash")?,
            );
        }
        Ok(validated)
    }
}

impl super::Spreadsheet {
    /// Whether the authored model still matches its retained XLSX package.
    pub fn has_unchanged_xlsx(&self) -> bool {
        self.source_package
            .as_ref()
            .is_some_and(|package| package.projection == Some(self.projection_hash())
                // Saved documents from before coordinate canonicalization used
                // the original sequence. Keep those matching packages usable.
                || package.projection == Some(crate::commands::archive::sha256_bytes(
                    json::stringify(&self.model_json()).as_bytes())))
    }
    pub(super) fn projection_hash(&self) -> [u8; 32] {
        let mut model = self.model_json();
        // Notes are keyed by cell in collaborative documents. Their list order
        // changes on reopening (e.g. column 10 sorts before column 2), without
        // changing their meaning. Fingerprint their coordinates and contents.
        if let Json::Object(fields) = &mut model {
            if let Some((_, Json::Array(sheets))) = fields.iter_mut()
                .find(|(key, _)| key.iter().copied().eq("sheets".encode_utf16())) {
                for sheet in sheets {
                    if let Json::Object(fields) = sheet {
                        if let Some((_, Json::Array(rules))) = fields.iter_mut()
                            .find(|(key, _)| key.iter().copied().eq("ignored_errors".encode_utf16())) {
                            for rule in rules { if let Json::Object(fields) = rule {
                                fields.retain(|(key, _)| !key.iter().copied().eq("uid".encode_utf16()));
                            } }
                        }

                        if let Some((_, Json::Array(notes))) = fields.iter_mut()
                            .find(|(key, _)| key.iter().copied().eq("comments".encode_utf16())) {
                            let coordinate = |note: &Json, field| match note.get(field) {
                                Some(Json::Number(n)) => *n,
                                _ => unreachable!("typed note coordinate"),
                            };
                            notes.sort_by(|a, b| coordinate(a, "row").total_cmp(&coordinate(b, "row"))
                                .then_with(|| coordinate(a, "column").total_cmp(&coordinate(b, "column"))));
                        }
                    }
                }
            }
        }
        crate::commands::archive::sha256_bytes(json::stringify(&model).as_bytes())
    }
}
