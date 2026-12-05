//! Real OOXML pivot definitions and refreshable caches. Like XlsxWriter
//! 238e935a (LICENSE.XlsxWriter), Excel rebuilds axis items on refresh.
//! Calculated worksheet cells remain available to readers before that refresh.
use super::super::{PivotItem, PivotSource, PivotTable, formulas::SpillCache, model::Workbook};
use super::{REL, SS, Sheet, Value, XML, escaped, tables};
use std::{collections::BTreeMap, fmt::Write};

fn item(value: &Value<String>, work: &mut usize) -> Option<String> {
    *work = work.checked_sub(
        128 + match value {
            Value::Text(s) | Value::Error(s) => s.len().checked_mul(8)?,
            _ => 0,
        },
    )?;
    Some(match value {
        Value::Empty => "<m/>".into(),
        Value::Text(s) => format!(
            r#"<s v="{}"/>"#,
            escaped(s).replace('\n', "&#10;").replace('\t', "&#9;")
        ),
        Value::Error(s) => format!(r#"<e v="{}"/>"#, escaped(s)),
        Value::Number(n) if n.is_finite() => format!(r#"<n v="{}"/>"#, super::attribute_number(*n)),
        Value::Bool(b) => format!(r#"<b v="{}"/>"#, u8::from(*b)),
        _ => return None,
    })
}

pub(super) fn write(
    pivot: &PivotTable,
    id: usize,
    sheets: &[Sheet<String>],
    book: &Workbook,
    spills: Option<&SpillCache>,
    work: &mut usize,
) -> Option<(String, String)> {
    let (source_sheet, area) = if pivot.source_binding.is_some() {
        if let Some(source) =
            spills.and_then(|s| s.pivot_sources.get(&(pivot.sheet, pivot.row, pivot.column)))
        {
            *source
        } else {
            super::super::formulas::resolve_pivot_source(sheets, book, pivot.source_binding?, work)
                .ok()?
        }
    } else {
        (pivot.source_sheet, pivot.source)
    };
    let [top, left, bottom, right] = area;
    let source = sheets.get(source_sheet)?;
    let rows = super::super::pivot::source_rows(
        source.cells.range((top + 1, 0)..=(bottom, usize::MAX)).map(|(&p, _)| p)
            .chain(spills.into_iter().flat_map(|s| s.values.range(
                (source_sheet, top + 1, 0)..=(source_sheet, bottom, usize::MAX)
            ).map(|(&(_, r, c), _)| (r, c)))),
        area, work,
    )?;
    let value = |row, column| {
        spills
            .and_then(|s| s.values.get(&(source_sheet, row, column)))
            .or_else(|| {
                source
                    .cells
                    .get(&(row, column))
                    .and_then(|c| c.value.as_ref())
            })
            .unwrap_or(&Value::Empty)
    };
    let source_count = right.checked_sub(left)?.checked_add(1)?;
    let mut field_ids:Vec<_>=(0..source_count).collect();
    field_ids.extend(pivot.groupings.iter().filter(|g|g.name.is_some()).map(|g|g.field));
    field_ids.extend(pivot.calculated_fields.iter().map(|f|f.field));
    field_ids[source_count..].sort_unstable();
    let field_count=field_ids.len();
    let field_indexes:BTreeMap<_,_>=field_ids.iter().enumerate().map(|(index,&field)|(field,index)).collect();
    *work = work.checked_sub(field_count.checked_mul(512)?)?;
    // Manual groups reference a shared-item index for every physical member.
    // Include absent members so refreshing after a deletion does not erase a group.
    let mut discrete_sources = BTreeMap::new();
    for group in pivot.groupings.iter().filter(|g| g.group_by == "discrete") {
        if discrete_sources.contains_key(&group.base) { continue; }
        let mut values = BTreeMap::new();
        for &row in rows.keys() {
            let v = value(row, left + group.base);
            values.insert(item(v, work)?, v.clone());
        }
        for g in pivot.groupings.iter().filter(|g| g.base == group.base && g.group_by == "discrete") {
            for v in g.items.iter().flat_map(|(_, members)| members) {
                values.insert(item(v, work)?, v.clone());
            }
        }
        // A grouped physical field caches displayed categories here, not raw
        // source values. Those captions must not become manual-group members.
        if !pivot.groupings.iter().any(|g| g.field == group.base) {
        for cached in pivot.layout.iter().flat_map(|l| &l.fields).filter(|f| f.field == group.base).flat_map(|f| f.items.iter()) {
            let value = super::super::pivot::field_item_value(cached, work)?;
            values.insert(item(&value, work)?, value);
        }
        for v in pivot.filters.iter().filter(|f| f.field == group.base).flat_map(|f| f.selected.iter().flatten())
            .chain(pivot.collapsed.iter().filter(|c| c.field == group.base).flat_map(|c| &c.items))
            .chain(pivot.values.iter().filter_map(|v| {
                let c=v.calculation.as_ref()?;
                if c.base_field!=Some(group.base) {return None;}
                if let Some(PivotItem::Value(v))=&c.base_item {Some(v)} else {None}
            }))
            .chain(pivot.layout.iter().flat_map(|l| &l.fields).filter_map(|f| f.value_sort.as_ref()).flat_map(|s| &s.scope).filter_map(|(f,v)| (*f == Some(group.base)).then_some(v)))
            .chain(pivot.calculated_items.iter().filter(|i| i.field == group.base).map(|i| &i.item))
        { values.insert(item(v, work)?, v.clone()); }
        }
        discrete_sources.insert(group.base, values.into_values().collect::<Vec<_>>());
    }
    let mut formula_names = BTreeMap::new();
    for &field in &field_ids {
        let name = if let Some(formula)=pivot.calculated_fields.iter().find(|f|f.field==field) {&formula.name}
            else if let Some(name)=pivot.groupings.iter().find(|g|g.field==field).and_then(|g|g.name.as_ref()) {name}
            else {let Value::Text(name)=value(top,left+field) else {return None};name};
        *work=work.checked_sub(name.len().checked_add(128)?)?;
        formula_names.insert(field,name.clone());
    }
    let mut cache_fields = String::new();
    let mut field_xml = Vec::new();
    let mut sort_items = BTreeMap::<usize, Vec<_>>::new();
    let mut sort_indexes = BTreeMap::new();
    for owner in pivot.layout.iter().flat_map(|layout| &layout.fields) {
        if let Some(sort)=&owner.value_sort {
            for (i,(field,value)) in sort.scope.iter().enumerate() {
                *work=work.checked_sub(128)?;
                sort_items.entry((*field)?).or_default().push(((owner.field,i),value));
            }
        }
    }
    let mut pages = String::new();
    let mut page_count = 0;
    let mut base_indexes = BTreeMap::new();
    let mut item_indexes = BTreeMap::new();
    let mut calculated_scope_indexes = BTreeMap::new();
    for field in field_ids {
        let grouping=pivot.groupings.iter().find(|g|g.field==field);
        let calculated=pivot.calculated_fields.iter().find(|f|f.field==field);
        let name=formula_names.get(&field)?;
        *work = work.checked_sub(name.len().checked_mul(8)?)?;
        let filter = pivot.filters.iter().find(|filter| filter.field == field);
        let field_layout = pivot.layout.as_ref().and_then(|l| l.fields.iter().find(|f| f.field == field));
        let cached_values = match field_layout {
            Some(layout) => layout.items.iter().map(|v| super::super::pivot::field_item_value(v, work)).collect::<Option<Vec<_>>>()?,
            None => Vec::new(),
        };
        let mut date_items = std::collections::BTreeSet::new();
        if let Some(layout) = field_layout {
            for value in layout.items.iter() {
                if let super::super::RecordValue::Date(n) = value {
                    *work = work.checked_sub(96)?;
                    date_items.insert(super::super::pivot::number_key(*n));
                }
            }
        }
        let item_xml = |value: &Value<String>, work: &mut usize| -> Option<String> {
            if let Value::Number(n) = value
                && date_items.contains(&super::super::pivot::number_key(*n)) {
                // Cache dates use the workbook null date and the Gregorian calendar.
                // Keep day and clock arithmetic separate: scaled modern serials exceed
                // the display formatter's exact-integer range at subsecond precision.
                *work = work.checked_sub(128)?;
                let epoch = if book.date1904 { 24107 } else { 25569 };
                let day = n.floor() as i64;
                use crate::commands::coreutils::{civil_from_days, days_from_civil};
                if !n.is_finite() || !(days_from_civil(1, 1, 1) + epoch..=days_from_civil(9999, 12, 31) + epoch).contains(&day) {
                    return None;
                }
                let nanos = ((n - day as f64) * 86_400_000_000_000.).round() as i64;
                let (year, month, day) = civil_from_days(day - epoch + nanos.div_euclid(86_400_000_000_000));
                if !(1..=9999).contains(&year) { return None; }
                let clock = nanos.rem_euclid(86_400_000_000_000);
                let seconds = clock / 1_000_000_000;
                return Some(format!(r#"<d v="{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:09}"/>"#,
                    seconds / 3600, seconds / 60 % 60, seconds % 60, clock % 1_000_000_000));
            }
            item(value, work)
        };
        let mut canonical = BTreeMap::new();
        for value in &cached_values {
            canonical.entry(super::super::pivot::selected_key(value, work)?).or_insert(value);
        }
        if grouping.is_none() && field_layout.is_some_and(|l| !l.items.is_empty()) {
            for &row in rows.keys() {
                let v = value(row, left + field);
                canonical.entry(super::super::pivot::selected_key(v, work)?).or_insert(v);
            }
        }
        let canonical_value = |v, work: &mut usize| -> Option<&Value<String>> {
            let key = super::super::pivot::selected_key(v, work)?;
            Some(canonical.get(&key).copied().unwrap_or(v))
        };
        // Shared items are needed for filter selections, including selected
        // values absent from today's source data. Unfiltered caches need none.
        let mut shared = BTreeMap::<String, (usize, bool)>::new();
        if grouping.is_none() && field_layout.is_some_and(|l| !l.items.is_empty()) {
            let selected = match filter.and_then(|f| f.selected.as_ref()) {
                Some(values) => Some(values.iter().map(|v| super::super::pivot::selected_key(v, work))
                    .collect::<Option<std::collections::BTreeSet<_>>>()?),
                None => None,
            };
            for v in cached_values.iter().chain(rows.keys().map(|&row| value(row, left + field))) {
                let v = canonical_value(v, work)?;
                let key = super::super::pivot::selected_key(v, work)?;
                let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                let index = shared.len();
                shared.entry(item_xml(v, work)?).or_insert((index, visible));
            }
        }
        if let Some(values) = discrete_sources.get(&field) {
            let selected = match filter.and_then(|f| f.selected.as_ref()) {
                Some(values) => Some(values.iter().map(|v| super::super::pivot::selected_key(v, work)).collect::<Option<std::collections::BTreeSet<_>>>()?),
                None => None,
            };
            for value in values {
                let value = canonical_value(value, work)?;
                let key=super::super::pivot::selected_key(value, work)?;
                let index=shared.len();
                shared.entry(item_xml(value,work)?).or_insert((index,selected.as_ref().is_none_or(|s|s.contains(&key))));
            }
        }
        if let Some(selected) = filter.and_then(|f| f.selected.as_ref()).filter(|_|grouping.is_none()) {
            let mut selected_items = std::collections::BTreeSet::new();
            let mut selected_text = std::collections::BTreeSet::new();
            for v in selected {
                selected_items.insert(item_xml(canonical_value(v, work)?, work)?);
                if let Value::Text(s) = v {
                    selected_text.insert(super::super::collation::key(s, false, work)?);
                }
            }
            for &row in rows.keys() {
                let v = canonical_value(value(row, left + field), work)?;
                let xml = item_xml(v, work)?;
                let selected = selected_items.contains(&xml)
                    || if let Value::Text(s) = v {
                        selected_text.contains(&super::super::collation::key(s, false, work)?)
                    } else {
                        false
                    };
                let index = shared.len();
                shared.entry(xml).or_insert((index, selected));
            }
            for xml in selected_items {
                let index = shared.len();
                shared.entry(xml).or_insert((index, true));
            }
        }
        let scope_items=sort_items.get(&field).map_or(&[][..],Vec::as_slice);
        let base_items: Vec<_> = pivot
            .values
            .iter()
            .enumerate()
            .filter_map(|(index, value)| {
                let calculation = value.calculation.as_ref()?;
                if calculation.base_field != Some(field) {
                    return None;
                }
                let PivotItem::Value(value) = calculation.base_item.as_ref()? else {
                    return None;
                };
                Some((index, value))
            })
            .collect();
        let collapsed = pivot.collapsed.iter().find(|item| item.field == field);
        let collapsed_keys = match collapsed {
            Some(c) => c
                .items
                .iter()
                .map(|v| super::super::pivot::selected_key(v, work))
                .collect::<Option<std::collections::BTreeSet<_>>>()?,
            None => std::collections::BTreeSet::new(),
        };
        let mut collapsed_indexes = std::collections::BTreeSet::new();
        let calculated_items: Vec<_> = pivot.calculated_items.iter().enumerate().filter(|(_, item)| item.field == field).collect();
        let calculated_scope: Vec<_> = pivot.calculated_items.iter().enumerate()
            .flat_map(|(i, item)| item.scope.iter().enumerate().filter(move |(_, (f, _))| *f == Some(field))
                .flat_map(move |(s, (_, values))| values.iter().enumerate().map(move |(v, value)| ((i, s, v), value))))
            .collect();
        let mut calculated_indexes = std::collections::BTreeSet::new();
        if grouping.is_none() && (!base_items.is_empty() || collapsed.is_some_and(|c| !c.items.is_empty()) || !calculated_items.is_empty() || !scope_items.is_empty() || !calculated_scope.is_empty()) {
            let selected = filter.and_then(|f| f.selected.as_ref());
            let selected = match selected {
                Some(values) => Some(
                    values
                        .iter()
                        .map(|v| super::super::pivot::selected_key(v, work))
                        .collect::<Option<std::collections::BTreeSet<_>>>()?,
                ),
                None => None,
            };
            let mut keys = BTreeMap::new();
            for &row in rows.keys() {
                let v = canonical_value(value(row, left + field), work)?;
                let key = super::super::pivot::selected_key(v, work)?;
                let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                let index = shared.len();
                let index = shared.entry(item_xml(v, work)?).or_insert((index, visible)).0;
                if collapsed_keys.contains(&key) {
                    collapsed_indexes.insert(index);
                }
                keys.entry(key).or_insert(index);
            }
            if let Some(collapsed) = collapsed {
                for value in &collapsed.items {
                    let key = super::super::pivot::selected_key(value, work)?;
                    let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                    let index = shared.len();
                    let index = shared
                        .entry(item(value, work)?)
                        .or_insert((index, visible))
                        .0;
                    keys.entry(key).or_insert(index);
                    collapsed_indexes.insert(index);
                }
            }
            for &(measure, value) in &base_items {
                let key = super::super::pivot::selected_key(value, work)?;
                let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                let index = if let Some(index) = keys.get(&key) {
                    *index
                } else {
                    let index = shared.len();
                    let index = shared
                        .entry(item_xml(value, work)?)
                        .or_insert((index, visible))
                        .0;
                    keys.insert(key, index);
                    index
                };
                base_indexes.insert(measure, index);
            }
            for &(id,value) in scope_items {
                let key=super::super::pivot::selected_key(value,work)?;
                let index=if let Some(index)=keys.get(&key) {*index} else {
                    let visible=selected.as_ref().is_none_or(|s|s.contains(&key));
                    let index=shared.len();
                    let index=shared.entry(item(value,work)?).or_insert((index,visible)).0;
                    keys.insert(key,index);index
                };
                sort_indexes.insert(id,index);
            }
            for &(id, value) in &calculated_scope {
                let key = super::super::pivot::selected_key(value, work)?;
                let index = if let Some(index) = keys.get(&key) { *index } else {
                    let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                    let index = shared.len();
                    let index = shared.entry(item_xml(value, work)?).or_insert((index, visible)).0;
                    keys.insert(key, index);
                    index
                };
                calculated_scope_indexes.insert(id, index);
            }
            for (id, formula) in calculated_items {
                let key = super::super::pivot::selected_key(&formula.item, work)?;
                let visible = selected.as_ref().is_none_or(|s| s.contains(&key));
                let index = if let Some(index) = keys.get(&key) { *index } else {
                    let index = shared.len();
                    let index = shared.entry(item(&formula.item, work)?).or_insert((index, visible)).0;
                    keys.insert(key, index);
                    index
                };
                calculated_indexes.insert(index);
                item_indexes.insert(id, index);
            }
        }
        if let Some(values) = discrete_sources.get(&field) {
            // discretePr entries follow the actual base cache indexes, which
            // may start with manually ordered or dormant items from the file.
            let mut cache_order = BTreeMap::new();
            for value in values {
                let value = canonical_value(value, work)?;
                *work = work.checked_sub(96)?;
                let index = shared.get(&item_xml(value, work)?)?.0;
                cache_order.entry(index).or_insert_with(|| value.clone());
            }
            if cache_order.len() != shared.len() { return None; }
            discrete_sources.insert(field, cache_order.into_values().collect());
        }
        let mut ordered: Vec<_> = shared
            .into_iter()
            .map(|(xml, (index, selected))| (index, xml, selected))
            .collect();
        let mut grouping_xml=String::new();
        let mut item_order = BTreeMap::new();
        if let Some(group)=grouping {
            let mut bounds:Option<(f64,f64,bool)>=None;
            let mut raw=std::collections::BTreeSet::new();
            for &row in rows.keys() {
                *work=work.checked_sub(64)?;
                let v=value(row,left+group.base);
                if let Value::Number(n)=v {if group.eligible(*n,book.date1904) { bounds=Some(bounds.map_or((*n,*n,n.fract()==0.),|(min,max,integer)|(min.min(*n),max.max(*n),integer&&n.fract()==0.))); }}
                if group.name.is_none() {raw.insert(item(v,work)?);}
            }
            let mut resolved=group.resolve(bounds,book.date1904,work)?;
            // Display order is independent of group cache indexes. Preserve explicit
            // ranks, then append new groups in their first source occurrence order.
            let mut ranks = BTreeMap::new();
            for value in &cached_values {
                *work = work.checked_sub(96)?;
                let rank = ranks.len();
                ranks.entry(resolved.selected_key(value, work)?).or_insert(rank);
            }
            for &row in rows.keys() {
                *work = work.checked_sub(96)?;
                let (key, _) = resolved.value(value(row, left + group.base), work)?;
                let rank = ranks.len();
                ranks.entry(key).or_insert(rank);
            }
            let mut group_indexes=BTreeMap::new();
            for (index,value) in resolved.items.iter().enumerate() {
                group_indexes.insert(super::super::pivot::selected_key(value,work)?,index);
            }
            if group.group_by=="discrete" {
                let mut extra=Vec::new();
                for v in discrete_sources.get(&group.base)? {extra.push(resolved.value(v,work)?.1);}
                extra.extend(filter.into_iter().flat_map(|f|f.selected.iter().flatten()).cloned());
                extra.extend(collapsed.into_iter().flat_map(|c|&c.items).cloned());
                extra.extend(base_items.iter().map(|(_,v)|(*v).clone()));
                extra.extend(scope_items.iter().map(|(_,v)|(*v).clone()));
                extra.extend(calculated_scope.iter().map(|(_,v)|(*v).clone()));
                for v in extra {
                    let key=super::super::pivot::selected_key(&v,work)?;
                    if let std::collections::btree_map::Entry::Vacant(entry)=group_indexes.entry(key) {
                        entry.insert(resolved.items.len());resolved.items.push(v);
                    }
                }
            }
            let selected=match filter.and_then(|f|f.selected.as_ref()) {Some(values)=>Some(values.iter().map(|v|super::super::pivot::selected_key(v,work)).collect::<Option<std::collections::BTreeSet<_>>>()?),None=>None};
            ordered.clear();collapsed_indexes.clear();
            for (index,value) in resolved.items.iter().enumerate() {
                let key=super::super::pivot::selected_key(value,work)?;
                if collapsed_keys.contains(&key) {collapsed_indexes.insert(index);}
                for &(measure,base) in &base_items {
                    if super::super::pivot::selected_key(base,work)?==key {base_indexes.insert(measure,index);}
                }
                for &(id,value) in scope_items {
                    if super::super::pivot::selected_key(value,work)?==key {sort_indexes.insert(id,index);}
                }
                for &(id, scope_value) in &calculated_scope {
                    if super::super::pivot::selected_key(scope_value,work)?==key {calculated_scope_indexes.insert(id,index);}
                }
                *work = work.checked_sub(96)?;
                item_order.insert(index, ranks.get(&resolved.selected_key(value, work)?).copied().unwrap_or(usize::MAX));
                ordered.push((index,item(value,work)?,selected.as_ref().is_none_or(|s|s.contains(&key))));
            }
            let group=&resolved.group;
            if group.name.is_none() {
                let raw = match discrete_sources.get(&group.base) {
                    Some(values) => values.iter().map(|v| item_xml(v, work)).collect::<Option<Vec<_>>>()?,
                    None => raw.into_iter().collect(),
                };
                write!(grouping_xml,r#"<sharedItems count="{}" containsMixedTypes="1" containsNonDate="1" containsNumber="1">{}</sharedItems>"#,raw.len(),raw.concat()).ok()?;
            }
            write!(grouping_xml,r#"<fieldGroup base="{}""#,field_indexes.get(&group.base)?).ok()?;
            if let Some(parent)=group.parent {write!(grouping_xml,r#" par="{}""#,field_indexes.get(&parent)?).ok()?;}
            if group.group_by=="discrete" {
                let values=discrete_sources.get(&group.base)?;
                write!(grouping_xml,r#"><discretePr count="{}">"#,values.len()).ok()?;
                for value in values {
                    let value=resolved.value(value,work)?.1;
                    let key=super::super::pivot::selected_key(&value,work)?;
                    write!(grouping_xml,r#"<x v="{}"/>"#,group_indexes.get(&key)?).ok()?;
                }
                grouping_xml.push_str("</discretePr>");
            } else {
            write!(grouping_xml,r#"><rangePr groupBy="{}" autoStart="{}" autoEnd="{}" groupInterval="{}""#,group.group_by,u8::from(group.auto_start),u8::from(group.auto_end),super::attribute_number(group.interval)).ok()?;
            for (name,n) in [("start",group.start),("end",group.end)] {
                if group.group_by=="range" {write!(grouping_xml,r#" {name}Num="{}""#,super::attribute_number(n)).ok()?;}
                else {
                    let date=super::super::pivot_grouping::iso_date(n,book.date1904);
                    write!(grouping_xml,r#" {name}Date="{date}""#).ok()?;
                }
            }
            grouping_xml.push_str("/>");
            }
            write!(grouping_xml,r#"<groupItems count="{}">"#,ordered.len()).ok()?;
            for (_,xml,_) in &ordered {grouping_xml.push_str(xml);}
            grouping_xml.push_str("</groupItems></fieldGroup>");
        }
        ordered.sort_by_key(|(index, _, _)| *index);
        let mut shared_xml = String::new();
        let mut items = String::new();
        for (index, xml, _) in &ordered {
            if calculated_indexes.contains(index) {
                write!(shared_xml, "{} f=\"1\"/>", xml.strip_suffix("/>")?).ok()?;
            } else { shared_xml.push_str(xml); }
        }
        if grouping.is_some() {
            *work = work.checked_sub(ordered.len().checked_mul(ordered.len().max(1).ilog2() as usize + 1)?)?;
            ordered.sort_by_key(|(index, _, _)| (item_order[index], *index));
        }
        for (index, _, selected) in &ordered {
            write!(
                items,
                r#"<item x="{index}"{}{}{} />"#,
                if calculated_indexes.contains(index) { r#" f="1""# } else { "" },
                if *selected { "" } else { r#" h="1""# },
                if collapsed_indexes.contains(index) {
                    r#" sd="0""#
                } else {
                    ""
                }
            )
            .ok()?;
        }
        if let Some(calculated)=calculated {
            let formula=calculated.exported_formula(&formula_names,work)?;
            write!(cache_fields,r#"<cacheField name="{}" formula="{}" databaseField="0" numFmtId="0"><sharedItems count="0"/></cacheField>"#,escaped(name),escaped(&formula)).ok()?;
        } else if grouping.is_some() {
            write!(cache_fields,r#"<cacheField name="{}" numFmtId="0" databaseField="{}">{grouping_xml}</cacheField>"#,escaped(name),u8::from(grouping.is_none_or(|g|g.name.is_none()))).ok()?;
        } else {
        write!(cache_fields, r#"<cacheField name="{}" numFmtId="0"><sharedItems count="{}" containsMixedTypes="1" containsNonDate="1" containsString="1" containsBlank="1" containsNumber="1">{shared_xml}</sharedItems>"#, escaped(name), ordered.len()).ok()?;
        if let Some(child)=pivot.groupings.iter().find(|g| g.base==field && g.group_by=="discrete" && !pivot.groupings.iter().any(|other|other.parent==Some(g.field))) {
            write!(cache_fields,r#"<fieldGroup par="{}"/>"#,field_indexes.get(&child.field)?).ok()?;
        }
        cache_fields.push_str("</cacheField>");
        }
        let axis = if pivot.rows.contains(&field) {
            "axisRow"
        } else if pivot.columns.contains(&field) {
            "axisCol"
        } else if filter.is_some() {
            "axisPage"
        } else {
            ""
        };
        let data = pivot.values.iter().any(|v| v.field == field);
        let subtotal = pivot.subtotals.iter().find(|s| s.field == field);
        let layout = pivot.layout.as_ref().map(|l| l.field(field));
        let mut attributes = format!(
            r#" compact="{}" outline="{}" insertBlankRow="{}" defaultSubtotal="{}" showAll="{}" dataField="{}""#,
            u8::from(layout.as_ref().is_some_and(|l| l.compact)),
            u8::from(
                layout
                    .as_ref()
                    .map_or(subtotal.is_some_and(|s| s.at_top), |l| l.outline)
            ),
            u8::from(layout.as_ref().is_some_and(|l| l.blank_row)),
            u8::from(subtotal.is_some_and(|s| s.aggregates.iter().any(|a| a == "automatic"))),
            u8::from(layout.as_ref().is_some_and(|l| l.show_all)),
            u8::from(data)
        );
        let value_sort = layout.as_ref().and_then(|l| l.value_sort.as_ref());
        if let Some(sort) = value_sort {
            write!(attributes, r#" sortType="{}""#, if sort.descending { "descending" } else { "ascending" }).ok()?;
        } else {
            write!(attributes, r#" sortType="{}""#, field_layout.map_or("ascending", |l| l.sort.as_str())).ok()?;
        }
        for (attribute, captions) in [("name", &pivot.captions.fields), ("subtotalCaption", &pivot.captions.subtotals)] {
            if let Some((_, name)) = captions.iter().find(|(index, _)| *index == field) {
                *work = work.checked_sub(name.len().checked_mul(8)?)?;
                write!(attributes, r#" {attribute}="{}""#, escaped(name).replace('\n', "&#10;").replace('\t', "&#9;")).ok()?;
            }
        }
        let mut subtotal_count = 0;
        if let Some(subtotal) = subtotal {
            write!(
                attributes,
                r#" subtotalTop="{}""#,
                u8::from(subtotal.at_top)
            )
            .ok()?;
            for aggregate in &subtotal.aggregates {
                let (_, attribute, item, _) = super::super::pivot::SUBTOTALS
                    .iter()
                    .find(|s| s.0 == aggregate)?;
                if aggregate != "automatic" {
                    write!(attributes, r#" {attribute}="1""#).ok()?;
                }
                write!(items, r#"<item t="{item}"/>"#).ok()?;
                subtotal_count += 1;
            }
        }
        if !axis.is_empty() {
            write!(attributes, r#" axis="{axis}""#).ok()?;
        }
        if filter.is_some() {
            attributes.push_str(r#" multipleItemSelectionAllowed="1""#);
        }
        let extension = if layout.as_ref().is_none_or(|l| l.repeat_labels) {
            r#"<extLst><ext uri="{2946ED86-A175-432a-8AC1-64E0C546D7DE}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:pivotField fillDownLabels="1"/></ext></extLst>"#
        } else {
            ""
        };
        let mut pivot_fields=String::new();
        write!(pivot_fields, "<pivotField{attributes}>").ok()?;
        if !axis.is_empty() || !collapsed_indexes.is_empty() {
            if ordered.is_empty() && subtotal_count == 0 {
                pivot_fields.push_str("<items count=\"1\"><item t=\"default\"/></items>");
            } else {
                write!(
                    pivot_fields,
                    "<items count=\"{}\">{items}</items>",
                    ordered.len() + subtotal_count
                )
                .ok()?;
            }
        }
        field_xml.push((field,pivot_fields,extension));
    }
    // Scope references may name fields serialized later in the cache.
    let mut pivot_fields=String::new();
    for (field,xml,extension) in field_xml {
        pivot_fields.push_str(&xml);
        if let Some(sort)=pivot.layout.as_ref().and_then(|layout|layout.fields.iter().find(|f|f.field==field)).and_then(|f|f.value_sort.as_ref()) {
            let measure=sort.measure?;
            if measure>=pivot.values.len() {return None;}
            let opposite=if pivot.rows.contains(&field) {&pivot.columns} else {&pivot.rows};
            if sort.scope.iter().enumerate().any(|(i,(f,_))|*f!=opposite.get(i).copied()) {return None;}
            write!(pivot_fields,r#"<autoSortScope><pivotArea dataOnly="0" outline="0" cacheIndex="1"><references count="{}"><reference field="4294967294" count="1" selected="0"><x v="{measure}"/></reference>"#,sort.scope.len()+1).ok()?;
            for (i,(scope_field,_)) in sort.scope.iter().enumerate() {
                let index=sort_indexes.get(&(field,i))?;
                write!(pivot_fields,r#"<reference field="{}" count="1" selected="0"><x v="{index}"/></reference>"#,field_indexes.get(&(*scope_field)?)?).ok()?;
            }
            pivot_fields.push_str("</references></pivotArea></autoSortScope>");
        }
        write!(pivot_fields,"{extension}</pivotField>").ok()?;
    }
    for filter in &pivot.filters {
        if !pivot.rows.contains(&filter.field) && !pivot.columns.contains(&filter.field) {
            write!(pages, r#"<pageField fld="{}" hier="-1"/>"#, field_indexes.get(&filter.field)?).ok()?;
            page_count += 1;
        }
    }
    let worksheet_source = match pivot.source_binding {
        None => format!(
            r#"ref="{}{}:{}{}" sheet="{}""#,
            super::xlsx_idx_to_col_ref(left), top + 1,
            super::xlsx_idx_to_col_ref(right), bottom + 1,
            escaped(&source.name)
        ),
        Some(PivotSource::Table(index)) => {
            format!(r#"name="{}""#, escaped(&book.tables.get(index)?.name))
        }
        Some(PivotSource::Name(index)) => {
            let name = book.names.get(index)?;
            let scope = match name.sheet {
                Some(s) => Some(format!(r#" sheet="{}""#, escaped(&sheets.get(s)?.name))),
                None => None,
            };
            format!(
                r#"name="{}"{}"#,
                escaped(&name.name),
                scope.unwrap_or_default()
            )
        }
        Some(PivotSource::Missing) => return None,
    };
    *work = work.checked_sub(worksheet_source.len())?;
    let mut calculated_items = String::new();
    if !pivot.calculated_items.is_empty() {
        write!(calculated_items, r#"<calculatedItems count="{}">"#, pivot.calculated_items.len()).ok()?;
        for (index, item) in pivot.calculated_items.iter().enumerate() {
            *work = work.checked_sub(item.formula.len().checked_mul(8)?.checked_add(512)?)?;
            let field = field_indexes.get(&item.field)?;
            let target = item_indexes.get(&index)?;
            let formula = item.exported_formula(formula_names.get(&item.field)?, work)?;
            write!(calculated_items, r#"<calculatedItem field="{field}" formula="{}"><pivotArea cacheIndex="1" dataOnly="0" outline="0"><references count="{}"><reference field="{field}" count="1"><x v="{target}"/></reference>"#, escaped(&formula), item.scope.len() + 1).ok()?;
            for (scope, (field, values)) in item.scope.iter().enumerate() {
                let field = (*field)?;
                if !pivot.rows.contains(&field) && !pivot.columns.contains(&field) { return None; }
                let field = *field_indexes.get(&field)?;
                *work = work.checked_sub(values.len().checked_mul(128)?.checked_add(128)?)?;
                write!(calculated_items, r#"<reference field="{field}" count="{}">"#, values.len()).ok()?;
                for value in 0..values.len() {
                    write!(calculated_items, r#"<x v="{}"/>"#, calculated_scope_indexes.get(&(index, scope, value))?).ok()?;
                }
                calculated_items.push_str("</reference>");
            }
            calculated_items.push_str("</references></pivotArea></calculatedItem>");
        }
        calculated_items.push_str("</calculatedItems>");
    }
    let cache = format!(
        r#"{XML}<pivotCacheDefinition xmlns="{SS}" xmlns:r="{REL}" saveData="0" refreshOnLoad="1" createdVersion="3" refreshedVersion="3" minRefreshableVersion="3" recordCount="{}"><cacheSource type="worksheet"><worksheetSource {worksheet_source}/></cacheSource><cacheFields count="{field_count}">{cache_fields}</cacheFields>{calculated_items}</pivotCacheDefinition>"#,
        bottom - top
    );
    let mut axes = String::new();
    let data_axis = pivot.data_axis();
    for (fields, tag, items_tag, rows) in [
        (&pivot.rows, "rowFields", "rowItems", true),
        (&pivot.columns, "colFields", "colItems", false),
    ] {
        let position = data_axis.filter(|a| a.rows == rows).map(|a| a.position);
        let measures = position.is_some();
        if !fields.is_empty() || measures {
            write!(
                axes,
                "<{tag} count=\"{}\">",
                fields.len() + usize::from(measures)
            )
            .ok()?;
            for i in 0..=fields.len() {
                if position == Some(i) {
                    axes.push_str(r#"<field x="-2"/>"#);
                }
                if let Some(field) = fields.get(i) {
                    write!(axes, r#"<field x="{}"/>"#,field_indexes.get(field)?).ok()?;
                }
            }
            write!(axes, "</{tag}>").ok()?;
            let count = if measures { pivot.values.len() } else { 1 };
            write!(axes, "<{items_tag} count=\"{count}\">").ok()?;
            for i in 0..count {
                write!(
                    axes,
                    r#"<i i="{i}"{}><x v="0"/></i>"#,
                    if fields.is_empty() {
                        ""
                    } else {
                        r#" t="grand""#
                    }
                )
                .ok()?;
            }
            write!(axes, "</{items_tag}>").ok()?;
        }
    }
    if page_count > 0 {
        write!(
            axes,
            "<pageFields count=\"{page_count}\">{pages}</pageFields>"
        )
        .ok()?;
    }
    let mut values = String::new();
    for (measure, value) in pivot.values.iter().enumerate() {
        *work = work.checked_sub(value.name.len().checked_mul(8)?.checked_add(512)?)?;
        write!(
            values,
            r#"<dataField name="{}" fld="{}" subtotal="{}""#,
            escaped(&value.name),
            field_indexes.get(&value.field)?,
            escaped(&value.aggregate)
        )
        .ok()?;
        if let Some(show) = &value.calculation {
            if show.extended() && show.needs_field() && show.base_field.is_none() {
                return None;
            }
            if !show.extended() {
                let kind = match show.kind.as_str() {
                    "totalPercent" => "percentOfTotal",
                    "rowPercent" => "percentOfRow",
                    "colPercent" => "percentOfCol",
                    kind => kind,
                };
                write!(values, r#" showDataAs="{}""#, escaped(kind)).ok()?;
                if matches!(kind, "percentOfTotal" | "percentOfRow" | "percentOfCol") {
                    // Calc drops the calculation without a valid base field,
                    // even though these percentages do not use one.
                    values.push_str(r#" baseField="0""#);
                }
            }
            if show.needs_field() {
                match show.base_field {
                    Some(field) => write!(values, r#" baseField="{}""#,field_indexes.get(&field)?).ok()?,
                    None => write!(values, r#" baseField="-1""#).ok()?,
                }
            }
            if show.needs_item() && show.base_field.is_some() {
                let index = match show.base_item.as_ref()? {
                    PivotItem::Previous => 1048828,
                    PivotItem::Next => 1048829,
                    PivotItem::Value(_) => *base_indexes.get(&measure)?,
                };
                write!(values, r#" baseItem="{index}""#).ok()?;
            }
            if show.extended() {
                write!(values, r#"><extLst><ext uri="{{E15A36E0-9728-4e99-A89B-3F7291B0FE68}}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataField pivotShowAs="{}"/></ext></extLst></dataField>"#, escaped(&show.kind)).ok()?;
                continue;
            }
        }
        values.push_str("/>");
    }
    if !values.is_empty() {
        write!(
            axes,
            "<dataFields count=\"{}\">{values}</dataFields>",
            pivot.values.len()
        )
        .ok()?;
    }
    let [width, height] = spills
        .and_then(|s| s.pivot_ranges.get(&(pivot.sheet, pivot.row, pivot.column)))
        .copied()
        .unwrap_or([1, 1]);
    let location = tables::area(
        [
            pivot.row,
            pivot.column,
            pivot.row + height - 1,
            pivot.column + width - 1,
        ],
        false,
    );
    let (header_rows, label_columns) = pivot.header_size();
    let first_header_row = usize::from(pivot.layout.is_some() && header_rows > 1);
    let data_attributes = pivot
        .data_axis
        .or(data_axis)
        .map(|axis| {
            format!(
                r#" dataOnRows="{}" dataPosition="{}""#,
                u8::from(axis.rows),
                axis.position
            )
        })
        .unwrap_or_default();
    let layout_attributes = if let Some(layout) = &pivot.layout {
        format!(
            r#"compact="{}" outline="{}" compactData="{}" outlineData="{}" indent="{}""#,
            u8::from(layout.compact),
            u8::from(layout.outline),
            u8::from(layout.compact_data),
            u8::from(layout.outline_data),
            layout.indent
        )
    } else {
        // Keep the old JSON grid stable across our own round trips. Excel can
        // ignore this attribute and use the explicit per-field flags above.
        r#"compact="0" compactData="0" outline="0" outlineData="0" xmlns:ssc="urn:poe-code:spreadsheet:pivots:1" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="ssc" ssc:legacyLayout="1""#.into()
    };
    let mut caption_attributes = format!(r#" showError="{}""#, u8::from(pivot.captions.error.is_some()));
    for (attribute, caption) in [
        ("rowHeaderCaption", &pivot.captions.row_header),
        ("colHeaderCaption", &pivot.captions.column_header),
        ("grandTotalCaption", &pivot.captions.grand_total),
        ("errorCaption", &pivot.captions.error),
    ] {
        if let Some(caption) = caption {
            *work = work.checked_sub(caption.len().checked_mul(8)?)?;
            write!(
                caption_attributes,
                r#" {attribute}="{}""#,
                escaped(caption)
                    .replace('\n', "&#10;")
                    .replace('\t', "&#9;")
            )
            .ok()?;
        }
    }
    *work = work.checked_sub(
        pivot
            .captions
            .data
            .as_deref()
            .unwrap_or("Values")
            .len()
            .checked_mul(8)?,
    )?;
    let mut conditions = String::new();
    *work = work.checked_sub(pivot.filters.len().checked_mul(128)?)?;
    let label_count = pivot.filters.iter().filter(|f| f.label.is_some()).count();
    let date_count = pivot.filters.iter().filter(|f| f.date.is_some()).count();
    let condition_count =
        label_count + date_count + pivot.filters.iter().filter(|f| f.value.is_some()).count();
    if condition_count > 0 {
        write!(conditions, r#"<filters count="{condition_count}">"#).ok()?;
        for (id, (field, label)) in pivot
            .filters
            .iter()
            .filter_map(|f| f.label.as_ref().map(|label| (f.field, label)))
            .enumerate()
        {
            let field=field_indexes.get(&field)?;
            label.validate(work).ok()?;
            *work = work.checked_sub(
                label
                    .value
                    .len()
                    .checked_add(label.second.as_ref().map_or(0, String::len))?
                    .checked_mul(24)?
                    .checked_add(1024)?,
            )?;
            let escape = |s: &str| escaped(s).replace('\n', "&#10;").replace('\t', "&#9;");
            let mut kind = label.operator.clone();
            kind[..1].make_ascii_uppercase();
            let second = label.second.as_ref().map_or(String::new(), |value| {
                format!(r#" stringValue2="{}""#, escape(value))
            });
            write!(conditions,r#"<filter fld="{field}" type="caption{kind}" id="{id}" stringValue1="{}"{second}><autoFilter ref="A1"><filterColumn colId="0"><customFilters{}>"#,
                escape(&label.value),if label.operator=="between" {r#" and="1""#} else {""}).ok()?;
            let operator = match label.operator.as_str() {
                "beginsWith" | "endsWith" | "contains" => "equal",
                "notBeginsWith" | "notEndsWith" | "notContains" => "notEqual",
                "between" => "greaterThanOrEqual",
                "notBetween" => "lessThan",
                op => op,
            };
            let value = label.pattern();
            write!(
                conditions,
                r#"<customFilter operator="{operator}" val="{}"/>"#,
                escape(&value)
            )
            .ok()?;
            if let Some(second) = &label.second {
                write!(
                    conditions,
                    r#"<customFilter operator="{}" val="{}"/>"#,
                    if label.operator == "between" {
                        "lessThanOrEqual"
                    } else {
                        "greaterThan"
                    },
                    escape(second)
                )
                .ok()?;
            }
            conditions.push_str("</customFilters></filterColumn></autoFilter></filter>");
        }
        for (index, (field, date)) in pivot
            .filters
            .iter()
            .filter_map(|f| f.date.as_ref().map(|date| (f.field, date)))
            .enumerate()
        {
            let field=field_indexes.get(&field)?;
            date.validate(work).ok()?;
            *work = work.checked_sub(2048)?;
            let id = label_count + index;
            let mut kind = date.operator.clone();
            if date.fixed() {
                kind[..1].make_ascii_uppercase();
                kind.insert_str(0, "date");
            }
            write!(conditions, r#"<filter fld="{field}" type="{kind}" id="{id}"><autoFilter ref="A1"><filterColumn colId="0">"#).ok()?;
            if let Some(value) = date.value {
                let first = match date.comparison() {
                    "between" => "greaterThanOrEqual",
                    "notBetween" => "lessThan",
                    op => op,
                };
                write!(
                    conditions,
                    r#"<customFilters{}><customFilter operator="{first}" val="{value}"/>"#,
                    if date.operator == "between" {
                        r#" and="1""#
                    } else {
                        ""
                    }
                )
                .ok()?;
                if let Some(second) = date.second {
                    write!(
                        conditions,
                        r#"<customFilter operator="{}" val="{second}"/>"#,
                        if date.operator == "between" {
                            "lessThanOrEqual"
                        } else {
                            "greaterThan"
                        }
                    )
                    .ok()?;
                }
                conditions.push_str("</customFilters>");
            } else {
                write!(conditions, r#"<dynamicFilter type="{kind}"/>"#).ok()?;
            }
            conditions.push_str("</filterColumn></autoFilter></filter>");
        }
        for (index, filter) in pivot
            .filters
            .iter()
            .filter(|f| f.value.is_some())
            .enumerate()
        {
            let value = filter.value.as_ref()?;
            value.validate(work).ok()?;
            *work = work.checked_sub(2048)?;
            let measure = value.measure?;
            let field = field_indexes.get(&filter.field)?;
            let id = label_count + date_count + index;
            if let Some((kind, top)) = value.top() {
                write!(conditions,r#"<filter fld="{field}" type="{kind}" id="{id}" evalOrder="{id}" iMeasureFld="{measure}"><autoFilter ref="A1"><filterColumn colId="0"><top10 top="{}" percent="{}" val="{}"/></filterColumn></autoFilter></filter>"#,
                    u8::from(top),u8::from(kind=="percent"),value.value).ok()?;
                continue;
            }
            let mut kind = value.operator.clone();
            kind[..1].make_ascii_uppercase();
            let first = match value.operator.as_str() {
                "between" => "greaterThanOrEqual",
                "notBetween" => "lessThan",
                op => op,
            };
            write!(conditions,r#"<filter fld="{field}" type="value{kind}" id="{id}" evalOrder="{id}" iMeasureFld="{measure}"><autoFilter ref="A1"><filterColumn colId="0"><customFilters{}><customFilter operator="{first}" val="{}"/>"#,
                if value.operator=="between" {r#" and="1""#}else{""},value.value).ok()?;
            if let Some(second) = value.second {
                write!(
                    conditions,
                    r#"<customFilter operator="{}" val="{second}"/>"#,
                    if value.operator == "between" {
                        "lessThanOrEqual"
                    } else {
                        "greaterThan"
                    }
                )
                .ok()?;
            }
            conditions.push_str("</customFilters></filterColumn></autoFilter></filter>");
        }
        conditions.push_str("</filters>");
    }
    let filter_attributes = if condition_count > 0 {
        r#" multipleFieldFilters="1""#
    } else {
        ""
    };
    let extensions = if pivot.layout.as_ref().is_some_and(|l| l.hide_values_row) {
        r#"<extLst><ext uri="{962EF5D1-5CA2-4c93-8EF4-DBF5C05439D2}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:pivotTableDefinition hideValuesRow="1"/></ext></extLst>"#
    } else { "" };
    let definition = format!(
        r#"{XML}<pivotTableDefinition xmlns="{SS}" name="{}" cacheId="{id}" dataCaption="{}"{caption_attributes}{data_attributes} {layout_attributes}{filter_attributes} rowGrandTotals="{}" colGrandTotals="{}" updatedVersion="3" minRefreshableVersion="3" createdVersion="3"><location ref="{location}" firstHeaderRow="{first_header_row}" firstDataRow="{header_rows}" firstDataCol="{}"/><pivotFields count="{field_count}">{pivot_fields}</pivotFields>{axes}<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>{conditions}{extensions}</pivotTableDefinition>"#,
        escaped(&pivot.name),
        escaped(pivot.captions.data.as_deref().unwrap_or("Values"))
            .replace('\n', "&#10;")
            .replace('\t', "&#9;"),
        u8::from(pivot.column_totals),
        u8::from(pivot.row_totals),
        label_columns
    );
    *work = work.checked_sub(cache.len().checked_add(definition.len())?)?;
    Some((definition, cache))
}
