//! Native Excel cell checkboxes (FeaturePropertyBags), following XlsxWriter's
//! styles.py and feature_property_bag.py. The upstream license is retained in
//! tests/fixtures/xlsxwriter-checkboxes/LICENSE.
use super::Style;
use crate::commands::structured::xml::{Element, Node};

const NS: &str = "http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag";
const INVALID: &str = "Invalid Excel cell-checkbox property reference";
fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn children(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn reference(e: &Element, bags: &[&Element], work: &mut usize) -> Result<usize, String> {
    *work = work
        .checked_sub(
            e.children
                .iter()
                .map(|n| match n {
                    Node::Text(t, _) | Node::Cdata(t) => t.len(),
                    _ => 0,
                })
                .sum::<usize>(),
        )
        .ok_or(super::LIMIT)?;
    let text: String = e
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Text(t, _) | Node::Cdata(t) => Some(t.as_str()),
            _ => None,
        })
        .collect();
    text.trim()
        .parse::<usize>()
        .ok()
        .filter(|i| *i < bags.len())
        .ok_or_else(|| INVALID.into())
}
fn linked<'a>(
    bag: &Element,
    key: &str,
    bags: &[&'a Element],
    work: &mut usize,
) -> Result<Option<&'a Element>, String> {
    *work = work
        .checked_sub(bag.children.len().saturating_mul(32))
        .ok_or(super::LIMIT)?;
    let mut matches = children(bag)
        .filter(|e| e.namespace == NS && local(e) == "bagId" && attr(e, "k") == Some(key));
    let value = matches
        .next()
        .map(|e| reference(e, bags, work).map(|i| bags[i]))
        .transpose()?;
    if matches.next().is_some() {
        return Err(INVALID.into());
    }
    Ok(value)
}
pub(super) struct Properties {
    xfs: Vec<bool>,
    dxfs: Vec<bool>,
}
impl Properties {
    pub(super) fn read(nodes: &[Node], work: &mut usize) -> Result<Self, String> {
        let root = nodes.iter().find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        });
        let Some(root) = root else {
            return Ok(Self {
                xfs: Vec::new(),
                dxfs: Vec::new(),
            });
        };
        if root.namespace != NS || local(root) != "FeaturePropertyBags" {
            return Err("Invalid Excel feature-property definitions".into());
        }
        let bags: Vec<_> = children(root)
            .filter(|e| e.namespace == NS && local(e) == "bag")
            .collect();
        *work = work
            .checked_sub(bags.len().saturating_mul(64))
            .ok_or(super::LIMIT)?;
        let mut mapped = |name: &str| -> Result<Vec<bool>, String> {
            let mut matches = bags.iter().filter(|e| attr(e, "extRef") == Some(name));
            let Some(mapper) = matches.next() else {
                return Ok(Vec::new());
            };
            if matches.next().is_some() {
                return Err(INVALID.into());
            }
            let mut arrays = children(mapper).filter(|e| {
                e.namespace == NS
                    && local(e) == "a"
                    && attr(e, "k") == Some("MappedFeaturePropertyBags")
            });
            let array = arrays.next().ok_or(INVALID)?;
            if arrays.next().is_some() {
                return Err(INVALID.into());
            }
            children(array)
                .map(|entry| {
                    *work = work.checked_sub(128).ok_or(super::LIMIT)?;
                    if entry.namespace != NS || local(entry) != "bagId" {
                        return Err(INVALID.into());
                    }
                    let complement = bags[reference(entry, &bags, work)?];
                    if attr(complement, "type") != Some("XFComplement") {
                        return Ok(false);
                    }
                    let Some(controls) = linked(complement, "XFControls", &bags, work)? else {
                        return Ok(false);
                    };
                    if attr(controls, "type") != Some("XFControls") {
                        return Err(INVALID.into());
                    }
                    Ok(linked(controls, "CellControl", &bags, work)?
                        .is_some_and(|e| attr(e, "type") == Some("Checkbox")))
                })
                .collect()
        };
        Ok(Self {
            xfs: mapped("XFComplementsMapperExtRef")?,
            dxfs: mapped("DXFComplementsMapperExtRef")?,
        })
    }
    pub(super) fn apply<'a>(
        &self,
        nodes: &[Node],
        collection: &str,
        styles: impl Iterator<Item = &'a mut Style>,
        work: &mut usize,
    ) -> Result<(), String> {
        let root = nodes.iter().find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        });
        let elements: Vec<_> = root
            .into_iter()
            .flat_map(children)
            .filter(|e| local(e) == collection)
            .flat_map(children)
            .filter(|e| matches!(local(e), "xf" | "dxf"))
            .collect();
        let differential = collection == "dxfs";
        for (index, style) in styles.enumerate() {
            *work = work.checked_sub(32).ok_or(super::LIMIT)?;
            let source = elements.get(index).ok_or(INVALID)?;
            let name = if differential {
                "DXFComplement"
            } else {
                "xfComplement"
            };
            let mut references = children(source)
                .filter(|e| local(e) == "extLst")
                .flat_map(children)
                .flat_map(children)
                .filter(|e| e.namespace == NS && local(e) == name);
            let Some(reference) = references.next() else {
                continue;
            };
            if references.next().is_some() {
                return Err(INVALID.into());
            }
            let index = attr(reference, "i")
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or(INVALID)?;
            let checkbox = *(if differential { &self.dxfs } else { &self.xfs })
                .get(index)
                .ok_or(INVALID)?;
            if checkbox {
                style.attributes.push(("Checkbox", "1".into()));
            }
        }
        Ok(())
    }
}
pub(super) fn extension(style: &Style, differential: bool) -> Option<String> {
    let mut values = style.attributes.iter().filter(|(k, _)| *k == "Checkbox");
    let enabled = match values.next().map(|(_, v)| v.as_str()) {
        Some("1" | "true") => true,
        None | Some("0" | "false") => false,
        _ => return None,
    };
    if values.next().is_some() {
        return None;
    }
    if !enabled {
        return Some(String::new());
    }
    let (uri, name) = if differential {
        ("{0417FA29-78FA-4A13-93AC-8FF0FAFDF519}", "DXFComplement")
    } else {
        ("{C7286773-470A-42A8-94C5-96B5CB345126}", "xfComplement")
    };
    Some(format!(
        r#"<ext uri="{uri}" xmlns:xfpb="{NS}"><xfpb:{name} i="0"/></ext>"#
    ))
}
// Both style maps use the same checkbox definition. Cells retain their boolean
// values; changing a cell to text does not destroy its checkbox formatting.
pub(super) const PART: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><FeaturePropertyBags xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag"><bag type="Checkbox"/><bag type="XFControls"><bagId k="CellControl">0</bagId></bag><bag type="XFComplement"><bagId k="XFControls">1</bagId></bag><bag type="XFComplements" extRef="XFComplementsMapperExtRef"><a k="MappedFeaturePropertyBags"><bagId>2</bagId></a></bag><bag type="DXFComplements" extRef="DXFComplementsMapperExtRef"><a k="MappedFeaturePropertyBags"><bagId>2</bagId></a></bag></FeaturePropertyBags>"#;
