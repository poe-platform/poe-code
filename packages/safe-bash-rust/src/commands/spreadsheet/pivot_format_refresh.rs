//! Rebind authored format selectors to rebuilt pivot fields and cache items.
use super::*;

fn set(e: &mut Element, name: &str, value: impl ToString) {
    e.attrs.retain(|(k, _)| k != name);
    e.attrs.push((name.into(), value.to_string()));
}
pub(super) fn named<'a>(e: &'a Element, name: &str) -> Option<&'a Element> {
    children(e).find(|c| local(c) == name && c.namespace == e.namespace)
}
fn named_mut<'a>(e: &'a mut Element, name: &str) -> Option<&'a mut Element> {
    e.children.iter_mut().find_map(|n| match n {
        Node::Element(c) if local(c) == name && c.namespace == e.namespace => Some(c),
        _ => None,
    })
}
fn element(parent: &Element, name: &str) -> Element {
    let prefix = parent
        .tag
        .rsplit_once(':')
        .map_or(String::new(), |(p, _)| format!("{p}:"));
    Element {
        tag: format!("{prefix}{name}"),
        namespace: parent.namespace.clone(),
        attrs: Vec::new(),
        children: Vec::new(),
        self_closing: false,
    }
}
pub(super) fn truth(e: &Element, name: &str, default: bool) -> Result<bool, String> {
    match attr(e, name) {
        None => Ok(default),
        Some("1" | "true") => Ok(true),
        Some("0" | "false") => Ok(false),
        _ => Err(INVALID.into()),
    }
}
pub(super) fn field_id(e: &Element) -> Result<u32, String> {
    if attr(e, "field") == Some("-2") {
        Ok(u32::MAX - 1)
    } else {
        id(e, "field")
    }
}
fn mapped(field: u32, fields: &[Option<usize>]) -> Result<Option<usize>, String> {
    fields
        .get(field as usize)
        .copied()
        .ok_or_else(|| INVALID.into())
}
fn cache_field(cache: &Element, index: usize) -> Result<&Element, String> {
    named(cache, "cacheFields")
        .and_then(|e| children(e).filter(|e| local(e) == "cacheField").nth(index))
        .ok_or_else(|| INVALID.into())
}
fn values(field: &Element) -> Option<&Element> {
    named(field, "fieldGroup")
        .and_then(|g| named(g, "groupItems"))
        .or_else(|| named(field, "sharedItems"))
}
fn value_key(e: &Element) -> Result<(String, String), String> {
    let kind = local(e);
    let value = if kind == "m" {
        "".into()
    } else {
        let v = attr(e, "v").ok_or(INVALID)?;
        match kind {
            "n" => {
                let n = v.parse::<f64>().map_err(|_| INVALID)?;
                if !n.is_finite() {
                    return Err(INVALID.into());
                }
                if n == 0. { "0".into() } else { n.to_string() }
            }
            "b" => match v {
                "1" | "true" => "1".into(),
                "0" | "false" => "0".into(),
                _ => return Err(INVALID.into()),
            },
            // Excel writers commonly add fractional zeroes to cache dates.
            // Preserve nonzero precision and timezone spelling while treating
            // an omitted fractional part like an explicitly zero fraction.
            "d" => {
                if let Some((whole, fraction)) = v.split_once('.') {
                    let end = fraction
                        .find(|c: char| !c.is_ascii_digit())
                        .unwrap_or(fraction.len());
                    let digits = fraction[..end].trim_end_matches('0');
                    format!(
                        "{whole}{}{}{}",
                        if digits.is_empty() { "" } else { "." },
                        digits,
                        &fraction[end..]
                    )
                } else {
                    v.into()
                }
            }
            "s" | "e" => v.into(),
            _ => return Err(INVALID.into()),
        }
    };
    Ok((kind.into(), value))
}
pub(super) fn item(
    source: &Element,
    cache: &Element,
    field: u32,
    index: u32,
    cache_index: bool,
) -> Result<Element, String> {
    let index = if cache_index {
        index
    } else {
        let field = named(source, "pivotFields")
            .and_then(|e| {
                children(e)
                    .filter(|e| local(e) == "pivotField")
                    .nth(field as usize)
            })
            .ok_or(INVALID)?;
        let item = named(field, "items")
            .and_then(|e| {
                children(e)
                    .filter(|e| local(e) == "item")
                    .nth(index as usize)
            })
            .ok_or(INVALID)?;
        if !matches!(attr(item, "t"), None | Some("data")) {
            return Err("Subtotal pivot item cannot be used as a cache item".into());
        }
        id(item, "x")?
    };
    let value = values(cache_field(cache, field as usize)?)
        .and_then(|e| children(e).nth(index as usize))
        .ok_or(INVALID)?;
    value_key(value)?;
    Ok(value.clone())
}
fn append_item(
    cache: &mut Element,
    field: usize,
    value: &Element,
    work: &mut usize,
) -> Result<(usize, bool), String> {
    let fields = named_mut(cache, "cacheFields").ok_or(INVALID)?;
    let field = fields
        .children
        .iter_mut()
        .filter_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .filter(|e| local(e) == "cacheField")
        .nth(field)
        .ok_or(INVALID)?;
    let key = value_key(value)?;
    if let Some(items) = values(field) {
        for (i, v) in children(items).enumerate() {
            *work = work
                .checked_sub(64 + attr(v, "v").map_or(0, str::len))
                .ok_or(LIMIT)?;
            if value_key(v)? == key {
                return Ok((i, false));
            }
        }
    }
    let grouped = named(field, "fieldGroup")
        .and_then(|g| named(g, "groupItems"))
        .is_some();
    if !grouped && named(field, "sharedItems").is_none() {
        let e = element(field, "sharedItems");
        field.children.insert(0, Node::Element(e));
    }
    let items = if grouped {
        named_mut(named_mut(field, "fieldGroup").unwrap(), "groupItems").unwrap()
    } else {
        named_mut(field, "sharedItems").unwrap()
    };
    let mut added = element(items, &key.0);
    if key.0 != "m" {
        set(&mut added, "v", attr(value, "v").unwrap());
    }
    let index = children(items).count();
    *work = work.checked_sub(128 + key.1.len()).ok_or(LIMIT)?;
    items.children.push(Node::Element(added));
    set(items, "count", index + 1);
    if !grouped {
        let kinds = children(items).map(local).collect::<BTreeSet<_>>();
        let strings = kinds.contains("s");
        let numbers = kinds.contains("n");
        let dates = kinds.contains("d");
        let blank = kinds.contains("m");
        let other = kinds.iter().any(|k| !matches!(*k, "d" | "m"));
        let mixed = kinds.iter().filter(|k| **k != "m").count() > 1;
        let semi = kinds.iter().any(|k| !matches!(*k, "n" | "d"));
        let integers = children(items).filter(|e| local(e) == "n").all(|e| {
            attr(e, "v")
                .and_then(|v| v.parse::<f64>().ok())
                .is_some_and(|n| n.fract() == 0.)
        });
        for (k, v) in [
            ("containsString", strings),
            ("containsNumber", numbers),
            ("containsDate", dates),
            ("containsBlank", blank),
            ("containsNonDate", other),
            ("containsMixedTypes", mixed),
            ("containsSemiMixedTypes", semi),
            ("containsInteger", numbers && integers),
        ] {
            set(items, k, u8::from(v));
        }
        items.attrs.retain(|(k, _)| {
            !matches!(k.as_str(), "minValue" | "maxValue" | "minDate" | "maxDate")
        });
    }
    Ok((index, true))
}

