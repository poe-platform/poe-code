//! Move a pivot's differential styles into a rebuilt workbook's style table.
//! The original field/area selectors stay attached to their authored styles.
use super::{drawings, office_xml, xml_attribute as attr};
use office_package_rust::xml::{self, Element, Node};
use std::collections::BTreeMap;

const LIMIT: &str = "Pivot formatting exceeds its limit";
const INVALID: &str = "Invalid pivot differential formatting";
fn children(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn read(bytes: &[u8], name: &str, work: &mut usize) -> Result<Element, String> {
    *work = work
        .checked_sub(bytes.len().checked_mul(16).ok_or(LIMIT)?)
        .ok_or(LIMIT)?;
    let root = xml::parse(&office_xml::decode(bytes)?, None, None)?
        .nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .ok_or(INVALID)?;
    if local(&root) != name
        || !matches!(
            root.namespace.as_str(),
            "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                | "http://purl.oclc.org/ooxml/spreadsheetml/main"
        )
    {
        return Err(INVALID.into());
    }
    Ok(root)
}
fn id(e: &Element, name: &str) -> Result<u32, String> {
    attr(e, name)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| INVALID.into())
}
fn namespaces(e: &mut Element, ancestors: &[&Element], namespace: &str) {
    for ancestor in ancestors.iter().rev() {
        for (key, value) in &ancestor.attrs {
            if (key == "xmlns" || key.starts_with("xmlns:"))
                && !e.attrs.iter().any(|(k, _)| k == key)
            {
                e.attrs.push((
                    key.clone(),
                    if value == &ancestor.namespace {
                        namespace.into()
                    } else {
                        value.clone()
                    },
                ));
            }
        }
    }
}

/// Preserve pivot `formats` while remapping workbook-wide differential and
/// number-format IDs. Inputs are standalone OOXML parts; output is UTF-8 XML.
/// No worksheet values, formulas or cache records are copied into the styles.
/// Missing style references fail instead of producing a corrupt Excel file.
pub fn merge_pivot_formats(
    pivot: &[u8],
    source: &[u8],
    target: &[u8],
    limit: usize,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut work = limit;
    let mut pivot_root = read(pivot, "pivotTableDefinition", &mut work)?;
    let Some(formats) = children(&pivot_root).find(|e| local(e) == "formats") else {
        return Ok((pivot.to_vec(), target.to_vec()));
    };
    let mut mapping = BTreeMap::new();
    for format in children(formats).filter(|e| local(e) == "format") {
        if attr(format, "dxfId").is_some() {
            mapping.insert(id(format, "dxfId")?, 0usize);
        }
    }
    if mapping.is_empty() {
        return Ok((pivot.to_vec(), target.to_vec()));
    }
    let source = read(source, "styleSheet", &mut work)?;
    let source_dxfs = children(&source)
        .find(|e| local(e) == "dxfs")
        .ok_or(INVALID)?;
    let styles: Vec<_> = children(source_dxfs)
        .filter(|e| local(e) == "dxf")
        .collect();
    let mut target_root = read(target, "styleSheet", &mut work)?;
    let mut next_format = 163u32;
    let mut pending = vec![&target_root];
    while let Some(e) = pending.pop() {
        if let Some(n) = attr(e, "numFmtId") {
            next_format = next_format.max(n.parse().map_err(|_| INVALID)?);
        }
        pending.extend(children(e));
    }
    let target_index = target_root
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if local(e) == "dxfs"));
    let index = target_index.unwrap_or_else(|| {
        let at = target_root.children.iter().position(|n| matches!(n, Node::Element(e) if matches!(local(e), "tableStyles" | "colors" | "extLst"))).unwrap_or(target_root.children.len());
        let prefix = target_root.tag.strip_suffix("styleSheet").unwrap();
        target_root.children.insert(at, Node::Element(Element { tag: format!("{prefix}dxfs"), namespace: target_root.namespace.clone(), attrs: Vec::new(), children: Vec::new(), self_closing: false }));
        at
    });
    let namespace = target_root.namespace.clone();
    let Node::Element(target_dxfs) = &mut target_root.children[index] else {
        unreachable!()
    };
    let mut count = children(target_dxfs).filter(|e| local(e) == "dxf").count();
    for (&old, new) in &mut mapping {
        let mut style = (*styles.get(old as usize).ok_or(INVALID)?).clone();
        namespaces(&mut style, &[&source, source_dxfs], &namespace);
        for node in &mut style.children {
            let Node::Element(format) = node else {
                continue;
            };
            if local(format) != "numFmt" {
                continue;
            }
            let old = id(format, "numFmtId")?;
            if old < 164 {
                continue;
            }
            let code = attr(format, "formatCode")
                .or_else(|| {
                    children(&source)
                        .find(|e| local(e) == "numFmts")
                        .and_then(|e| {
                            children(e).find(|e| {
                                attr(e, "numFmtId").and_then(|s| s.parse::<u32>().ok()) == Some(old)
                            })
                        })
                        .and_then(|e| attr(e, "formatCode"))
                })
                .ok_or(INVALID)?
                .to_owned();
            next_format = next_format.checked_add(1).ok_or(LIMIT)?;
            format
                .attrs
                .retain(|(k, _)| !matches!(k.as_str(), "numFmtId" | "formatCode"));
            format.attrs.extend([
                ("numFmtId".into(), next_format.to_string()),
                ("formatCode".into(), code),
            ]);
        }
        *new = count;
        count = count.checked_add(1).ok_or(LIMIT)?;
        target_dxfs.children.push(Node::Element(style));
    }
    target_dxfs.attrs.retain(|(k, _)| k != "count");
    target_dxfs.attrs.push(("count".into(), count.to_string()));
    let mut changed = false;
    for node in &mut pivot_root.children {
        let Node::Element(formats) = node else {
            continue;
        };
        if local(formats) != "formats" {
            continue;
        }
        for node in &mut formats.children {
            let Node::Element(format) = node else {
                continue;
            };
            if local(format) != "format" {
                continue;
            }
            if let Some((_, value)) = format.attrs.iter_mut().find(|(k, _)| k == "dxfId") {
                let replacement = mapping[&value.parse::<u32>().map_err(|_| INVALID)?].to_string();
                changed |= *value != replacement;
                *value = replacement;
            }
        }
    }
    let pivot = if changed {
        drawings::serialize(&[Node::Element(pivot_root)], &mut work)?.into_bytes()
    } else {
        pivot.to_vec()
    };
    let target = drawings::serialize(&[Node::Element(target_root)], &mut work)?.into_bytes();
    Ok((pivot, target))
}
