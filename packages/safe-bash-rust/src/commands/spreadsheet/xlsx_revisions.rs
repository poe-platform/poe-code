//! Retain authored change history as complete XML parts. Logs use historical
//! sheet IDs, so the editor must keep those IDs stable when writing worksheets.
use super::super::{xml_attribute as attr, xml_elements as elements};
use crate::commands::structured::xml;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub struct RevisionHistory {
    pub headers: Vec<u8>,
    pub logs: BTreeMap<String, Vec<u8>>,
    pub users: Option<Vec<u8>>,
    pub sheet_ids: Vec<u64>,
    pub last_sheet_id: u64,
}

pub(in crate::commands::spreadsheet) fn read(
    entries: &BTreeMap<String, Vec<u8>>,
    relationships: &[xml::Node],
    workbook: &[xml::Node],
    workbook_directory: &str,
    work: &mut usize,
) -> Result<Option<RevisionHistory>, String> {
    fn related<'a>(nodes: &'a [xml::Node], kind: &str) -> Option<&'a xml::Element> {
        elements(nodes, "Relationship")
            .into_iter()
            .find(|el| attr(el, "Type").and_then(|t| t.rsplit('/').next()) == Some(kind))
    }
    let Some(headers) = related(relationships, "revisionHeaders") else {
        return Ok(None);
    };
    let target = |el: &xml::Element, directory: &str| -> Result<String, String> {
        if attr(el, "TargetMode") == Some("External") {
            return Err("External revision history is not supported".into());
        }
        let path = attr(el, "Target").ok_or("Missing revision relationship target")?;
        Ok(crate::vfs::resolve_posix_path(directory, path)
            .trim_start_matches('/')
            .to_owned())
    };
    let mut read = |path: &str| -> Result<(&Vec<u8>, Vec<xml::Node>), String> {
        let bytes = entries.get(path).ok_or("Missing XLSX revision part")?;
        *work = work
            .checked_sub(
                bytes
                    .len()
                    .checked_mul(16)
                    .ok_or("Revision history exceeds limit")?
                    + 128,
            )
            .ok_or("Revision history exceeds limit")?;
        let source = super::super::office_xml::decode(bytes)?;
        let nodes = xml::parse(&source, None, None)?.nodes;
        Ok((bytes, nodes))
    };
    let path = target(headers, workbook_directory)?;
    let (bytes, headers) = read(&path)?;
    let mut history = RevisionHistory {
        headers: bytes.clone(),
        ..Default::default()
    };
    let (directory, name) = path.rsplit_once('/').unwrap_or(("", &path));
    let relpath = format!("{directory}/_rels/{name}.rels");
    let rels = if entries.contains_key(relpath.trim_start_matches('/')) {
        read(relpath.trim_start_matches('/'))?.1
    } else {
        Vec::new()
    };
    for rel in elements(&rels, "Relationship") {
        if attr(rel, "Type").and_then(|t| t.rsplit('/').next()) != Some("revisionLog") {
            return Err("Unsupported XLSX revision relationship".into());
        }
        let id = attr(rel, "Id").ok_or("Missing revision relationship ID")?;
        let (bytes, _) = read(&target(rel, directory)?)?;
        if history.logs.insert(id.to_owned(), bytes.clone()).is_some() {
            return Err("Duplicate revision relationship ID".into());
        }
    }
    for header in elements(&headers, "header") {
        if !attr(header, "id").is_some_and(|id| history.logs.contains_key(id)) {
            return Err("Missing XLSX revision log relationship".into());
        }
        if let Some(id) = attr(header, "maxSheetId").and_then(|s| s.parse().ok()) {
            history.last_sheet_id = history.last_sheet_id.max(id);
        }
    }
    for sheet in elements(&headers, "sheetId") {
        if let Some(id) = attr(sheet, "val").and_then(|s| s.parse().ok()) {
            history.last_sheet_id = history.last_sheet_id.max(id);
        }
    }
    let mut ids = BTreeSet::new();
    for sheet in elements(workbook, "sheet") {
        let id = attr(sheet, "sheetId")
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&id| id > 0 && id <= u32::MAX.into() && ids.insert(id))
            .ok_or("Invalid tracked workbook sheet ID")?;
        history.sheet_ids.push(id);
        history.last_sheet_id = history.last_sheet_id.max(id);
    }
    // The usernames relationship is relative to the workbook, not the headers.
    if let Some(users) = related(relationships, "usernames") {
        let path = target(users, workbook_directory)?;
        history.users = Some(read(&path)?.0.clone());
    }
    Ok(Some(history))
}
