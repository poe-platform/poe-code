//! Read pivot definitions through OPC relationships, including caches outside xl/.
//! Contracts and fixtures: ClosedXML 057f5976 (LICENSE.ClosedXML) and
//! XlsxWriter 238e935a (LICENSE.XlsxWriter).
use super::super::{
    PivotCalculation, PivotCaptions, PivotCollapsed, PivotDataAxis, PivotDateFilter,
    PivotValueSort, PivotFieldLayout, PivotFilter, PivotItem, PivotLabelFilter, PivotLayout, PivotSource,
    PivotFieldGroup, PivotSubtotal, PivotTable, PivotValue, PivotValueFilter, model::Value,
};
use super::{Imported, attr, elements, xml};
use std::collections::{BTreeMap, BTreeSet};

#[cfg(test)]
#[path = "office_xlsx_pivot_tests.rs"]
mod tests;

fn comparison_operands(
    condition: &xml::Element,
    operator: &str,
) -> Result<(f64, Option<f64>), String> {
    let clauses = elements(&condition.children, "customFilter");
    let between = matches!(operator, "between" | "notBetween");
    if clauses.len() != if between { 2 } else { 1 } {
        return Err("Invalid pivot comparison operands".into());
    }
    let read = |op: &str| -> Result<f64, String> {
        let clause = clauses
            .iter()
            .find(|c| attr(c, "operator").unwrap_or("equal") == op)
            .ok_or("Invalid pivot comparison operator")?;
        attr(clause, "val")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or("Invalid pivot comparison operand".into())
    };
    let (first, second) = match operator {
        "between" => (read("greaterThanOrEqual")?, Some(read("lessThanOrEqual")?)),
        "notBetween" => (read("lessThan")?, Some(read("greaterThan")?)),
        op => (read(op)?, None),
    };
    {
        let customs = elements(&condition.children, "customFilters");
        if customs.len() != 1 || {
            let and = flag(customs[0], "and", false)?;
            between && and != (operator == "between")
        } {
            return Err("Invalid pivot comparison interval".into());
        }
    }
    Ok((first, second))
}

fn load(
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
    work: &mut usize,
) -> Result<Vec<xml::Node>, String> {
    let bytes = entries
        .get(path.trim_start_matches('/'))
        .ok_or("Missing XLSX pivot part")?;
    *work = work
        .checked_sub(
            bytes
                .len()
                .checked_mul(2)
                .ok_or("Pivot part exceeds limit")?,
        )
        .ok_or("Pivot part exceeds limit")?;
    let text = super::super::office_xml::decode(bytes)?;
    xml::parse(&text, None, None).map(|document| document.nodes)
}

fn related(
    entries: &BTreeMap<String, Vec<u8>>,
    owner: &str,
    kind: &str,
    work: &mut usize,
) -> Result<Vec<String>, String> {
    let owner = owner.trim_start_matches('/');
    let (directory, name) = owner.rsplit_once('/').unwrap_or(("", owner));
    let path = if directory.is_empty() {
        format!("_rels/{name}.rels")
    } else {
        format!("{directory}/_rels/{name}.rels")
    };
    if !entries.contains_key(&path) {
        return Ok(Vec::new());
    }
    let nodes = load(entries, &path, work)?;
    let mut result = Vec::new();
    for relation in elements(&nodes, "Relationship") {
        if attr(relation, "Type").and_then(|t| t.rsplit('/').next()) != Some(kind) {
            continue;
        }
        if attr(relation, "TargetMode") == Some("External") {
            return Err("External pivot parts are not supported".into());
        }
        let target = attr(relation, "Target").ok_or("Missing XLSX pivot relationship target")?;
        *work = work
            .checked_sub(target.len() + directory.len() + 128)
            .ok_or("Pivot relationships exceed limit")?;
        result.push(crate::vfs::resolve_posix_path(
            &format!("/{directory}"),
            target,
        ));
    }
    Ok(result)
}

fn index(element: &xml::Element, name: &str) -> Result<usize, String> {
    attr(element, name)
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| format!("Invalid XLSX pivot {name}"))
}
fn flag(element: &xml::Element, name: &str, default: bool) -> Result<bool, String> {
    match attr(element, name) {
        Some("1" | "true") => Ok(true),
        Some("0" | "false") => Ok(false),
        None => Ok(default),
        _ => Err(format!("Invalid XLSX pivot {name}")),
    }
}

fn area(source: &str) -> Result<[usize; 4], String> {
    if source.len() > 128 {
        return Err("Invalid XLSX pivot range".into());
    }
    let normalized = source.replace('$', "");
    let (first, last) = normalized
        .split_once(':')
        .unwrap_or((&normalized, &normalized));
    let (r, c) = super::coordinate(first).ok_or("Invalid XLSX pivot range")?;
    let (bottom, right) = super::coordinate(last).ok_or("Invalid XLSX pivot range")?;
    if bottom < r || right < c {
        return Err("Invalid XLSX pivot range".into());
    }
    Ok([r, c, bottom, right])
}
fn fields(root: &xml::Element, tag: &str) -> Result<(Vec<usize>, Option<usize>), String> {
    let Some(list) = elements(&root.children, tag).first().copied() else {
        return Ok((Vec::new(), None));
    };
    let mut fields = Vec::new();
    let mut data = None;
    for field in elements(&list.children, "field") {
        if attr(field, "x") == Some("-2") {
            if data.replace(fields.len()).is_some() {
                return Err("Duplicate XLSX pivot values field".into());
            }
        } else {
            fields.push(index(field, "x")?);
        }
    }
    Ok((fields, data))
}

fn axes(root: &xml::Element) -> Result<(Vec<usize>, Vec<usize>, Option<PivotDataAxis>), String> {
    let (rows, row_data) = fields(root, "rowFields")?;
    let (columns, column_data) = fields(root, "colFields")?;
    let on_rows = match attr(root, "dataOnRows") {
        Some("1" | "true") => Some(true),
        Some("0" | "false") => Some(false),
        None => None,
        _ => return Err("Invalid XLSX pivot dataOnRows".into()),
    };
    let position = attr(root, "dataPosition")
        .filter(|p| *p != "-1")
        .map(|p| {
            p.parse::<usize>()
                .map_err(|_| "Invalid XLSX pivot dataPosition")
        })
        .transpose()?;
    let data = match (row_data, column_data) {
        (Some(_), Some(_)) => return Err("Conflicting XLSX pivot values axes".into()),
        (Some(position), None) => Some(PivotDataAxis {
            rows: true,
            position,
        }),
        (None, Some(position)) => Some(PivotDataAxis {
            rows: false,
            position,
        }),
        (None, None) if position.is_some() || on_rows == Some(true) => {
            let is_row = on_rows.unwrap_or(false);
            Some(PivotDataAxis {
                rows: is_row,
                position: position.unwrap_or(if is_row { rows.len() } else { columns.len() }),
            })
        }
        _ => None,
    };
    if data.is_some_and(|data| {
        on_rows.is_some_and(|rows| rows != data.rows)
            || position.is_some_and(|p| p != data.position)
            || data.position > if data.rows { rows.len() } else { columns.len() }
    }) {
        return Err("Inconsistent XLSX pivot values placement".into());
    }
    Ok((rows, columns, data))
}
fn cached_date(value: &str, date1904: bool) -> Result<f64, String> {
    let invalid = "Invalid pivot item date";
    let bytes = value.as_bytes();
    if bytes.len() < 10
        || !bytes[..10].iter().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                *b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        || &value[..4] == "0000"
    {
        return Err(invalid.into());
    }
    if bytes.len() != 10 {
        if bytes.len() < 19
            || bytes[10] != b'T'
            || !bytes[11..19].iter().enumerate().all(|(i, b)| {
                if i == 2 || i == 5 {
                    *b == b':'
                } else {
                    b.is_ascii_digit()
                }
            })
        {
            return Err(invalid.into());
        }
        let mut suffix = &value[19..];
        if let Some(fraction) = suffix.strip_prefix('.') {
            let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
            if digits == 0 {
                return Err(invalid.into());
            }
            suffix = &fraction[digits..];
        }
        if !suffix.is_empty() && suffix != "Z" {
            let zone = suffix.as_bytes();
            if zone.len() != 6
                || !matches!(zone[0], b'+' | b'-')
                || zone[3] != b':'
                || ![zone[1], zone[2], zone[4], zone[5]]
                    .iter()
                    .all(u8::is_ascii_digit)
                || &suffix[1..3] > "14"
                || &suffix[4..6] > "59"
                || (&suffix[1..3] == "14" && &suffix[4..6] != "00")
            {
                return Err(invalid.into());
            }
        }
    }
    let (seconds, nanos, _) = crate::commands::coreutils::parse_absolute_date_spec(value, 0)
        .map_err(|_| invalid.to_owned())?;
    // XML pivot cache dates use the workbook null date, including before March
    // 1900. Worksheet DATEVALUE's fictitious leap day correction does not apply.
    let epoch = if date1904 { 24107 } else { 25569 };
    Ok((seconds.div_euclid(86400) + epoch) as f64
        + (seconds.rem_euclid(86400) as f64 + f64::from(nanos) / 1e9) / 86400.)
}