/// Transfer authored cell, conditional and chart-format areas to a rebuilt pivot. Field and
/// measure maps identify the current positions of original fields/measures;
/// `None` removes a selector whose field was deleted, never broadens it.
/// Display item indexes are resolved through the original cache and emitted as
/// cache indexes. Only missing values explicitly named by a format selector are
/// added to the target cache; old source records and unrelated values are never
/// copied. Style IDs remain source IDs for subsequent `merge_pivot_formats`; conditional
/// priorities remain source priorities for `remap_pivot_conditional_formats`.
/// Chart and format IDs remain chart-owned identities and are never renumbered.
pub fn rebase_pivot_format_areas(
    source_pivot: &[u8],
    source_cache: &[u8],
    target_pivot: &[u8],
    target_cache: &[u8],
    fields: &[Option<usize>],
    measures: &[Option<usize>],
    limit: usize,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut work = limit;
    let source = read(source_pivot, "pivotTableDefinition", &mut work)?;
    if ["formats", "conditionalFormats", "chartFormats"]
        .iter()
        .all(|name| named(&source, name).is_none())
    {
        return Ok((target_pivot.to_vec(), target_cache.to_vec()));
    }
    let cache = read(source_cache, "pivotCacheDefinition", &mut work)?;
    let mut target = read(target_pivot, "pivotTableDefinition", &mut work)?;
    let mut current = read(target_cache, "pivotCacheDefinition", &mut work)?;
    let target_measures = named(&target, "dataFields").map_or(0, |e| {
        children(e).filter(|e| local(e) == "dataField").count()
    });
    let mut changed_cache = false;
    let mut rebase = |area: &mut Element| -> Result<bool, String> {
        if attr(area, "field").is_some() {
            let field = field_id(area)?;
            if field != u32::MAX - 1 {
                let Some(new) = mapped(field, fields)? else {
                    return Ok(false);
                };
                cache_field(&current, new)?;
                set(area, "field", new);
            }
        }
        let cache_index = truth(area, "cacheIndex", false)?;
        // Remove a deleted selector before adding any of its categories to the
        // rebuilt cache. An absent condition must never become an all-item rule.
        let mut deleted = false;
        if let Some(references) = named(area, "references") {
            for reference in children(references) {
                let old = field_id(reference)?;
                if old == u32::MAX - 1 {
                    if !truth(reference, "byPosition", false)? {
                        for x in children(reference).filter(|e| local(e) == "x") {
                            deleted |= measures.get(id(x, "v")? as usize).ok_or(INVALID)?.is_none();
                        }
                    }
                } else {
                    deleted |= mapped(old, fields)?.is_none();
                }
            }
        }
        if deleted {
            return Ok(false);
        }
        let mut keep = true;
        if let Some(references) = named_mut(area, "references") {
            for node in &mut references.children {
                let Node::Element(reference) = node else {
                    continue;
                };
                if local(reference) != "reference" {
                    return Err(INVALID.into());
                }
                // By-position and relative selectors intentionally follow the
                // displayed positions, independently of the cacheIndex flag.
                let positional = truth(reference, "byPosition", false)?;
                let old = field_id(reference)?;
                let measure = old == u32::MAX - 1;
                let new = if measure {
                    None
                } else {
                    let Some(new) = mapped(old, fields)? else {
                        keep = false;
                        break;
                    };
                    cache_field(&current, new)?;
                    set(reference, "field", new);
                    Some(new)
                };
                for node in &mut reference.children {
                    let Node::Element(x) = node else {
                        continue;
                    };
                    if local(x) == "extLst" {
                        continue;
                    }
                    if local(x) != "x" {
                        return Err(INVALID.into());
                    }
                    let index = id(x, "v")?;
                    let mapped = if positional {
                        index as usize
                    } else if measure {
                        let Some(new) = measures.get(index as usize).ok_or(INVALID)? else {
                            keep = false;
                            break;
                        };
                        if *new >= target_measures {
                            return Err(INVALID.into());
                        }
                        *new
                    } else {
                        let value = item(&source, &cache, old, index, cache_index)?;
                        let (i, added) =
                            append_item(&mut current, new.unwrap(), &value, &mut work)?;
                        changed_cache |= added;
                        i
                    };
                    set(x, "v", mapped);
                }
                if !keep {
                    break;
                }
            }
        }
        if keep {
            set(area, "cacheIndex", 1);
        }
        Ok(keep)
    };
    for (name, entry) in [
        ("formats", "format"),
        ("conditionalFormats", "conditionalFormat"),
        ("chartFormats", "chartFormat"),
    ] {
        let Some(formats) = named(&source, name) else {
            continue;
        };
        if named(&target, name).is_some() {
            return Err("Rebuilt pivot already has format areas".into());
        }
        let mut output = formats.clone();
        output.children.clear();
        namespaces(&mut output, &[&source], &target.namespace);
        for format in children(formats) {
            let conditional = name == "conditionalFormats";
            if local(format) != entry {
                return Err(INVALID.into());
            }
            let mut format = format.clone();
            if name == "chartFormats" {
                id(&format, "chart")?;
                id(&format, "format")?;
                truth(&format, "series", false)?;
            }
            if conditional {
                if id(&format, "priority")? == 0 {
                    return Err(INVALID.into());
                }
                let areas = named_mut(&mut format, "pivotAreas").ok_or(INVALID)?;
                let mut kept = Vec::new();
                for area in children(areas) {
                    if local(area) != "pivotArea" {
                        return Err(INVALID.into());
                    }
                    let mut area = area.clone();
                    if rebase(&mut area)? {
                        kept.push(Node::Element(area));
                    }
                }
                if kept.is_empty() {
                    continue;
                }
                set(areas, "count", kept.len());
                areas.children = kept;
            } else if !rebase(named_mut(&mut format, "pivotArea").ok_or(INVALID)?)? {
                continue;
            }
            output.children.push(Node::Element(format));
        }
        let count = children(&output).count();
        if count > 0 {
            set(&mut output, "count", count);
            let at = target.children.iter().position(|n| matches!(n,Node::Element(e)
                if (name == "formats" && local(e) == "conditionalFormats") || matches!(local(e),
                    "chartFormats"|"pivotHierarchies"|"pivotTableStyleInfo"|"filters"|"rowHierarchiesUsage"|"colHierarchiesUsage"|"extLst")))
                .unwrap_or(target.children.len());
            target.children.insert(at, Node::Element(output));
        }
    }
    Ok((
        drawings::serialize(&[Node::Element(target)], &mut work)?.into_bytes(),
        if changed_cache {
            drawings::serialize(&[Node::Element(current)], &mut work)?.into_bytes()
        } else {
            target_cache.to_vec()
        },
    ))
}
