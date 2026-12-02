//! External workbook parts and their offline cell caches. Never open link targets.
use super::{
    super::{
        case_fold::sheet_key, coordinate, office_xml, xml_attribute as attr,
        xml_elements as elements, xml_text as text,
    },
    Value,
};
use crate::commands::structured::xml;
use std::collections::BTreeMap;

pub struct ExternalLink {
    pub xml: String,
    pub relationships: String,
    pub sheets: BTreeMap<String, BTreeMap<(usize, usize), Value<String>>>,
}

impl ExternalLink {
    pub(in crate::commands::spreadsheet) fn from_parts(
        source: String,
        relationships: String,
        work: &mut usize,
    ) -> Result<Self, String> {
        *work = work
            .checked_sub(
                source
                    .len()
                    .saturating_add(relationships.len())
                    .saturating_mul(16),
            )
            .ok_or("External workbook cache exceeds limit")?;
        let nodes = xml::parse(&source, None, None)?.nodes;
        let rels = xml::parse(&relationships, None, None)?.nodes;
        let books = elements(&nodes, "externalBook");
        let book = books.first().ok_or("Unsupported XLSX external link")?;
        if book.namespace != "http://schemas.openxmlformats.org/spreadsheetml/2006/main" {
            return Err("Invalid XLSX external workbook namespace".into());
        }
        let id = attr(book, "id").ok_or("Missing external workbook relationship")?;
        if !elements(&rels, "Relationship").iter().any(|rel| {
            attr(rel, "Id") == Some(id)
                && attr(rel, "TargetMode") == Some("External")
                && attr(rel, "Type").is_some_and(|kind| {
                    kind.rsplit('/').next() == Some("externalLinkPath")
                        || matches!(
                            kind.strip_prefix("http://schemas.microsoft.com/office/2006/relationships/xlExternalLinkPath/"),
                            Some("xlStartup" | "xlAlternateStartup" | "xlLibrary" | "xlPathMissing")
                        )
                })
                && attr(rel, "Target").is_some_and(|v| !v.is_empty())
        }) {
            return Err("Invalid external workbook relationship".into());
        }
        let names: Vec<_> = elements(&book.children, "sheetName")
            .iter()
            .map(|node| super::super::xlsx_string::decode(attr(node, "val").unwrap_or("")))
            .collect();
        let mut sheets = BTreeMap::new();
        for data in elements(&book.children, "sheetData") {
            let index = attr(data, "sheetId")
                .and_then(|id| id.parse::<usize>().ok())
                .filter(|&id| id < names.len())
                .ok_or("Invalid external cache sheet index")?;
            if matches!(attr(data, "refreshError"), Some("1" | "true")) {
                continue;
            }
            let cells = sheets
                .entry(sheet_key(&names[index]))
                .or_insert_with(BTreeMap::new);
            for cell in elements(&data.children, "cell") {
                *work = work
                    .checked_sub(128)
                    .ok_or("External workbook cache exceeds limit")?;
                let position = attr(cell, "r")
                    .and_then(coordinate)
                    .ok_or("Invalid external cached cell")?;
                let values = elements(&cell.children, "v");
                let value = if let Some(node) = values.first() {
                    let raw = text(node);
                    match attr(cell, "t").unwrap_or("n") {
                        "n" => Value::Number(
                            raw.parse::<f64>()
                                .ok()
                                .filter(|n| n.is_finite())
                                .ok_or("Invalid external cached number")?,
                        ),
                        "b" => Value::Bool(match raw.as_str() {
                            "1" | "true" => true,
                            "0" | "false" => false,
                            _ => return Err("Invalid external cached boolean".into()),
                        }),
                        "str" => Value::Text(super::super::xlsx_string::decode(&raw)),
                        "e" => Value::Error(raw),
                        _ => return Err("Unsupported external cached cell type".into()),
                    }
                } else {
                    Value::Empty
                };
                cells.insert(position, value);
            }
        }
        Ok(Self {
            xml: source,
            relationships,
            sheets,
        })
    }
}

pub(in crate::commands::spreadsheet) fn read(
    entries: &BTreeMap<String, Vec<u8>>,
    relationships: &[xml::Node],
    workbook: &[xml::Node],
    directory: &str,
    work: &mut usize,
) -> Result<Vec<ExternalLink>, String> {
    let rels = elements(relationships, "Relationship");
    let mut links = Vec::new();
    for reference in elements(workbook, "externalReference") {
        *work = work
            .checked_sub(rels.len() + 128)
            .ok_or("External workbook cache exceeds limit")?;
        let id = attr(reference, "id").ok_or("Missing external reference ID")?;
        let rel = rels
            .iter()
            .find(|rel| {
                attr(rel, "Id") == Some(id)
                    && attr(rel, "TargetMode") != Some("External")
                    && attr(rel, "Type").and_then(|v| v.rsplit('/').next()) == Some("externalLink")
            })
            .ok_or("Missing external link relationship")?;
        let target = attr(rel, "Target").ok_or("Missing external link target")?;
        let path = crate::vfs::resolve_posix_path(directory, target);
        let (parent, name) = path.rsplit_once('/').ok_or("Invalid external link path")?;
        let relpath = format!("{parent}/_rels/{name}.rels");
        let part = |path: &str| -> Result<String, String> {
            office_xml::decode(
                entries
                    .get(path.trim_start_matches('/'))
                    .ok_or("Missing external link part")?,
            )
        };
        links.push(ExternalLink::from_parts(
            part(&path)?,
            part(&relpath)?,
            work,
        )?);
    }
    Ok(links)
}