fn shared_value(node: &xml::Element, date1904: bool) -> Result<Value<String>, String> {
    Ok(match node.tag.rsplit(':').next() {
        Some("m") => Value::Empty,
        Some("s") => Value::Text(super::super::xlsx_string::decode(
            attr(node, "v").ok_or("Missing pivot item text")?,
        )),
        Some("e") => Value::Error(attr(node, "v").ok_or("Missing pivot item error")?.into()),
        Some("d") => Value::Number(cached_date(
            attr(node, "v").ok_or("Missing pivot item date")?,
            date1904,
        )?),
        Some("n") => Value::Number(
            attr(node, "v")
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .ok_or("Invalid pivot item number")?,
        ),
        Some("b") => Value::Bool(match attr(node, "v") {
            Some("1" | "true") => true,
            Some("0" | "false") => false,
            _ => return Err("Invalid pivot item boolean".into()),
        }),
        _ => return Err("This pivot filter item type is not supported yet".into()),
    })
}

// discretePr indexes the base field's cache items, not worksheet rows.
// Flatten nested manual groups to physical source members so column identities
// and source edits remain independent of cache ordering.
fn discrete_members(
    fields: &[&xml::Element], field: usize, date1904: bool,
    seen: &mut BTreeSet<usize>, work: &mut usize,
) -> Result<(usize, Vec<(Value<String>, Vec<Value<String>>)>), String> {
    *work = work.checked_sub(256).ok_or("Pivot grouping exceeds limit")?;
    if seen.len() >= 128 || !seen.insert(field) { return Err("Cyclic or excessive pivot grouping".into()); }
    let cache = fields.get(field).ok_or("Invalid pivot grouping base")?;
    let group = elements(&cache.children, "fieldGroup");
    let [group] = group.as_slice() else { return Err("Missing pivot grouping definition".into()); };
    let mapping = elements(&group.children, "discretePr");
    let [mapping] = mapping.as_slice() else { return Err("Invalid discrete pivot grouping".into()); };
    let base = index(group, "base")?;
    let base_field = fields.get(base).ok_or("Invalid pivot grouping base")?;
    let (physical, base_items) = if flag(base_field, "databaseField", true)? {
        let lists = elements(&base_field.children, "sharedItems");
        let [items] = lists.as_slice() else { return Err("Missing pivot group base items".into()); };
        let mut values = Vec::new();
        for item in &items.children {
            if let xml::Node::Element(item) = item {
                *work = work.checked_sub(128).ok_or("Pivot grouping exceeds limit")?;
                let value = shared_value(item, date1904)?;
                values.push((value.clone(), vec![value]));
            }
        }
        (base, values)
    } else { discrete_members(fields, base, date1904, seen, work)? };
    let lists = elements(&group.children, "groupItems");
    let [items] = lists.as_slice() else { return Err("Missing pivot grouping items".into()); };
    let mut values = Vec::new();
    for item in &items.children {
        if let xml::Node::Element(item) = item {
            *work = work.checked_sub(128).ok_or("Pivot grouping exceeds limit")?;
            values.push((shared_value(item, date1904)?, Vec::new()));
        }
    }
    if attr(items,"count").is_some() && index(items,"count")? != values.len() {
        return Err("Invalid pivot grouping item count".into());
    }
    let indexes = elements(&mapping.children, "x");
    if indexes.len() != base_items.len() || attr(mapping,"count").is_some() && index(mapping,"count")? != indexes.len() {
        return Err("Invalid discrete pivot mapping length".into());
    }
    for (entry, (_, members)) in indexes.iter().zip(base_items) {
        let target = values.get_mut(index(entry, "v")?).ok_or("Invalid discrete pivot item index")?;
        *work = work.checked_sub(members.len().checked_mul(128).ok_or("Pivot grouping exceeds limit")?).ok_or("Pivot grouping exceeds limit")?;
        target.1.extend(members);
    }
    seen.remove(&field);
    Ok((physical, values))
}

fn calculated_items(
    cache: &[xml::Node], cache_fields: &[&xml::Element], pivot_fields: &[&xml::Element],
    date1904: bool, work: &mut usize,
) -> Option<Vec<super::super::PivotCalculatedItem>> {
    let mut result = Vec::new();
    for item in elements(cache, "calculatedItem") {
        *work = work.checked_sub(256)?;
        let areas = elements(&item.children, "pivotArea");
        let [area] = areas.as_slice() else { return None; };
        if flag(area, "grandRow", false).ok()? || flag(area, "grandCol", false).ok()?
            || attr(area, "offset").is_some()
            || attr(area, "type").is_some_and(|t| t != "normal")
            || !elements(&area.children, "extLst").is_empty() { return None; }
        let references = elements(&area.children, "reference");
        // Formulon ReadCalculatedItem: explicit field wins, otherwise the first
        // area reference identifies the calculated category's field.
        let field = if attr(item, "field").is_some() { index(item, "field").ok()? }
            else { index(references.first()?, "field").ok()? };
        let mut own = None;
        let mut scope = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        for reference in references {
            *work = work.checked_sub(256)?;
            if !flag(reference, "selected", true).ok()? { return None; }
            for attribute in ["byPosition", "relative", "defaultSubtotal", "sumSubtotal", "countASubtotal",
                "avgSubtotal", "maxSubtotal", "minSubtotal", "productSubtotal", "countSubtotal",
                "stdDevSubtotal", "stdDevPSubtotal", "varSubtotal", "varPSubtotal"] {
                if flag(reference, attribute, false).ok()? { return None; }
            }
            let selected_field = index(reference, "field").ok()?;
            if !seen.insert(selected_field) { return None; }
            let indexes = elements(&reference.children, "x");
            if attr(reference, "count").is_some() && index(reference, "count").ok()? != indexes.len() { return None; }
            let cache_field = cache_fields.get(selected_field)?;
            let grouped = elements(&cache_field.children, "groupItems");
            let lists = if grouped.is_empty() { elements(&cache_field.children, "sharedItems") } else { grouped };
            let [shared] = lists.as_slice() else { return None; };
            *work = work.checked_sub(shared.children.len().checked_mul(8)?)?;
            let shared: Vec<_> = shared.children.iter().filter_map(|n| if let xml::Node::Element(e) = n { Some(e) } else { None }).collect();
            let mut values = Vec::new();
            for target in indexes {
                *work = work.checked_sub(128)?;
                let mut target = index(target, "v").ok()?;
                if !flag(area, "cacheIndex", false).ok()? {
                    let items = elements(&pivot_fields.get(selected_field)?.children, "item");
                    let target_item = items.get(target)?;
                    if attr(target_item, "t").is_some_and(|t| t != "data") { return None; }
                    target = index(target_item, "x").ok()?;
                }
                let value = shared.get(target)?;
                *work = work.checked_sub(attr(value, "v").map_or(0, str::len).checked_mul(4)?)?;
                values.push(shared_value(value, date1904).ok()?);
            }
            if selected_field == field {
                if values.len() != 1 { return None; }
                own = values.pop();
            } else { scope.push((Some(selected_field), values)); }
        }
        let name = super::super::xlsx_string::decode(attr(cache_fields.get(field)?, "name")?);
        let mut formula = super::super::PivotCalculatedItem::new(field, own?, attr(item, "formula")?, &name, work).ok()?;
        formula.scope = scope;
        result.push(formula);
    }
    Some(result)
}

