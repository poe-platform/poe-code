//! Worksheet form-control bindings and their dependent package resources.
use super::{Drawing, model::Sheet};
use crate::commands::{archive::office_xml, structured};
use office_package_rust::xml::{self, Element, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const STRICT: &str = "http://purl.oclc.org/ooxml/spreadsheetml/main";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const LIMIT: &str = "Worksheet controls exceed their limit";
fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn root(nodes: &[Node]) -> Result<&Element, String> {
    nodes
        .iter()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .ok_or_else(|| "Missing control XML root".into())
}
fn serialize(e: &Element) -> Result<Vec<u8>, String> {
    let mut s = String::new();
    structured::serialize_xml_pretty(e, false, false, structured::xml::Escaping::Unicode, &mut s)
        .map_err(|_| LIMIT)?;
    Ok(s.into_bytes())
}
fn rel_path(path: &str) -> String {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    format!(
        "{}{name}.rels",
        if dir.is_empty() {
            "_rels/".into()
        } else {
            format!("{dir}/_rels/")
        }
    )
}
fn select(e: &Element) -> Option<Element> {
    if matches!(e.namespace.as_str(), MAIN | STRICT) && local(e) == "controls" {
        return Some(e.clone());
    }
    if e.namespace != MC || !matches!(local(e), "AlternateContent" | "Choice" | "Fallback") {
        return None;
    }
    let children = e
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) => select(e).map(Node::Element),
            _ => None,
        })
        .collect::<Vec<_>>();
    if children.is_empty() {
        return None;
    }
    let mut selected = e.clone();
    selected.children = children;
    // An empty fallback deliberately hides newer controls in older readers.
    for (i, n) in e.children.iter().enumerate() {
        if let Node::Element(child) = n
            && child.namespace == MC
            && local(child) == "Fallback"
            && !child.children.iter().any(|n| matches!(n, Node::Element(_)))
        {
            selected
                .children
                .insert(i.min(selected.children.len()), Node::Element(child.clone()));
        }
    }
    Some(selected)
}
pub(super) fn validate_root(e: &Element) -> Result<(), String> {
    if !matches!(e.namespace.as_str(), MAIN | STRICT)
        || local(e) != "worksheet"
        || e.attrs
            .iter()
            .any(|(k, _)| k != "xmlns" && !k.starts_with("xmlns:"))
        || e.children.is_empty()
    {
        return Err("Invalid worksheet control graph".into());
    }
    fn valid(e: &Element) -> bool {
        matches!(e.namespace.as_str(), MAIN | STRICT) && local(e) == "controls"
            || e.namespace == MC
                && matches!(local(e), "AlternateContent" | "Choice" | "Fallback")
                && e.children.iter().all(|n| match n {
                    Node::Element(e) => valid(e),
                    _ => true,
                })
    }
    if !e.children.iter().all(|n| match n {
        Node::Element(e) => valid(e),
        _ => true,
    }) {
        return Err("Invalid worksheet control graph".into());
    }
    Ok(())
}
fn visit_relationships(
    e: &mut Element,
    inherited: &BTreeMap<String, String>,
    visit: &mut impl FnMut(&mut String) -> Result<(), String>,
) -> Result<(), String> {
    let mut namespaces = inherited.clone();
    for (k, v) in &e.attrs {
        if let Some(prefix) = k.strip_prefix("xmlns:") {
            namespaces.insert(prefix.into(), v.clone());
        }
    }
    for (k, v) in &mut e.attrs {
        if let Some((prefix, "id")) = k.split_once(':')
            && namespaces.get(prefix).is_some_and(|ns| {
                matches!(
                    ns.as_str(),
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                        | "http://purl.oclc.org/ooxml/officeDocument/relationships"
                )
            })
        {
            visit(v)?;
        }
    }
    for n in &mut e.children {
        if let Node::Element(child) = n {
            visit_relationships(child, &namespaces, visit)?;
        }
    }
    Ok(())
}
pub(super) fn read(
    nodes: &[Node],
    relations: &[Node],
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
    work: &mut usize,
) -> Result<Option<Drawing>, String> {
    let source = root(nodes)?;
    let children = source
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) => select(e).map(Node::Element),
            _ => None,
        })
        .collect::<Vec<_>>();
    if children.is_empty() {
        return Ok(None);
    }
    let mut binding = Element {
        tag: source.tag.clone(),
        namespace: source.namespace.clone(),
        attrs: source
            .attrs
            .iter()
            .filter(|(k, _)| k == "xmlns" || k.starts_with("xmlns:"))
            .cloned()
            .collect(),
        children,
        self_closing: false,
    };
    let mut ids = BTreeSet::new();
    visit_relationships(&mut binding, &BTreeMap::new(), &mut |id| {
        ids.insert(id.clone());
        Ok(())
    })?;
    let mut rels = Element {
        tag: "Relationships".into(),
        namespace: REL.into(),
        attrs: vec![("xmlns".into(), REL.into())],
        children: Vec::new(),
        self_closing: false,
    };
    let mut pending = Vec::new();
    if !ids.is_empty() {
        let source_rels = root(relations).map_err(|_| "Missing worksheet control relationship")?;
        for node in &source_rels.children {
            let Node::Element(relation) = node else {
                continue;
            };
            let Some(id) = attr(relation, "Id") else {
                continue;
            };
            if !ids.remove(id) {
                continue;
            }
            let target = attr(relation, "Target").ok_or("Missing control relationship target")?;
            if attr(relation, "Type").is_none() {
                return Err("Missing control relationship type".into());
            }
            if attr(relation, "TargetMode") != Some("External") {
                let directory = path.rsplit_once('/').map_or("", |(dir, _)| dir);
                pending.push(
                    crate::vfs::resolve_posix_path(&format!("/{directory}"), target)
                        .trim_start_matches('/')
                        .into(),
                );
            }
            let mut relation = relation.clone();
            for (k, v) in &source_rels.attrs {
                if k.starts_with("xmlns:") && !relation.attrs.iter().any(|(own, _)| own == k) {
                    relation.attrs.push((k.clone(), v.clone()));
                }
            }
            rels.children.push(Node::Element(relation));
        }
        if !ids.is_empty() {
            return Err("Missing worksheet control relationship".into());
        }
    }
    let bytes = serialize(&binding)?;
    let rel_bytes = serialize(&rels)?;
    *work = work
        .checked_sub((bytes.len() + rel_bytes.len()).saturating_mul(16))
        .ok_or(LIMIT)?;
    let mut graph = Drawing {
        root: path.trim_start_matches('/').into(),
        parts: BTreeMap::new(),
    };
    graph.parts.insert(
        graph.root.clone(),
        (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml".into(),
            std::sync::Arc::new(bytes),
        ),
    );
    if !rels.children.is_empty() {
        graph.parts.insert(
            rel_path(&graph.root),
            (
                "application/vnd.openxmlformats-package.relationships+xml".into(),
                std::sync::Arc::new(rel_bytes),
            ),
        );
    }
    graph.read_parts(entries, pending, work)?;
    graph.validate()?;
    Ok(Some(graph))
}
pub(super) fn write(
    graph: &Drawing,
    sheet: usize,
    sheets: &[Sheet<String>],
    checkboxes: &[super::FormCheckbox],
    work: &mut usize,
) -> Result<(String, String, Vec<(String, String, Vec<u8>)>), String> {
    let mut graph = graph.clone();
    if let Some(state) = &sheets[sheet - 1].control_state {
        state.apply(&mut graph, false, &sheets[sheet - 1], work)?;
    }
    super::form_checkboxes::apply(&mut graph, false, checkboxes, work)?;
    let (path, exported) = graph.export(&format!("xl/controls/sheet{sheet}"), work)?;
    let mut binding = None;
    let mut relations = None;
    let mut parts = Vec::new();
    for (name, kind, bytes) in exported {
        if name == path {
            binding =
                Some(root(&xml::parse(&office_xml::decode(&bytes)?, None, None)?.nodes)?.clone());
        } else if name == rel_path(&path) {
            relations =
                Some(root(&xml::parse(&office_xml::decode(&bytes)?, None, None)?.nodes)?.clone());
        } else {
            parts.push((name, kind, bytes));
        }
    }
    let mut binding = binding.ok_or("Missing worksheet control bindings")?;
    let mut ids = BTreeMap::new();
    let mut rel_xml = String::new();
    if let Some(relations) = relations {
        for (index, node) in relations.children.iter().enumerate() {
            let Node::Element(relation) = node else {
                continue;
            };
            let old = attr(relation, "Id").ok_or("Missing control relationship ID")?;
            let new = format!("control{index}");
            ids.insert(old.to_owned(), new.clone());
            let mut relation = relation.clone();
            for (k, v) in &mut relation.attrs {
                if k == "Id" {
                    *v = new.clone();
                }
            }
            for (k, v) in &relations.attrs {
                if (k == "xmlns" || k.starts_with("xmlns:"))
                    && !relation.attrs.iter().any(|(own, _)| own == k)
                {
                    relation.attrs.push((k.clone(), v.clone()));
                }
            }
            rel_xml.push_str(
                std::str::from_utf8(&serialize(&relation)?)
                    .map_err(|_| "Invalid control relationship XML")?,
            );
        }
    }
    visit_relationships(&mut binding, &BTreeMap::new(), &mut |id| {
        *id = ids
            .get(id)
            .ok_or("Missing exported control relationship")?
            .clone();
        Ok(())
    })?;
    let mut xml = String::new();
    for node in &binding.children {
        if let Node::Element(e) = node {
            let mut e = e.clone();
            for (k, v) in &binding.attrs {
                if !e.attrs.iter().any(|(own, _)| own == k) {
                    e.attrs.push((k.clone(), v.clone()));
                }
            }
            xml.push_str(std::str::from_utf8(&serialize(&e)?).map_err(|_| "Invalid control XML")?);
        }
    }
    *work = work.checked_sub(xml.len() + rel_xml.len()).ok_or(LIMIT)?;
    Ok((xml, rel_xml, parts))
}
impl super::Spreadsheet {
    pub fn migrate_xlsx_controls(&mut self, limit: usize) -> Result<bool, String> {
        if self.sheets.iter().any(|s| s.controls.is_some()) || !self.has_unchanged_xlsx() {
            return Ok(false);
        }
        let package = self.source_package.as_ref().unwrap();
        let name = package
            .names()
            .find(|name| name.eq_ignore_ascii_case("[Content_Types].xml"))
            .ok_or("Missing XLSX content types")?;
        let types = package.xml(name, limit)?;
        let declared = root(&types.nodes)?.children.iter().any(|n| match n {
            Node::Element(e) => attr(e, "ContentType").is_some_and(|kind| {
                kind == "application/vnd.ms-excel.controlproperties+xml" || kind.contains("activeX")
            }),
            _ => false,
        });
        if !declared {
            return Ok(false);
        }
        let (sheets, _) = super::xlsx_import::workbook(&package.write(limit)?, limit)?;
        if sheets.len() != self.sheets.len()
            || sheets
                .iter()
                .zip(&self.sheets)
                .any(|(a, b)| a.name != b.name)
        {
            return Err("Legacy control sheets do not match".into());
        }
        let mut changed = false;
        for (source, target) in sheets.into_iter().zip(&mut self.sheets) {
            if source.controls.is_some() {
                target.controls = source.controls;
                changed = true;
            }
        }
        if changed {
            let hash = self.projection_hash();
            Arc::make_mut(self.source_package.as_mut().unwrap()).projection = Some(hash);
        }
        Ok(changed)
    }
}
