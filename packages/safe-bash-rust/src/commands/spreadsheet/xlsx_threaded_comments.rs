//! Preserve review XML, including identity, reply, mention and resolution metadata.
use super::{Sheet, Workbook};
use crate::commands::{
    spreadsheet::{
        coordinate, editor_structure::AxisEdit, xml_attribute as attr, xml_elements as elements,
    },
    structured::{self, xml},
};
use std::collections::{BTreeMap, BTreeSet};

const NS: &str = "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments";
const LIMIT: &str = "Threaded comments exceed workbook limit";

fn parse(source: &str, root: &str, work: &mut usize) -> Result<xml::Element, String> {
    *work = work
        .checked_sub(source.len().checked_mul(16).ok_or(LIMIT)?)
        .ok_or(LIMIT)?;
    let doc = xml::parse(source, None, None)?;
    doc.nodes
        .into_iter()
        .find_map(|node| match node {
            xml::Node::Element(el)
                if el.namespace == NS && el.tag.rsplit(':').next() == Some(root) =>
            {
                Some(el)
            }
            _ => None,
        })
        .ok_or_else(|| format!("Invalid XLSX {root} part"))
}

fn write(root: &xml::Element, work: &mut usize) -> Result<String, String> {
    let mut output = xml::EncodedOutput {
        bytes: Vec::new(),
        encoding: None,
        limit: *work,
    };
    structured::serialize_xml_pretty(root, false, false, xml::Escaping::Unicode, &mut output)
        .map_err(|_| LIMIT)?;
    *work = work.checked_sub(output.bytes.len()).ok_or(LIMIT)?;
    String::from_utf8(output.bytes).map_err(|_| "Invalid threaded comment XML".into())
}

pub(in super::super) fn load(
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
    root: &str,
    work: &mut usize,
) -> Result<String, String> {
    let bytes = entries
        .get(path.trim_start_matches('/'))
        .ok_or("Missing XLSX review part")?;
    *work = work
        .checked_sub(bytes.len().checked_mul(4).ok_or(LIMIT)?)
        .ok_or(LIMIT)?;
    let source = super::super::office_xml::decode(bytes)?;
    // Serialize decoded XML as UTF-8, retaining all namespace and extension data.
    write(&parse(&source, root, work)?, work)
}

pub(in super::super) fn validate(
    sheets: &[Sheet<String>],
    book: &Workbook,
    work: &mut usize,
) -> Result<(), String> {
    let mut people = BTreeSet::new();
    if let Some(source) = &book.person_list {
        let root = parse(source, "personList", work)?;
        for person in elements(&root.children, "person") {
            let id = attr(person, "id")
                .filter(|id| !id.is_empty())
                .ok_or("Missing XLSX person ID")?;
            if !people.insert(id.to_owned()) {
                return Err("Duplicate XLSX person ID".into());
            }
        }
    }
    for sheet in sheets {
        let Some(source) = &sheet.threaded_comments else {
            continue;
        };
        let root = parse(source, "ThreadedComments", work)?;
        let comments = elements(&root.children, "threadedComment");
        let mut ids = BTreeMap::new();
        for comment in &comments {
            let reference = attr(comment, "ref")
                .and_then(coordinate)
                .ok_or("Invalid XLSX threaded comment cell reference")?;
            let id = attr(comment, "id")
                .filter(|id| !id.is_empty())
                .ok_or("Missing XLSX threaded comment ID")?;
            if ids.insert(id, reference).is_some() {
                return Err("Duplicate XLSX threaded comment ID".into());
            }
            if !attr(comment, "personId").is_some_and(|id| people.contains(id)) {
                return Err("Missing XLSX threaded comment person".into());
            }
        }
        for comment in comments {
            if let Some(parent) = attr(comment, "parentId") {
                let id = attr(comment, "id").unwrap();
                if parent == id || ids.get(parent) != ids.get(id) {
                    return Err("Invalid XLSX threaded comment parent".into());
                }
            }
        }
    }
    Ok(())
}

pub(in super::super) fn edit(
    source: &str,
    edit: AxisEdit,
    work: &mut usize,
) -> Result<Option<String>, String> {
    let mut root = parse(source, "ThreadedComments", work)?;
    let mut children = Vec::new();
    for mut node in std::mem::take(&mut root.children) {
        if let xml::Node::Element(comment) = &mut node
            && comment.namespace == NS
            && comment.tag.rsplit(':').next() == Some("threadedComment")
        {
            let (row, column) = attr(comment, "ref")
                .and_then(coordinate)
                .ok_or("Invalid XLSX threaded comment cell reference")?;
            let Some(value) = edit.point(if edit.columns { column } else { row }) else {
                if edit.delta > 0 {
                    return Err("Insertion would push a threaded comment off the sheet".into());
                }
                continue;
            };
            let (row, column) = if edit.columns {
                (row, value)
            } else {
                (value, column)
            };
            let reference = comment
                .attrs
                .iter_mut()
                .find(|(name, _)| name == "ref")
                .ok_or("Missing threaded comment cell reference")?;
            reference.1 = format!("{}{}", structured::xlsx_idx_to_col_ref(column), row + 1);
        }
        children.push(node);
    }
    root.children = children;
    if elements(&root.children, "threadedComment").is_empty() {
        Ok(None)
    } else {
        write(&root, work).map(Some)
    }
}