pub(super) fn retain(
    imported: &mut Imported,
    entries: &BTreeMap<String, Vec<u8>>,
) -> Result<(), String> {
    for (sheet, (_, path)) in imported.sources.iter().enumerate() {
        'pivots: for target in related(entries, path, "pivotTable", &mut imported.remaining)? {
            let nodes = load(entries, &target, &mut imported.remaining)?;
            let root = elements(&nodes, "pivotTableDefinition")
                .first()
                .copied()
                .ok_or("Missing XLSX pivot definition")?;
            let (rows, columns, data_axis) = axes(root)?;
            let caches = related(
                entries,
                &target,
                "pivotCacheDefinition",
                &mut imported.remaining,
            )?;
            if caches.len() != 1 {
                return Err("Missing or ambiguous XLSX pivot cache".into());
            }
            let cache = load(entries, &caches[0], &mut imported.remaining)?;
            let source_type = elements(&cache, "cacheSource")
                .first()
                .copied()
                .ok_or("Missing pivot cache source")?;
            if attr(source_type, "type") != Some("worksheet") {
                return Err("External pivot sources are not supported yet".into());
            }
            let source = elements(&source_type.children, "worksheetSource")
                .first()
                .copied()
                .ok_or("Missing pivot worksheet source")?;
            let scope = attr(source, "sheet")
                .map(|source_name| {
                    imported
                        .sources
                        .iter()
                        .position(|(name, _)| super::super::case_fold::same_name(name, source_name))
                        .ok_or("Missing pivot source worksheet")
                })
                .transpose()?;
            let (source_sheet, source, source_binding) = if let Some(label) = attr(source, "name") {
                let tables: Vec<_> = imported
                    .book
                    .tables
                    .iter()
                    .enumerate()
                    .filter(|(_, table)| super::super::case_fold::same_name(&table.name, label))
                    .map(|(i, _)| PivotSource::Table(i))
                    .collect();
                let local: Vec<_> = imported
                    .book
                    .names
                    .iter()
                    .enumerate()
                    .filter(|(_, name)| {
                        name.sheet == scope && super::super::case_fold::same_name(&name.name, label)
                    })
                    .map(|(i, _)| PivotSource::Name(i))
                    .collect();
                let candidates = if local.is_empty() && scope.is_some() {
                    imported
                        .book
                        .names
                        .iter()
                        .enumerate()
                        .filter(|(_, name)| {
                            name.sheet.is_none()
                                && super::super::case_fold::same_name(&name.name, label)
                        })
                        .map(|(i, _)| PivotSource::Name(i))
                        .collect::<Vec<_>>()
                } else {
                    local
                };
                let candidates: Vec<_> = candidates.into_iter().chain(tables).collect();
                let [binding] = candidates.as_slice() else {
                    return Err("Missing or ambiguous named pivot source".into());
                };
                let (sheet, area) = super::super::formulas::resolve_pivot_source(
                    &imported.sheets,
                    &imported.book,
                    *binding,
                    &mut imported.remaining,
                )?;
                (sheet, area, Some(*binding))
            } else {
                (
                    scope.ok_or("Missing pivot source worksheet")?,
                    area(attr(source, "ref").ok_or("Missing pivot source range")?)?,
                    None,
                )
            };
            let location_node = elements(&root.children, "location")
                .first()
                .copied()
                .ok_or("Missing pivot location")?;
            let location = area(attr(location_node, "ref").ok_or("Missing pivot location range")?)?;
            let name = attr(root, "name").ok_or("Missing pivot name")?.to_owned();
            let cache_fields = elements(&cache, "cacheField");
            let source_fields=source[3]-source[1]+1;
            if cache_fields.len()>32768 {
                return Err("Invalid pivot cache fields".into());
            }
            let mut physical=0;
            let mut derived=0;
            let mut field_map=Vec::with_capacity(cache_fields.len());
            for field in &cache_fields {
                let id=if flag(field,"databaseField",true)? {
                    let id=physical;physical+=1;id
                } else {let id=16_384+derived;derived+=1;id};
                field_map.push(id);
            }
            if derived>16_384 {return Err("Invalid pivot cache field mapping".into());}
            if physical != source_fields {
                // The source range can change without refreshing the cache.
                // Its old fields no longer identify local columns reliably;
                // preserve the saved output and package until Excel refreshes it.
                continue;
            }
            let mut groupings=Vec::new();
            for (field,cache_field) in cache_fields.iter().enumerate() {
                if attr(cache_field,"formula").is_some() {
                    if field_map[field] < 16_384 || !elements(&cache_field.children,"fieldGroup").is_empty() { return Err("Invalid calculated pivot field".into()); }
                    continue;
                }
                let groups=elements(&cache_field.children,"fieldGroup");
                let Some(group)=groups.first() else {
                    if field_map[field]>=16_384 {return Err("Missing derived pivot field definition".into());}
                    continue;
                };
                if groups.len()!=1 { return Err("Duplicate pivot grouping definition".into()); }
                let ranges=elements(&group.children,"rangePr");
                let discrete=elements(&group.children,"discretePr");
                if ranges.is_empty() && discrete.is_empty() && field_map[field]<16_384
                    && attr(group,"par").is_some() && index(group,"par")?<cache_fields.len()
                { continue; }
                if !discrete.is_empty() {
                    if !ranges.is_empty() || discrete.len()!=1 || field_map[field]<16_384 {
                        return Err("Invalid discrete pivot grouping".into());
                    }
                    let (base, mut items)=discrete_members(&cache_fields,field,imported.book.date1904,&mut BTreeSet::new(),&mut imported.remaining)?;
                    // Pivot item order may differ from the shared cache's order.
                    let pivot_fields=elements(&root.children,"pivotFields");
                    if let Some(fields)=pivot_fields.first() {
                        let fields=elements(&fields.children,"pivotField");
                        if let Some(field)=fields.get(field) {
                            if let Some(order)=elements(&field.children,"items").first() {
                                let mut ranks=BTreeMap::new();
                                for item in elements(&order.children,"item") {
                                    if attr(item,"t").unwrap_or("data")=="data" {
                                        let item=index(item,"x")?;
                                        if item>=items.len() || ranks.insert(item,ranks.len()).is_some() {return Err("Invalid discrete pivot item order".into());}
                                    }
                                }
                                let mut ordered:Vec<_>=items.into_iter().enumerate().collect();
                                ordered.sort_by_key(|(index,_)|(ranks.get(index).copied().unwrap_or(usize::MAX),*index));
                                items=ordered.into_iter().map(|(_,v)|v).collect();
                            }
                        }
                    }
                    groupings.push(PivotFieldGroup {
                        field,base,name:Some(super::super::xlsx_string::decode(attr(cache_field,"name").ok_or("Missing pivot group name")?)),
                        parent:attr(group,"par").map(|_|index(group,"par")).transpose()?,
                        group_by:"discrete".into(),start:0.,end:0.,interval:1.,auto_start:false,auto_end:false,labels:Vec::new(),items,
                    });
                    continue;
                }

                let [range]=ranges.as_slice() else {return Err("Invalid pivot range grouping".into());};
                let group_by=attr(range,"groupBy").unwrap_or("range");
                let number=|name:&str,default:Option<f64>| -> Result<f64,String> {
                    attr(range,name).map(|s|s.parse::<f64>().map_err(|_|"Invalid pivot grouping number".to_owned()))
                        .transpose()?.or(default).filter(|n|n.is_finite()).ok_or_else(||"Missing pivot grouping number".into())
                };
                let bound=|date,number_name| -> Result<f64,String> {
                    if group_by=="range" {number(number_name,None)} else {
                        PivotDateFilter::parse_input(attr(range,date).ok_or("Missing pivot grouping date")?,imported.book.date1904,imported.remaining)
                    }
                };
                let start=bound("startDate","startNum")?;
                let end=bound("endDate","endNum")?;
                let lists=elements(&group.children,"groupItems");
                let [items]=lists.as_slice() else {return Err("Missing pivot grouping labels".into());};
                let mut labels=Vec::new();
                for node in &items.children {
                    if let xml::Node::Element(item)=node {
                        let Value::Text(label)=shared_value(item,imported.book.date1904)? else {return Err("Invalid pivot grouping label".into());};
                        imported.remaining=imported.remaining.checked_sub(label.len()+64).ok_or("Pivot grouping exceeds limit")?;
                        labels.push(label);
                    }
                }
                groupings.push(PivotFieldGroup {
                    items:Vec::new(),
                    field,base:index(group,"base")?,
                    parent:attr(group,"par").map(|_|index(group,"par")).transpose()?,
                    name:if field_map[field]>=16_384 {Some(super::super::xlsx_string::decode(attr(cache_field,"name").ok_or("Missing pivot group name")?))} else {None},
                    group_by:group_by.into(), start, end,
                    interval:number("groupInterval",Some(1.))?, auto_start:flag(range,"autoStart",true)?,auto_end:flag(range,"autoEnd",true)?,labels,
                });
                if groupings.last().is_some_and(|g|field_map.get(g.base).is_none_or(|&base|base>=16_384)) {return Err("Invalid pivot grouping base".into());}
            }
            let mut values = Vec::new();
            let data_fields = elements(&root.children, "dataFields");
            let data_fields = data_fields
                .first()
                .map_or(&[][..], |f| f.children.as_slice());
            for field in data_fields.iter().filter_map(|node| match node {
                xml::Node::Element(field) if field.tag.rsplit(':').next() == Some("dataField") => {
                    Some(field)
                }
                _ => None,
            }) {
                let extension = elements(&field.children, "dataField")
                    .into_iter()
                    .find(|e| attr(e, "pivotShowAs").is_some());
                let kind = extension
                    .and_then(|e| attr(e, "pivotShowAs"))
                    .or_else(|| attr(field, "showDataAs"))
                    .unwrap_or("normal");
                let kind = match kind {
                    "percentOfTotal" => "totalPercent",
                    "percentOfRow" => "rowPercent",
                    "percentOfCol" => "colPercent",
                    kind => kind,
                };
                let calculation = if kind == "normal" {
                    None
                } else {
                    let mut show = PivotCalculation {
                        kind: kind.into(),
                        base_field: None,
                        base_item: None,
                    };
                    if !show.valid() {
                        return Err("Invalid relative pivot calculation".into());
                    }
                    if show.needs_field() {
                        let base = match attr(field, "baseField") {
                            Some("-1") | None => None,
                            _ => Some(index(field, "baseField")?),
                        };
                        if base.is_some_and(|i| i >= cache_fields.len()) {
                            return Err("Invalid pivot base field".into());
                        }
                        show.base_field = base;
                    }
                    if show.extended() && show.needs_field() && show.base_field.is_none() {
                        return Err("Missing base field for extended pivot calculation".into());
                    }
                    if show.needs_item() && show.base_field.is_some() {
                        show.base_item = Some(match index(field, "baseItem")? {
                            1048828 => PivotItem::Previous,
                            1048829 => PivotItem::Next,
                            item => {
                                let base = show.base_field.ok_or("Missing pivot base field")?;
                                let shared = elements(&cache_fields[base].children, if groupings.iter().any(|g|g.field==base) {"groupItems"} else {"sharedItems"});
                                let shared = shared.first().ok_or("Missing pivot base items")?;
                                let item = shared
                                    .children
                                    .iter()
                                    .filter_map(|node| match node {
                                        xml::Node::Element(e) => Some(e),
                                        _ => None,
                                    })
                                    .nth(item)
                                    .ok_or("Invalid pivot base item")?;
                                PivotItem::Value(shared_value(item, imported.book.date1904)?)
                            }
                        });
                    }
                    Some(show)
                };
                let aggregate = attr(field, "subtotal").unwrap_or("sum");
                if super::super::pivot::aggregate(aggregate).is_none() {
                    return Err("Invalid pivot aggregate".into());
                }
                let field_index = index(field, "fld")?;
                let cache_field = cache_fields
                    .get(field_index)
                    .ok_or("Invalid pivot value field")?;
                let name = attr(field, "name")
                    .or_else(|| attr(cache_field, "name"))
                    .ok_or("Missing pivot value name")?;
                imported.remaining = imported
                    .remaining
                    .checked_sub(name.len() + 128)
                    .ok_or("Pivot values exceed limit")?;
                values.push(PivotValue {
                    calculation,
                    field: field_index,
                    aggregate: aggregate.into(),
                    name: super::super::xlsx_string::decode(name),
                });
            }
            let pivot_fields = elements(&root.children, "pivotFields")
                .first()
                .copied()
                .ok_or("Missing pivot fields")?;
            let pivot_fields: Vec<_> = pivot_fields
                .children
                .iter()
                .filter_map(|node| match node {
                    xml::Node::Element(element)
                        if element.tag.rsplit(':').next() == Some("pivotField") =>
                    {
                        Some(element)
                    }
                    _ => None,
                })
                .collect();
            if pivot_fields.len() != cache_fields.len() {
                return Err("Invalid pivot field count".into());
            }
            let mut layout_fields = Vec::new();
            for (field, definition) in pivot_fields.iter().enumerate() {
                    imported.remaining = imported
                        .remaining
                        .checked_sub(128)
                        .ok_or("Pivot layout exceeds limit")?;
                    let repeat_labels = elements(&definition.children, "pivotField")
                        .into_iter()
                        .map(|extension| flag(extension, "fillDownLabels", false))
                        .collect::<Result<Vec<_>, _>>()?
                        .into_iter()
                        .any(|value| value);
                    let sort = attr(definition, "sortType").unwrap_or("manual");
                    if !matches!(sort, "manual" | "ascending" | "descending") {
                        return Err("Invalid XLSX pivot sort order".into());
                    }
                    let grouped = elements(&cache_fields[field].children, "groupItems");
                    let shared = if grouped.is_empty() { elements(&cache_fields[field].children, "sharedItems") } else { grouped };
                    let shared: Vec<_> = shared.first().map_or(&[][..], |s| s.children.as_slice())
                        .iter().filter_map(|n| match n { xml::Node::Element(e) => Some(e), _ => None }).collect();
                    let mut items = Vec::new();
                    for item in elements(&definition.children, "item") {
                        if attr(item, "t").is_some_and(|t| t != "data") { continue; }
                        let node = shared.get(index(item, "x")?).copied().ok_or("Missing pivot shared item")?;
                        let value = shared_value(node, imported.book.date1904)?;
                        let bytes = match &value { Value::Text(s) | Value::Error(s) => s.len(), _ => 0 };
                        imported.remaining = imported.remaining.checked_sub(bytes.saturating_mul(2) + 128)
                            .ok_or("Pivot shared items exceed limit")?;
                        use super::super::RecordValue as R;
                        items.push(match value {
                            Value::Empty => R::Blank,
                            Value::Text(s) => R::String(s),
                            Value::Error(s) => R::Error(s),
                            Value::Bool(b) => R::Boolean(b),
                            Value::Number(n) if node.tag.rsplit(':').next() == Some("d") => R::Date(n),
                            Value::Number(n) => R::Number(n),
                        });
                    }
                    let scopes = elements(&definition.children, "autoSortScope");
                    let value_sort = if scopes.is_empty() || attr(definition, "sortType").unwrap_or("manual") == "manual" { None } else {
                        let [scope] = scopes.as_slice() else { return Err("Duplicate pivot sort scope".into()); };
                        let areas = elements(&scope.children, "pivotArea");
                        let [area] = areas.as_slice() else { return Err("Invalid pivot sort scope".into()); };
                        let references = elements(&area.children, "reference");
                        if attr(area,"offset").is_some() {continue 'pivots;}
                        let mut measure=None;
                        let mut selected=Vec::new();
                        for reference in references {
                            imported.remaining=imported.remaining.checked_sub(256).ok_or("Pivot sort scope exceeds limit")?;
                            for attribute in ["byPosition","relative","sumSubtotal","countASubtotal","avgSubtotal",
                                "maxSubtotal","minSubtotal","productSubtotal","countSubtotal","stdDevSubtotal",
                                "stdDevPSubtotal","varSubtotal","varPSubtotal"] {
                                if flag(reference,attribute,false)? {continue 'pivots;}
                            }
                            let targets=elements(&reference.children,"x");
                            let [target]=targets.as_slice() else {continue 'pivots;};
                            let mut target=index(target,"v")?;
                            if matches!(attr(reference,"field"),Some("4294967294"|"-2")) {
                                if target>=values.len() || measure.replace(target).is_some() {return Err("Invalid pivot sort measure".into());}
                                continue;
                            }
                            let scope_field=index(reference,"field")?;
                            if selected.iter().any(|(field,_)|*field==Some(scope_field)) {return Err("Duplicate pivot sort scope field".into());}
                            let definition=pivot_fields.get(scope_field).ok_or("Invalid pivot sort scope field")?;
                            if !flag(area,"cacheIndex",false)? {
                                let items=elements(&definition.children,"item");
                                let item=items.get(target).ok_or("Invalid pivot sort scope item")?;
                                if attr(item,"t").is_some_and(|t|t!="data") {continue 'pivots;}
                                target=index(item,"x")?;
                            }
                            let cache_field=cache_fields.get(scope_field).ok_or("Invalid pivot sort scope field")?;
                            let grouped=elements(&cache_field.children,"groupItems");
                            let shared=elements(&cache_field.children,"sharedItems");
                            let list=grouped.first().or_else(||shared.first()).ok_or("Missing pivot sort scope items")?;
                            let item=list.children.iter().filter_map(|n|if let xml::Node::Element(e)=n {Some(e)} else {None})
                                .nth(target).ok_or("Invalid pivot sort scope item")?;
                            let value=shared_value(item,imported.book.date1904)?;
                            super::super::pivot::selected_key(&value,&mut imported.remaining).ok_or("Pivot sort scope exceeds limit")?;
                            selected.push((Some(scope_field),value));
                        }
                        let measure=match measure {Some(m)=>m,None if values.len()==1=>0,None=>continue 'pivots};
                        let opposite=if rows.contains(&field) {&columns} else {&rows};
                        selected.sort_by_key(|(field,_)|opposite.iter().position(|f|Some(*f)==*field));
                        if selected.iter().enumerate().any(|(i,(field,_))|*field!=opposite.get(i).copied()) {continue 'pivots;}
                        let descending = match attr(definition, "sortType") {
                            Some("ascending") => false, Some("descending") => true,
                            _ => return Err("Invalid pivot sort order".into()),
                        };
                        Some(PivotValueSort {scope: selected, measure: Some(measure), descending })
                    };
                    layout_fields.push(PivotFieldLayout {
                        show_all: flag(definition, "showAll", true)?,
                        value_sort,
                        field,
                        items: std::sync::Arc::new(items),
                        sort: sort.into(),
                        compact: flag(definition, "compact", true)?,
                        outline: flag(definition, "outline", true)?,
                        repeat_labels,
                        blank_row: flag(definition, "insertBlankRow", false)?,
                    });
            }
            let legacy_layout = root.attrs.iter().any(|(key, value)| {
                let Some((prefix, local)) = key.split_once(':') else {
                    return false;
                };
                local == "legacyLayout"
                    && value == "1"
                    && root.attrs.iter().any(|(key, value)| {
                        key == &format!("xmlns:{prefix}")
                            && value == "urn:poe-code:spreadsheet:pivots:1"
                    })
            });
            let layout = (!legacy_layout).then_some(PivotLayout {
                compact: flag(root, "compact", true)?,
                outline: flag(root, "outline", false)?,
                compact_data: flag(root, "compactData", true)?,
                outline_data: flag(root, "outlineData", false)?,
                hide_values_row: elements(&root.children, "pivotTableDefinition")
                    .into_iter()
                    .map(|extension| flag(extension, "hideValuesRow", false))
                    .collect::<Result<Vec<_>, _>>()?
                    .into_iter()
                    .any(|value| value),
                indent: attr(root, "indent")
                    .map(|value| value.parse::<u8>())
                    .transpose()
                    .map_err(|_| "Invalid XLSX pivot indent")?
                    .unwrap_or(1),
                fields: layout_fields,
            });
            let mut subtotals = Vec::new();
            for &field in rows.iter().chain(&columns) {
                let definition = pivot_fields
                    .get(field)
                    .ok_or("Invalid pivot subtotal field")?;
                let flag = |name, default| match attr(definition, name) {
                    Some("1" | "true") => Ok(true),
                    Some("0" | "false") => Ok(false),
                    None => Ok(default),
                    _ => Err("Invalid XLSX pivot subtotal flag"),
                };
                let mut aggregates = Vec::new();
                for (name, attribute, _, _) in super::super::pivot::SUBTOTALS {
                    if flag(attribute, name == "automatic")? {
                        aggregates.push(name.into());
                    }
                }
                if !aggregates.is_empty() {
                    imported.remaining = imported
                        .remaining
                        .checked_sub(512)
                        .ok_or("Pivot subtotals exceed limit")?;
                    subtotals.push(PivotSubtotal {
                        field,
                        aggregates,
                        at_top: flag("subtotalTop", true)?,
                    });
                }
            }
            let mut collapsed = Vec::new();
            let mut selections = BTreeMap::<usize, Option<BTreeSet<usize>>>::new();
            for (field, definition) in pivot_fields.iter().enumerate() {
                let items = elements(&definition.children, "item");
                // Non-OLAP ShowDetails is sd (default true), not the OLAP d flag.
                // ClosedXML's XLPivotFieldItem documents the corrected OI29500 mapping.
                let hidden = items
                    .iter()
                    .filter(|item| {
                        matches!(attr(item, "sd"), Some("0" | "false"))
                            && attr(item, "t").is_none_or(|t| t == "data")
                    })
                    .collect::<Vec<_>>();
                if !hidden.is_empty() {
                    let shared = elements(&cache_fields[field].children, if groupings.iter().any(|g|g.field==field) {"groupItems"} else {"sharedItems"})
                        .first()
                        .copied()
                        .ok_or("Missing collapsed pivot values")?;
                    let cached = shared
                        .children
                        .iter()
                        .filter_map(|node| {
                            if let xml::Node::Element(element) = node {
                                Some(element)
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>();
                    imported.remaining = imported
                        .remaining
                        .checked_sub(
                            cached
                                .len()
                                .saturating_mul(32)
                                .saturating_add(hidden.len().saturating_mul(96)),
                        )
                        .ok_or("Collapsed pivot items exceed limit")?;
                    let values = hidden
                        .into_iter()
                        .map(|item| {
                            shared_value(
                                cached
                                    .get(index(item, "x")?)
                                    .copied()
                                    .ok_or("Missing collapsed pivot item")?,
                                imported.book.date1904,
                            )
                        })
                        .collect::<Result<Vec<_>, String>>()?;
                    collapsed.push(PivotCollapsed {
                        field,
                        items: values,
                    });
                }
                if items
                    .iter()
                    .any(|item| matches!(attr(item, "h"), Some("1" | "true")))
                {
                    let mut selected = BTreeSet::new();
                    for item in items {
                        if matches!(attr(item, "h"), Some("1" | "true"))
                            || attr(item, "t").is_some_and(|t| t != "data")
                        {
                            continue;
                        }
                        imported.remaining = imported
                            .remaining
                            .checked_sub(64)
                            .ok_or("Pivot selection exceeds limit")?;
                        selected.insert(index(item, "x")?);
                    }
                    selections.insert(field, Some(selected));
                }
            }
            let mut filter_order = Vec::new();
            for field in elements(&root.children, "pageField") {
                let field_index = index(field, "fld")?;
                imported.remaining = imported
                    .remaining
                    .checked_sub(filter_order.len() + 64)
                    .ok_or("Pivot filter order exceeds limit")?;
                if filter_order.contains(&field_index) {
                    return Err("Duplicate pivot page field".into());
                }
                filter_order.push(field_index);
                let definition = pivot_fields
                    .get(field_index)
                    .ok_or("Invalid pivot filter field")?;
                if let Some(item) = attr(field, "item") {
                    let item = item
                        .parse::<usize>()
                        .map_err(|_| "Invalid selected pivot item")?;
                    // pageField.item indexes the pivot field's items; each
                    // item's x then indexes the cache's shared values.
                    let items = elements(&definition.children, "item");
                    let value_index = index(
                        items
                            .get(item)
                            .copied()
                            .ok_or("Missing selected pivot item")?,
                        "x",
                    )?;
                    let selected = selections.entry(field_index).or_insert(None);
                    let allowed = selected
                        .as_ref()
                        .is_none_or(|items| items.contains(&value_index));
                    *selected = Some(if allowed {
                        BTreeSet::from([value_index])
                    } else {
                        BTreeSet::new()
                    });
                } else {
                    selections.entry(field_index).or_insert(None);
                }
            }
            let mut filters = Vec::new();
            let pages: Vec<_> = filter_order
                .into_iter()
                .map(|field| (field, selections.remove(&field).expect("page selection")))
                .collect();
            // Hidden items on fields outside the layout are dormant choices,
            // not active filters or additional page fields.
            selections.retain(|field, _| rows.contains(field) || columns.contains(field));
            for (field, selected) in pages.into_iter().chain(selections) {
                let selected = selected
                    .map(|selected| {
                        let shared = elements(&cache_fields[field].children, if groupings.iter().any(|g|g.field==field) {"groupItems"} else {"sharedItems"})
                            .first()
                            .copied()
                            .ok_or("Missing pivot filter values")?;
                        let items: Vec<_> = shared
                            .children
                            .iter()
                            .filter_map(|node| {
                                if let xml::Node::Element(element) = node {
                                    Some(element)
                                } else {
                                    None
                                }
                            })
                            .collect();
                        imported.remaining = imported
                            .remaining
                            .checked_sub(items.len().saturating_mul(32))
                            .ok_or("Pivot selection exceeds limit")?;
                        selected
                            .into_iter()
                            .map(|item| {
                                shared_value(
                                    items
                                        .get(item)
                                        .copied()
                                        .ok_or("Missing selected pivot value")?,
                                    imported.book.date1904,
                                )
                            })
                            .collect::<Result<Vec<_>, String>>()
                    })
                    .transpose()?;
                filters.push(PivotFilter {
                    date: None,
                    value: None,
                    field,
                    selected,
                    label: None,
                });
            }
            let mut value_order = BTreeMap::new();
            for container in &root.children {
                let xml::Node::Element(container) = container else {
                    continue;
                };
                if container.tag.rsplit(':').next() != Some("filters") {
                    continue;
                }
                for node in &container.children {
                    let xml::Node::Element(condition) = node else {
                        continue;
                    };
                    if condition.tag.rsplit(':').next() != Some("filter") {
                        return Err("Unsupported XLSX pivot condition".into());
                    }
                    let field = index(condition, "fld")?;
                    if field >= cache_fields.len() {
                        return Err("Invalid pivot condition field".into());
                    }
                    let kind = attr(condition, "type").unwrap_or("unknown");
                    if attr(condition, "mpFld").is_some_and(|v| v != "-1")
                        || attr(condition, "iMeasureHier").is_some_and(|v| v != "-1")
                    {
                        return Err("Pivot member-property conditions are not supported yet".into());
                    }
                    if !kind.starts_with("caption")
                        && !kind.starts_with("value")
                        && !matches!(kind, "count" | "percent" | "sum")
                    {
                        if attr(condition, "iMeasureFld").is_some_and(|v| v != "-1")
                            || attr(condition, "stringValue1").is_some()
                            || attr(condition, "stringValue2").is_some()
                            || !elements(&condition.children, "top10").is_empty()
                        {
                            return Err("Invalid pivot date condition".into());
                        }
                        let mut operator = kind.strip_prefix("date").unwrap_or(kind).to_owned();
                        if kind.starts_with("date") && operator.is_ascii() && !operator.is_empty() {
                            operator[..1].make_ascii_lowercase();
                        }
                        let mut date = PivotDateFilter {
                            operator,
                            value: None,
                            second: None,
                        };
                        let dynamic = elements(&condition.children, "dynamicFilter");
                        if date.fixed() {
                            if !kind.starts_with("date") || !dynamic.is_empty() {
                                return Err("Invalid pivot date comparison".into());
                            }
                            let (first, second) =
                                comparison_operands(condition, date.comparison())?;
                            date.value = Some(first);
                            date.second = second;
                        } else {
                            if kind.starts_with("date")
                                || dynamic.len() != 1
                                || attr(dynamic[0], "type") != Some(kind)
                                || !elements(&condition.children, "customFilters").is_empty()
                            {
                                return Err("Invalid pivot date period".into());
                            }
                            for name in ["val", "maxVal"] {
                                if let Some(value) = attr(dynamic[0], name) {
                                    value
                                        .parse::<f64>()
                                        .ok()
                                        .filter(|v| v.is_finite())
                                        .ok_or("Invalid pivot date bound")?;
                                }
                            }
                        }
                        date.validate(&mut imported.remaining)?;
                        if let Some(filter) = filters.iter_mut().find(|f| f.field == field) {
                            if filter.date.replace(date).is_some() {
                                return Err("Duplicate pivot date condition".into());
                            }
                        } else {
                            filters.push(PivotFilter {
                                field,
                                selected: None,
                                label: None,
                                value: None,
                                date: Some(date),
                            });
                        }
                        continue;
                    }
                    let top = matches!(kind, "count" | "percent" | "sum");
                    let (operator, numeric) = if let Some(op) = kind.strip_prefix("caption") {
                        if attr(condition, "iMeasureFld").is_some_and(|v| v != "-1") {
                            return Err("Invalid pivot label measure".into());
                        }
                        (op, false)
                    } else if let Some(op) = kind.strip_prefix("value") {
                        (op, true)
                    } else if top {
                        (kind, true)
                    } else {
                        return Err(format!("Pivot condition {kind} is not supported yet"));
                    };
                    let mut operator = operator.to_owned();
                    if !operator.is_ascii() || operator.is_empty() {
                        return Err("Invalid pivot label operator".into());
                    }
                    operator[..1].make_ascii_lowercase();
                    if numeric {
                        imported.remaining = imported
                            .remaining
                            .checked_sub(512)
                            .ok_or("Pivot value filters exceed limit")?;
                        let measure = index(condition, "iMeasureFld")?;
                        if measure >= values.len() {
                            return Err("Invalid pivot filter measure".into());
                        }
                        let (operator, first, second) = if top {
                            let filters = elements(&condition.children, "top10");
                            if filters.len() != 1
                                || !elements(&condition.children, "customFilter").is_empty()
                            {
                                return Err("Invalid pivot top filter".into());
                            }
                            let filter = filters[0];
                            if flag(filter, "percent", false)? != (kind == "percent") {
                                return Err("Invalid pivot top filter percentage".into());
                            }
                            let top = flag(filter, "top", true)?;
                            let value = attr(filter, "val")
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|v| v.is_finite())
                                .ok_or("Invalid pivot top filter amount")?;
                            let mut kind = kind.to_owned();
                            kind[..1].make_ascii_uppercase();
                            (
                                format!("{}{kind}", if top { "top" } else { "bottom" }),
                                value,
                                None,
                            )
                        } else {
                            let (first, second) = comparison_operands(condition, &operator)?;
                            (operator, first, second)
                        };
                        let value = PivotValueFilter {
                            operator,
                            measure: Some(measure),
                            value: first,
                            second,
                        };
                        value.validate(&mut imported.remaining)?;
                        let order = attr(condition, "evalOrder")
                            .unwrap_or("0")
                            .parse::<i32>()
                            .map_err(|_| "Invalid pivot filter order")?;
                        value_order.insert(field, (order, value_order.len()));
                        if let Some(filter) = filters.iter_mut().find(|f| f.field == field) {
                            if filter.value.replace(value).is_some() {
                                return Err("Duplicate pivot value condition".into());
                            }
                        } else {
                            filters.push(PivotFilter {
                                date: None,
                                field,
                                selected: None,
                                label: None,
                                value: Some(value),
                            });
                        }
                        continue;
                    }
                    let value =
                        attr(condition, "stringValue1").ok_or("Missing pivot label operand")?;
                    let second = attr(condition, "stringValue2");
                    imported.remaining = imported
                        .remaining
                        .checked_sub(
                            value
                                .len()
                                .saturating_add(second.map_or(0, str::len))
                                .saturating_mul(2)
                                .saturating_add(128),
                        )
                        .ok_or("Pivot label filters exceed limit")?;
                    let label = PivotLabelFilter {
                        operator,
                        value: super::super::xlsx_string::decode(value),
                        second: second.map(super::super::xlsx_string::decode),
                    };
                    label.validate(&mut imported.remaining)?;
                    if let Some(filter) = filters.iter_mut().find(|f| f.field == field) {
                        if filter.label.replace(label).is_some() {
                            return Err("Duplicate pivot label condition".into());
                        }
                    } else {
                        filters.push(PivotFilter {
                            date: None,
                            value: None,
                            field,
                            selected: None,
                            label: Some(label),
                        });
                    }
                }
            }
            imported.remaining = imported
                .remaining
                .checked_sub(name.len().saturating_mul(2) + 512)
                .ok_or("Pivot definitions exceed limit")?;
            filters.sort_by_key(|filter| value_order.get(&filter.field).copied());
            let mut captions = PivotCaptions {
                measure_total: None,
                error: if flag(root, "showError", false)? { Some(super::super::xlsx_string::decode(attr(root, "errorCaption").unwrap_or(""))) } else { None },
                subtotals: Vec::new(),
                fields: Vec::new(),
                row_header: attr(root, "rowHeaderCaption").map(super::super::xlsx_string::decode),
                column_header: attr(root, "colHeaderCaption")
                    .map(super::super::xlsx_string::decode),
                data: attr(root, "dataCaption").map(super::super::xlsx_string::decode),
                grand_total: attr(root, "grandTotalCaption").map(super::super::xlsx_string::decode),
            };
            for (field, definition) in pivot_fields.iter().enumerate() {
                for (attribute, captions) in [("name", &mut captions.fields), ("subtotalCaption", &mut captions.subtotals)] {
                    if let Some(name) = attr(definition, attribute) {
                        imported.remaining = imported.remaining.checked_sub(name.len().saturating_add(64))
                            .ok_or("Pivot captions exceed limit")?;
                        captions.push((field, super::super::xlsx_string::decode(name)));
                    }
                }
            }
            let Some(calculated_items) = calculated_items(&cache, &cache_fields, &pivot_fields,
                imported.book.date1904, &mut imported.remaining) else {
                // Keep the saved report for positional, subtotal and other
                // item scopes that cannot yet be recalculated.
                continue;
            };
            let mut pivot = PivotTable {
                calculated_items,
            calculated_fields: Vec::new(),
                groupings,
                collapsed,
                captions,
                name: name.clone(),
                sheet,
                row: location[0],
                column: location[1],
                source_binding,
                source_sheet,
                source,
                rows,
                columns,
                data_axis,
                subtotals,
                layout,
                values,
                filters,
                row_totals: !matches!(attr(root, "colGrandTotals"), Some("0" | "false")),
                column_totals: !matches!(attr(root, "rowGrandTotals"), Some("0" | "false")),
            };
            let (header_rows, label_columns) = pivot.header_size();
            let data_axis = pivot.data_axis();
            let slots = pivot.row_slots();
            if let Some(layout) = &pivot.layout {
                // Excel can omit localized default captions from the definition.
                // Capture them from the saved report before its result cells are cleared.
                let cached = |row: usize, column: usize| {
                    let row = location[0].checked_add(row)?;
                    let column = location[1].checked_add(column)?;
                    if row > location[2] || column > location[3] { return None; }
                    match imported.sheets[sheet].cells.get(&(row, column))?.value.as_ref()? {
                        Value::Text(text) => Some(text.clone()),
                        _ => None,
                    }
                };
                let offset = |name, default| attr(location_node, name).and_then(|s| s.parse::<usize>().ok()).unwrap_or(default);
                let first_data_row = offset("firstDataRow", header_rows);
                let first_data_col = offset("firstDataCol", label_columns);
                let first_header_row = offset("firstHeaderRow", usize::from(header_rows > 1));
                let grouped = layout.fields.iter().any(|field| field.compact);
                if grouped && !pivot.rows.is_empty() && attr(root, "rowHeaderCaption").is_none() {
                    if let Some(caption) = first_data_row.checked_sub(1).and_then(|r| cached(r, 0)) {
                        pivot.captions.row_header = Some(caption);
                    }
                }
                if grouped && first_header_row > 0 && first_data_row > 1 && attr(root, "colHeaderCaption").is_none() {
                    if let Some(caption) = cached(0, first_data_col) { pivot.captions.column_header = Some(caption); }
                }
                if attr(root, "grandTotalCaption").is_none() {
                    for (tag, rows) in [("rowItems", true), ("colItems", false)] {
                        if rows && (!pivot.row_totals || data_axis.is_some_and(|a| a.rows) && pivot.values.len() > 1)
                            || !rows && !pivot.column_totals { continue; }
                        let Some(items) = elements(&root.children, tag).first().copied() else { continue; };
                        let items = elements(&items.children, "i");
                        let start = if rows { first_data_row } else { first_data_col };
                        let extent = if rows { location[2] - location[0] + 1 } else { location[3] - location[1] + 1 };
                        // Refreshable exports may contain only placeholder axis items.
                        if extent.checked_sub(start) != Some(items.len()) { continue; }
                        let caption = items.iter().enumerate().filter(|(_, item)| attr(item, "t") == Some("grand"))
                            .find_map(|(index, _)| {
                                if rows {
                                    let slot = slots.get(usize::from(data_axis.is_some_and(|a| a.rows && a.position == 0))).map_or(0, |s| s.0);
                                    cached(start.checked_add(index)?, slot)
                                } else {
                                    cached(first_header_row.checked_add(usize::from(data_axis.is_some_and(|a| !a.rows && a.position == 0)))?, start.checked_add(index)?)
                                }
                            });
                        if let Some(caption) = caption { pivot.captions.grand_total = Some(caption); break; }
                    }
                }
                // Multi-measure row totals have their own localized caption,
                // independent of the ordinary grand-total column heading.
                if pivot.column_totals && !pivot.rows.is_empty()
                    && data_axis.is_some_and(|a| a.rows) && pivot.values.len() > 1 {
                    if let Some(axis) = elements(&root.children, "rowItems").first() {
                        let items = elements(&axis.children, "i");
                        let extent = location[2] - location[0] + 1;
                        let complete = extent.checked_sub(first_data_row) == Some(items.len());
                        let placeholders = items.len() == pivot.values.len()
                            && items.iter().all(|item| attr(item, "t") == Some("grand"));
                        let start = if complete { Some(first_data_row) }
                            else if placeholders { extent.checked_sub(items.len()) }
                            else { None };
                        if let Some(start) = start {
                            let slot = slots.get(usize::from(data_axis.is_some_and(|a| a.position == 0))).map_or(0, |s| s.0);
                            let mut template = None;
                            let mut valid = true;
                            let mut measures = BTreeSet::new();
                            for (index, item) in items.iter().enumerate().filter(|(_, item)| attr(item, "t") == Some("grand")) {
                                imported.remaining = imported.remaining.checked_sub(128).ok_or("Pivot captions exceed limit")?;
                                let measure = attr(item, "i").unwrap_or("0").parse::<usize>().ok();
                                let Some((measure, name)) = measure.and_then(|i| pivot.values.get(i).map(|v| (i, v.name.as_str()))) else { valid = false; break; };
                                let Some(caption) = cached(start + index, slot) else { valid = false; break; };
                                if name.is_empty() { valid = false; break; }
                                let Some((prefix, suffix)) = caption.split_once(name) else { valid = false; break; };
                                let current = (prefix.to_owned(), suffix.to_owned());
                                imported.remaining = imported.remaining.checked_sub(caption.len().saturating_mul(2)).ok_or("Pivot captions exceed limit")?;
                                if template.as_ref().is_some_and(|old| *old != current) || !measures.insert(measure) { valid = false; break; }
                                template = Some(current);
                            }
                            if valid && measures.len() == pivot.values.len() { pivot.captions.measure_total = template; }
                        }
                    }
                }
                for caption in [&pivot.captions.row_header, &pivot.captions.column_header, &pivot.captions.grand_total].into_iter().flatten() {
                    imported.remaining = imported.remaining.checked_sub(caption.len().saturating_mul(2)).ok_or("Pivot captions exceed limit")?;
                }
            }
            pivot.remap_fields(|field|field_map.get(field).copied().unwrap_or(usize::MAX));
            if cache_fields.iter().any(|field| attr(field,"formula").is_some()) {
                let mut formula_fields = Vec::new();
                for (index, cache_field) in cache_fields.iter().enumerate() {
                    let field=field_map[index];
                    // Cached formulas use cache names, even after worksheet
                    // headers change. Bind to identities before rendering them
                    // with current source names for editing or export.
                    let name=attr(cache_field,"name").ok_or("Missing pivot field name")?;
                    imported.remaining=imported.remaining.checked_sub(name.len().saturating_mul(4).saturating_add(128)).ok_or("Pivot formula exceeds limit")?;
                    let name=super::super::xlsx_string::decode(name);
                    formula_fields.push((field,name));
                }
                for (index, cache_field) in cache_fields.iter().enumerate() {
                    if let Some(formula)=attr(cache_field,"formula") {
                        let definition=super::super::PivotCalculatedField::new(field_map[index],formula_fields[index].1.clone(),formula.into(),&formula_fields,&mut imported.remaining)?;
                        pivot.calculated_fields.push(definition);
                    }
                }
            }
            if pivot.validate_calculated_items(&mut imported.remaining).is_err() {
                continue;
            }
            if sheet == source_sheet
                && source[0] <= location[2]
                && location[0] <= source[2]
                && source[1] <= location[3]
                && location[1] <= source[3]
            {
                return Err("Pivot results overlap their source data".into());
            }
            // Display names are worksheet-scoped; internal IDs are workbook-wide.
            // Keep existing IDs where possible without capturing another pivot.
            let mut id = name;
            let mut suffix = imported.book.pivots.len();
            while id.len() > 256 || imported.book.pivots.contains_key(&id) {
                imported.remaining = imported
                    .remaining
                    .checked_sub(64)
                    .ok_or("Pivot identities exceed limit")?;
                id = format!("pivot-{suffix}");
                suffix += 1;
            }
            imported.book.pivots.insert(id, pivot);
            // Existing Excel result cells are caches. Keep their appearance,
            // but recalculate their values from the persisted definition.
            // Merged pivot labels are cached layout too. Retaining them as
            // authored merges would obstruct the recalculated result.
            imported.remaining = imported
                .remaining
                .checked_sub(imported.sheets[sheet].merges.len().saturating_mul(32))
                .ok_or("Pivot result area exceeds limit")?;
            imported.sheets[sheet]
                .merges
                .retain(|&[r, c, width, height]| {
                    !(r >= location[0]
                        && c >= location[1]
                        && r <= location[2]
                        && c <= location[3]
                        && height <= location[2] - r + 1
                        && width <= location[3] - c + 1)
                });
            for (&(r, c), cell) in imported.sheets[sheet]
                .cells
                .range_mut((location[0], location[1])..=(location[2], location[3]))
            {
                if (location[1]..=location[3]).contains(&c)
                    && (location[0]..=location[2]).contains(&r)
                {
                    imported.remaining = imported
                        .remaining
                        .checked_sub(64)
                        .ok_or("Pivot result area exceeds limit")?;
                    cell.value = None;
                    cell.formula = None;
                    cell.openformula = None;
                    cell.formula_display = None;
                    cell.rich_text = None;
                    cell.phonetics = None;
                }
            }
        }
    }
    Ok(())
}
