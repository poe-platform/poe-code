//! Grouping uses typed, case-insensitive keys, then the existing Rust aggregates.
//! Layout contracts: ClosedXML 057f5976 (MIT) and LibreOffice abf91474804c
//! dpoutput.cxx / dptabres.cxx (MPL-2.0, LICENSE.LibreOffice, NOTICE.OpenOffice).
//! Output shares dynamic-array dependency scheduling without becoming a formula
//! or authored cells in the workbook document.
use super::{Calculation, Coord, Expr, Value};
use crate::commands::spreadsheet::pivot::{
    Key, PivotSource, PivotSubtotal, PivotTable, SUBTOTALS, aggregate, number_key, selected_key,
};
use std::collections::{BTreeMap, BTreeSet};
use crate::commands::spreadsheet::pivot_grouping::ResolvedGroup;

pub(super) fn key(value: &Value, work: &mut usize) -> Option<Key> {
    *work = work.checked_sub(64)?;
    Some(match value {
        Value::Number(n) => Key::Number(number_key(*n)),
        Value::Bool(b) => Key::Bool(*b),
        Value::Text(s) | Value::UninternedText(s) => {
            Key::Text(super::super::collation::key(s, false, work)?)
        }
        Value::Error(e) | Value::LiteralError(e) => Key::Error((*e).into()),
        Value::Blank | Value::Empty => Key::Blank,
        _ => return None,
    })
}

#[path = "office_formula_pivot_calculation.rs"]
mod calculation;
#[path = "office_formula_pivot_item_values.rs"]
mod item_values;
#[path = "office_formula_pivot_empty.rs"]
mod empty_items;

type Groups = BTreeMap<Vec<Key>, (Vec<Value>, usize)>;
#[derive(Default)]
struct Items {
    fields: BTreeMap<usize, BTreeMap<Key, (usize, Value)>>,
    // Group IDs remain stable identities; discrete labels have ordinary typed
    // sort keys. Calendar and interval groups retain their ordinal order.
    labels: BTreeMap<usize, Vec<Key>>,
}

fn compare_items(a: &Key, b: &Key, field: usize, pivot: &PivotTable, items: &Items) -> std::cmp::Ordering {
    let sort = pivot.layout.as_ref().and_then(|l| l.fields.iter().find(|f| f.field == field))
        .map_or("ascending", |f| f.sort.as_str());
    let labels = items.labels.get(&field);
    let first = match a { Key::Group(i) => labels.and_then(|keys| keys.get(*i)).unwrap_or(a), _ => a };
    let second = match b { Key::Group(i) => labels.and_then(|keys| keys.get(*i)).unwrap_or(b), _ => b };
    match sort {
        "descending" => second.cmp(first),
        "manual" => {
            let ranks = items.fields.get(&field);
            let rank = |key| ranks.and_then(|r| r.get(key)).map_or(usize::MAX, |(i, _)| *i);
            rank(a).cmp(&rank(b)).then_with(|| first.cmp(second))
        }
        _ => first.cmp(second),
    }
}

type Order = [BTreeMap<Vec<Key>, usize>; 2];

fn value_order(a: &[Key], b: &[Key], axis: usize, order: &Order) -> Option<std::cmp::Ordering> {
    for index in 0..a.len().min(b.len()) {
        if a[index] != b[index] {
            return Some(order[axis].get(&a[..=index])?.cmp(order[axis].get(&b[..=index])?));
        }
    }
    None
}

struct AxisGroup<'a> {
    id: Option<usize>,
    labels: &'a [Value],
    measure: usize,
    subtotal: Option<&'a str>,
    header: bool,
    data_header: bool,
    top: bool,
    blank: bool,
}

// Walk grouping fields and the values pseudo-field. The explicit stack avoids
// recursion on the native/WASM stack for deeply nested imported pivots.
fn axis_groups<'a>(
    groups: &'a Groups,
    pivot: &'a PivotTable,
    rows: bool,
    subtotals: &BTreeMap<usize, &'a PivotSubtotal>,
    items: &Items,
    order: &Order,
    collapsed: &BTreeMap<usize, BTreeSet<Key>>,
    work: &mut usize,
) -> Option<Vec<AxisGroup<'a>>> {
    let fields = if rows { &pivot.rows } else { &pivot.columns };
    let axis = pivot.data_axis();
    let position = axis.filter(|a| a.rows == rows).map(|a| a.position);
    let count = if axis.is_some_and(|a| a.rows) == rows {
        pivot.values.len()
    } else {
        1
    };
    let total = !fields.is_empty()
        && if rows {
            pivot.column_totals
        } else {
            pivot.row_totals
        };
    if count == 0 {
        return Some(Vec::new());
    }
    *work = work.checked_sub(groups.len().checked_mul(32)?)?;
    let mut entries: Vec<_> = groups
        .iter()
        .filter(|(key, _)| {
            use std::ops::Bound::{Excluded, Unbounded};
            !groups.range::<Vec<Key>, _>((Excluded(*key), Unbounded)).next()
                .is_some_and(|(next, _)| next.starts_with(key))
        })
        .collect();
    *work = work.checked_sub(entries.len().checked_mul(1 + entries.len().max(1).ilog2() as usize)?
        .checked_mul(fields.len().saturating_mul(64) + 32)?)?;
    entries.sort_by(|(a, _), (b, _)| value_order(a, b, usize::from(!rows), order).unwrap_or_else(|| {
        fields.iter().zip(a.iter().zip(b.iter())).map(|(&field, (a, b))| compare_items(a, b, field, pivot, items))
            .find(|o| !o.is_eq()).unwrap_or_else(|| a.len().cmp(&b.len()))
    }));
    let mut result: Vec<AxisGroup<'a>> = Vec::new();
    enum Frame {
        Walk(usize, usize, usize, Option<usize>),
        Subtotal(usize, usize, Option<usize>, bool),
        Header(usize, usize, Option<usize>, bool),
        Collapsed(usize, usize, Option<usize>),
        Blank,
    }
    let mut stack = vec![Frame::Walk(0, entries.len(), 0, None)];
    while let Some(frame) = stack.pop() {
        *work = work.checked_sub(96)?;
        match frame {
            Frame::Blank => {
                if result.last().is_some_and(|g| g.blank) {
                    continue;
                }
                result.push(AxisGroup {
                    id: None,
                    labels: &[],
                    measure: 0,
                    subtotal: None,
                    header: false,
                    data_header: false,
                    top: false,
                    blank: true,
                });
            }
            Frame::Header(first, depth, measure, data_header) => {
                let (_, (labels, id)) = entries[first];
                result.push(AxisGroup {
                    id: Some(*id),
                    labels: &labels[..depth],
                    measure: measure.unwrap_or(0),
                    subtotal: None,
                    header: true,
                    data_header,
                    top: false,
                    blank: false,
                });
            }
            Frame::Collapsed(first, depth, measure) => {
                let (labels, id) = groups.get(&entries[first].0[..depth])?;
                for measure in measure.map_or(0..count, |m| m..m + 1) {
                    *work = work.checked_sub(96)?;
                    result.push(AxisGroup {
                        id: Some(*id),
                        labels,
                        measure,
                        subtotal: None,
                        header: false,
                        data_header: false,
                        top: false,
                        blank: false,
                    });
                }
            }
            Frame::Subtotal(first, depth, measure, top) => {
                let (labels, id) = groups.get(&entries[first].0[..depth])?;
                let subtotal = subtotals.get(&fields[depth - 1])?;
                // Excel stores these as flags, so its fixed function order is
                // also used before export, independent of JSON array order.
                for (aggregate, _, _, _) in SUBTOTALS {
                    if !subtotal.aggregates.iter().any(|a| a == aggregate) {
                        continue;
                    }
                    for measure in measure.map_or(0..count, |m| m..m + 1) {
                        *work = work.checked_sub(96)?;
                        result.push(AxisGroup {
                            id: Some(*id),
                            labels,
                            measure,
                            subtotal: Some(aggregate),
                            header: false,
                            data_header: false,
                            top,
                            blank: false,
                        });
                    }
                }
            }
            Frame::Walk(first, end, depth, measure) => {
                if first == end {
                    continue;
                }
                if position == Some(depth) && measure.is_none() {
                    *work = work.checked_sub(count.checked_mul(128)?)?;
                    for measure in (0..count).rev() {
                        stack.push(Frame::Walk(first, end, depth, Some(measure)));
                        if rows
                            && depth < fields.len()
                            && pivot.layout.as_ref().is_some_and(|l| l.outline_data)
                        {
                            stack.push(Frame::Header(first, depth, Some(measure), true));
                        }
                    }
                } else if depth == entries[first].0.len() {
                    let (_, (labels, id)) = entries[first];
                    for measure in measure.map_or(0..count, |m| m..m + 1) {
                    *work = work.checked_sub(96)?;
                    result.push(AxisGroup {
                        id: Some(*id),
                        labels,
                        measure,
                        subtotal: None,
                        header: false,
                        data_header: false,
                        top: false,
                        blank: false,
                    });
                    }
                } else {
                    let mut last = end;
                    while last > first {
                        let mut start = last - 1;
                        while start > first
                            && entries[start - 1].0[depth] == entries[last - 1].0[depth]
                        {
                            *work = work.checked_sub(1)?;
                            start -= 1;
                        }
                        *work = work.checked_sub(320)?;
                        // A showAll member may end before the last grouping field.
                        // Like Formulon's AxisWalk::node, only actual parents
                        // receive group headings, subtotals and separating rows.
                        let has_children = entries[start].0.len() > depth + 1;
                        let layout = pivot.layout.as_ref().map(|l| l.field(fields[depth]));
                        let subtotal = subtotals
                            .get(&fields[depth])
                            .filter(|_| has_children);
                        let top = subtotal.is_some_and(|s| {
                            s.at_top
                                && layout.as_ref().is_none_or(|l| {
                                    rows && l.outline
                                        && s.aggregates.len() == 1
                                        && (measure.is_some() || count == 1)
                                })
                        });
                        if has_children && layout.as_ref().is_some_and(|l| l.blank_row)
                        {
                            stack.push(Frame::Blank);
                        }
                        if has_children
                            && collapsed
                                .get(&fields[depth])
                                .is_some_and(|items| items.contains(&entries[start].0[depth]))
                        {
                            stack.push(Frame::Collapsed(start, depth + 1, measure));
                            // Keep Values after hidden grouping fields. Compact rows
                            // need a separate group heading before their measure labels.
                            if rows
                                && measure.is_none()
                                && position.is_some_and(|p| p > depth)
                                && layout.as_ref().is_some_and(|l| l.outline)
                            {
                                stack.push(Frame::Header(start, depth + 1, measure, false));
                            }
                            last = start;
                            continue;
                        }
                        if subtotal.is_some() && !top {
                            stack.push(Frame::Subtotal(start, depth + 1, measure, false));
                        }
                        stack.push(Frame::Walk(start, last, depth + 1, measure));
                        if top {
                            stack.push(Frame::Subtotal(start, depth + 1, measure, true));
                        } else if rows
                            && layout.as_ref().is_some_and(|l| l.outline)
                            && (has_children || position == Some(depth + 1))
                        {
                            stack.push(Frame::Header(start, depth + 1, measure, false));
                        }
                        last = start;
                    }
                }
            }
        }
    }
    if total {
        for measure in 0..count {
            *work = work.checked_sub(96)?;
            result.push(AxisGroup {
                id: None,
                labels: &[],
                measure,
                subtotal: None,
                header: false,
                data_header: false,
                top: false,
                blank: false,
            });
        }
    }
    Some(result)
}

fn subtotal_label(group: &AxisGroup<'_>, measure: Option<&str>, caption: Option<&str>, work: &mut usize) -> Option<Value> {
    if let Some(caption) = caption {
        let label = super::strings::string(group.labels.last()?);
        // Excel uses '?' for the current item and treats backslashes literally.
        // LibreOffice abf91474804c xipivot.cxx / dptabres.cxx.
        *work = work.checked_sub(caption.len())?;
        let count = caption.bytes().filter(|&c| c == b'?').count();
        let size = caption.len().checked_sub(count)?.checked_add(label.len().checked_mul(count)?)?;
        *work = work.checked_sub(size)?;
        return Some(Value::Text(caption.replace('?', &label)));
    }
    let suffix = SUBTOTALS.iter().find(|s| Some(s.0) == group.subtotal)?.3;
    let suffix = measure.unwrap_or(suffix);
    let label = super::strings::string(group.labels.last()?);
    *work = work.checked_sub(label.len().checked_add(suffix.len() + 1)?)?;
    Some(Value::Text(format!("{label} {suffix}")))
}

// A label belongs to the whole prefix (including Values when it precedes it),
// so identical child captions under different parents are never suppressed.
fn repeated_label(
    group: &AxisGroup<'_>,
    previous: Option<&AxisGroup<'_>>,
    depth: usize,
    position: Option<usize>,
) -> bool {
    previous.is_some_and(|previous| {
        !previous.blank
            && group.labels.get(..=depth) == previous.labels.get(..=depth)
            && (position.is_none_or(|p| p > depth) || group.measure == previous.measure)
    })
}

impl Calculation<'_> {
    pub(super) fn pivot_source(
        &mut self,
        binding: Option<PivotSource>,
        fallback: (usize, [usize; 4]),
        depth: usize,
    ) -> Option<Value> {
        let (sheet, area) = match binding {
            None => fallback,
            Some(PivotSource::Table(index)) => {
                let Some(table) = self.book.tables.get(index) else {
                    return Some(Value::Error("#REF!"));
                };
                if !table.header || table.area[2] < table.area[0] + usize::from(table.totals) {
                    return Some(Value::Error("#REF!"));
                }
                let mut area = table.area;
                area[2] -= usize::from(table.totals);
                (table.sheet, area)
            }
            Some(PivotSource::Name(index)) => {
                let Some(name) = self.book.names.get(index) else {
                    return Some(Value::Error("#REF!"));
                };
                let (sheet, row, column) = name.position;
                if !(0..1_048_576).contains(&row) || !(0..16_384).contains(&column) {
                    return Some(Value::Error("#REF!"));
                }
                return self.eval(
                    &Expr::Name(index),
                    (sheet, row as usize, column as usize),
                    depth,
                    true,
                );
            }
            Some(PivotSource::Missing) => return Some(Value::Error("#REF!")),
        };
        Some(Value::Range(
            (sheet, area[0], area[1]),
            (sheet, area[2], area[3]),
        ))
    }

    pub(super) fn pivot_aggregate(
        &mut self,
        rows: &[usize],
        source: (usize, usize),
        name: &str,
        pos: Coord,
        depth: usize,
        empty: Option<&Value>,
    ) -> Option<Value> {
        self.work = self.work.checked_sub(rows.len().checked_mul(64)?)?;
        let mut values = Vec::with_capacity(rows.len());
        for &row in rows {
            values.push(self.cell((source.0, row, source.1), depth + 1)?);
        }
        // Excel leaves a report cell blank when every source value is blank,
        // including counts and totals. Text, booleans and explicit zero remain
        // inputs and retain each aggregate's ordinary coercion and error rules.
        if let Some(empty) = empty
            && values.iter().all(|v| matches!(v, Value::Blank | Value::Empty))
        {
            return Some(empty.clone());
        }
        Some(match name {
            "COUNT" => Value::Number(
                values
                    .iter()
                    .filter(|v| matches!(v, Value::Number(_)))
                    .count() as f64,
            ),
            "COUNTA" => Value::Number(
                values
                    .iter()
                    .filter(|v| !matches!(v, Value::Blank | Value::Empty))
                    .count() as f64,
            ),
            _ => self.aggregate_excel(
                name,
                &[Expr::Value(Value::Matrix(vec![values], Default::default()))],
                pos,
                depth + 1,
            )?,
        })
    }

    fn pivot_field(&mut self, groups:&BTreeMap<usize,ResolvedGroup>, source:(usize,usize), row:usize, field:usize, depth:usize) -> Option<(Key,Value)> {
        let group=groups.get(&field);
        let value=self.cell((source.0,row,source.1+group.map_or(field,|g|g.group.base)),depth+1)?;
        if let Some(group)=group {
            self.charge_value(&value)?;
            let typed=super::spill::cell_value(value.clone())?;
            let (key,label)=group.value(&typed,&mut self.work)?;
            return Some((key,match label {
                super::super::model::Value::Text(s) => Value::Text(s),
                super::super::model::Value::Number(n) => Value::Number(n),
                super::super::model::Value::Bool(b) => Value::Bool(b),
                super::super::model::Value::Empty => Value::Empty,
                super::super::model::Value::Image(image) => Value::Image(image),
                super::super::model::Value::Error(s) => Value::Error(super::LITERAL_ERRORS.into_iter()
                    .find(|e| s.eq_ignore_ascii_case(e)).unwrap_or("#VALUE!")),
            }));
        }
        Some((key(&value,&mut self.work)?,value))
    }

    fn pivot_group(
        &mut self,
        groupings: &BTreeMap<usize,ResolvedGroup>,
        source: (usize, usize),
        row: usize,
        fields: &[usize],
        groups: &mut Groups,
        items: &Items,
        depth: usize,
    ) -> Option<usize> {
        self.work = self.work.checked_sub(fields.len().checked_mul(128)?)?;
        let mut labels = Vec::with_capacity(fields.len());
        let mut keys = Vec::with_capacity(fields.len());
        for &field in fields {
            let (key,value)=self.pivot_field(groupings,source,row,field,depth)?;
            let value = if let Some((_, label)) = items.fields.get(&field).and_then(|items| items.get(&key)) {
                self.charge_value(label)?;
                label.clone()
            } else { value };
            keys.push(key);
            labels.push(match value {
                Value::Blank | Value::Empty => Value::Text("(blank)".into()),
                value => value,
            });
        }
        let index = groups.len();
        self.work = self.work.checked_sub(128)?;
        Some(groups.entry(keys).or_insert((labels, index)).1)
    }

    pub(super) fn pivot_table(
        &mut self,
        pivot: &PivotTable,
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        self.tick(depth)?;
        self.pivot_sources.remove(&pos);
        self.pivot_indents.remove(&pos);
        self.pivot_groups.remove(&pos);
        let value = self.pivot_source(
            pivot.source_binding,
            (pivot.source_sheet, pivot.source),
            depth + 1,
        )?;
        let (first, last) = match value {
            Value::Single(cell) => (cell, cell),
            Value::Range(first, last) => (first, last),
            Value::Error(_) | Value::LiteralError(_) => return Some(value),
            _ => return Some(Value::Error("#REF!")),
        };
        if first.0 != last.0
            || first.0 >= self.sheets.len()
            || first.1 >= last.1
            || first.2 > last.2
            || last.1 >= 1_048_576
            || last.2 >= 16_384
        {
            return Some(Value::Error("#REF!"));
        }
        let source_sheet = first.0;
        let [top, left, bottom, right] = [first.1, first.2, last.1, last.2];
        if pivot
            .rows
            .iter()
            .chain(&pivot.columns)
            .copied()
            .chain(pivot.values.iter().map(|v| v.field))
            .chain(pivot.filters.iter().map(|v| v.field))
            .any(|field| !pivot.groupings.iter().any(|g|g.field==field) && !pivot.calculated_fields.iter().any(|f|f.field==field) && field > right-left)
            || pivot.groupings.iter().any(|g|g.base>right-left)
        {
            return Some(Value::Error("#REF!"));
        }
        if pivot.layout.as_ref().is_some_and(|layout| layout.fields.iter().any(|field|
            (pivot.rows.contains(&field.field) || pivot.columns.contains(&field.field))
            && field.value_sort.as_ref().is_some_and(|sort| sort.measure.is_none_or(|m| m >= pivot.values.len())
                || sort.scope.iter().enumerate().any(|(i,(f,_))|
                    f.is_none() || *f != (if pivot.rows.contains(&field.field) {&pivot.columns} else {&pivot.rows}).get(i).copied()))))
        { return Some(Value::Error("#REF!")); }
        if pivot.calculated_items.iter().flat_map(|item| &item.scope).any(|(field, _)|
            field.is_none_or(|f| !pivot.rows.contains(&f) && !pivot.columns.contains(&f))) {
            return Some(Value::Error("#REF!"));
        }
        self.work = self.work.checked_sub(128)?;
        self.pivot_sources
            .insert(pos, (source_sheet, [top, left, bottom, right]));
        self.read_spill_range((source_sheet, top, left), (source_sheet, bottom, right))?;
        let bounds = (source_sheet, top + 1, 0)..=(source_sheet, bottom, usize::MAX);
        let records = super::super::pivot::source_rows(
            self.values.range(bounds.clone()).map(|(&p, _)| (p.1, p.2))
                .chain(self.expressions.range(bounds).map(|(&p, _)| (p.1, p.2))),
            [top, left, bottom, right], &mut self.work,
        )?;
        self.work = self
            .work
            .checked_sub((right - left + 1).checked_mul(128)?)?;
        let mut headers = BTreeMap::new();
        let mut names = BTreeSet::new();
        for column in left..=right {
            let value = self.cell((source_sheet, top, column), depth + 1)?;
            let Value::Text(name) = value else {
                return Some(Value::Error("#VALUE!"));
            };
            self.work = self.work.checked_sub(name.len().checked_mul(4)?)?;
            if name.is_empty() || !names.insert(super::super::case_fold::sheet_key(&name)) {
                return Some(Value::Error("#VALUE!"));
            }
            headers.insert(column-left,name);
        }
        let mut groupings=BTreeMap::new();
        for group in &pivot.groupings {
            let mut bounds:Option<(f64,f64,bool)>=None;
            if group.auto_start || group.auto_end {
                for &row in records.keys() {
                    self.work=self.work.checked_sub(64)?;
                    if let Value::Number(n)=self.cell((source_sheet,row,left+group.base),depth+1)? {
                        if group.eligible(n,self.book.date1904) { bounds=Some(bounds.map_or((n,n,n.fract()==0.),|(min,max,integer)|(min.min(n),max.max(n),integer&&n.fract()==0.))); }
                    }
                }
            }
            if let Some(name)=&group.name {
                self.work=self.work.checked_sub(name.len()+128)?;
                if !names.insert(super::super::case_fold::sheet_key(name)) {return Some(Value::Error("#VALUE!"));}
                headers.insert(group.field,name.clone());
            }
            groupings.insert(group.field,group.resolve(bounds,self.book.date1904,&mut self.work)?);
        }
        let mut expressions = BTreeMap::new();
        for formula in &pivot.calculated_fields {
            self.work=self.work.checked_sub(formula.name.len()+128)?;
            if !names.insert(super::super::case_fold::sheet_key(&formula.name)) {return Some(Value::Error("#VALUE!"));}
            headers.insert(formula.field,formula.name.clone());
            expressions.insert(formula.field,super::compile_pivot_formula(&formula.formula,&formula.bindings,None,&mut self.work).ok()?);
        }
        for (field, name) in &pivot.captions.fields {
            if let Some(header) = headers.get_mut(field) {
                self.work = self.work.checked_sub(name.len().saturating_add(64))?;
                *header = name.clone();
            }
        }
        let mut filters = Vec::new();
        for filter in &pivot.filters {
            if let Some(selected) = &filter.selected {
                self.work = self.work.checked_sub(selected.len().checked_mul(128)?)?;
                let keys = selected
                    .iter()
                    .map(|value| match groupings.get(&filter.field) {Some(g)=>g.selected_key(value,&mut self.work),None=>selected_key(value,&mut self.work)})
                    .collect::<Option<BTreeSet<_>>>()?;
                filters.push((filter.field, keys));
            }
        }
        let mut items = Items::default();
        for (&field, group) in &groupings {
            if group.group.group_by == "discrete" {
                self.work = self.work.checked_sub(group.items.len().checked_mul(128)?)?;
                let labels = group.items.iter().map(|value| selected_key(value, &mut self.work))
                    .collect::<Option<Vec<_>>>()?;
                items.labels.insert(field, labels);
            }
        }
        if let Some(layout) = &pivot.layout {
            for field in &layout.fields {
                self.work = self.work.checked_sub(128)?;
                let values = items.fields.entry(field.field).or_default();
                for item in field.items.iter() {
                    let value = super::super::pivot::field_item_value(item, &mut self.work)?;
                    let key = match groupings.get(&field.field) {
                        Some(group) => group.selected_key(&value, &mut self.work)?,
                        None => selected_key(&value, &mut self.work)?,
                    };
                    // Automatic bounds can replace the imported group domain.
                    // Old groupItems are captions, not dormant raw source values.
                    if !matches!(key, Key::Group(_)) {
                        if let Some(group) = pivot.groupings.iter().find(|g| g.field == field.field && g.group_by != "discrete") {
                            if let super::super::model::Value::Text(text) = &value {
                                let mut obsolete = false;
                                for caption in &group.labels {
                                    self.work = self.work.checked_sub(caption.len().saturating_add(64))?;
                                    if caption == text { obsolete = true; break; }
                                }
                                if obsolete { continue; }
                            }
                        }
                    }
                    let label = super::workbook::cached_value(Some(&value), &mut self.work)?;
                    let index = values.len();
                    values.entry(key).or_insert((index, label));
                }
            }
        }
        // Resolved numeric/calendar domains include buckets with no source rows.
        for (&field, group) in &groupings {
            if group.group.group_by == "discrete" || !pivot.layout.as_ref().is_some_and(|layout|
                layout.fields.iter().any(|f| f.field == field && f.show_all)) { continue; }
            let entries = items.fields.entry(field).or_default();
            for (index, value) in group.items.iter().enumerate() {
                self.work = self.work.checked_sub(128)?;
                let label = super::workbook::cached_value(Some(value), &mut self.work)?;
                let rank = entries.len();
                entries.entry(Key::Group(index)).or_insert((rank, label));
            }
        }
        // Include named groups with no surviving records. Explicit cache order
        // wins; dormant members retain the same shape before and after XLSX saves.
        for group in &pivot.groupings {
            if group.group_by != "discrete" { continue; }
            for (field, value) in group.items.iter().map(|(label, _)| (group.field, label))
                .chain(group.items.iter().flat_map(|(_, members)| members.iter().map(|value| (group.base, value)))) {
                self.work = self.work.checked_sub(128)?;
                if !pivot.layout.as_ref().is_some_and(|layout|
                    layout.fields.iter().any(|f| f.field == field && f.show_all)) { continue; }
                let entries = items.fields.entry(field).or_default();
                let (key, value) = match groupings.get(&field) {
                    Some(g) if field != group.field => g.value(value, &mut self.work)?,
                    Some(g) => (g.selected_key(value, &mut self.work)?, value.clone()),
                    None => (selected_key(value, &mut self.work)?, value.clone()),
                };
                let label = super::workbook::cached_value(Some(&value), &mut self.work)?;
                let rank = entries.len();
                entries.entry(key).or_insert((rank, label));
            }
        }
        let mut rows = Groups::new();
        let mut columns = Groups::new();
        self.work = self
            .work
            .checked_sub(pivot.subtotals.len().checked_mul(64)?)?;
        let subtotals: BTreeMap<_, _> = pivot.subtotals.iter().map(|s| (s.field, s)).collect();
        self.work = self.work.checked_sub(pivot.captions.subtotals.len().checked_mul(64)?)?;
        let subtotal_captions: BTreeMap<_, _> = pivot.captions.subtotals.iter().map(|(field, name)| (*field, name.as_str())).collect();
        // Each source row participates in its intersection and optional totals.
        // Keep row indexes, not copies of its strings or numeric values.
        let mut groups = BTreeMap::<(Option<usize>, Option<usize>), Vec<usize>>::new();
        let mut source_rows = Vec::new();
        for &row in records.keys() {
            self.tick(depth)?;
            // Shared spelling and new manual items follow the whole source,
            // including records hidden by report filters.
            for &field in pivot.rows.iter().chain(&pivot.columns) {
                let (key, value) = self.pivot_field(
                    &groupings, (source_sheet, left), row, field, depth,
                )?;
                let values = items.fields.entry(field).or_default();
                let index = values.len();
                if let std::collections::btree_map::Entry::Vacant(entry) = values.entry(key) {
                    self.charge_value(&value)?;
                    entry.insert((index, value));
                }
            }
            let mut included = true;
            for (field, selected) in &filters {
                if !pivot.calculated_items.is_empty() && (pivot.rows.contains(field) || pivot.columns.contains(field)) { continue; }
                let (key,_)=self.pivot_field(&groupings,(source_sheet,left),row,*field,depth)?;
                if !selected.contains(&key) {
                    included = false;
                    break;
                }
            }
            if included {
                for filter in &pivot.filters {
                    if !pivot.calculated_items.is_empty() && (pivot.rows.contains(&filter.field) || pivot.columns.contains(&filter.field)) { continue; }
                    if let Some(date) = &filter.date {
                        self.work = self.work.checked_sub(128)?;
                        let value =
                            self.cell((source_sheet,row,left+groupings.get(&filter.field).map_or(filter.field,|g|g.group.base)),depth+1)?;
                        if !matches!(value, Value::Number(n) if date.matches(n, self.book.date1904, self.now_ms))
                        {
                            included = false;
                            break;
                        }
                    }
                    if let Some(label) = &filter.label {
                        let value =
                            self.pivot_field(&groupings,(source_sheet,left),row,filter.field,depth)?.1;
                        if !label.matches(&super::strings::string(&value), &mut self.work)? {
                            included = false;
                            break;
                        }
                    }
                }
            }
            if !included {
                continue;
            }
            self.work = self.work.checked_sub(8)?;
            source_rows.push(row);
        }
        let mut value_allowed = BTreeMap::<usize, BTreeSet<Key>>::new();
        // Value filters operate on whole items, using original aggregates before
        // Show Values As. Their order is significant and retained by Excel evalOrder.
        for filter in &pivot.filters {
            let Some(condition) = &filter.value else {
                continue;
            };
            let Some(measure) = condition.measure.and_then(|m| pivot.values.get(m)) else {
                return Some(Value::Error("#REF!"));
            };
            if !pivot.calculated_items.is_empty() && (pivot.rows.contains(&filter.field) || pivot.columns.contains(&filter.field)) { continue; }
            let mut items = BTreeMap::<Key, Vec<usize>>::new();
            for &row in &source_rows {
                self.work = self.work.checked_sub(128)?;
                let (key,_) = self.pivot_field(&groupings,(source_sheet,left),row,filter.field,depth)?;
                items
                    .entry(key)
                    .or_default()
                    .push(row);
            }
            source_rows.clear();
            let mut ranked = Vec::new();
            for records in items.into_values() {
                let value = if expressions.contains_key(&measure.field) {
                    self.pivot_calculated_value(&expressions,&groupings,&mut BTreeMap::new(),&records,(source_sheet,left,right),measure.field,pos,depth)?
                } else { self.pivot_aggregate(
                    &records,
                    (source_sheet, left + groupings.get(&measure.field).map_or(measure.field,|g|g.group.base)),
                    aggregate(&measure.aggregate)?,
                    pos,
                    depth,
                    // Value filters rank the raw aggregate, even when the
                    // report displays an all-blank group as a blank cell.
                    None,
                )? };
                if let Value::Number(n) = value {
                    self.work = self.work.checked_sub(32)?;
                    ranked.push((n, records));
                }
            }
            calculation::filter_values(condition, &mut ranked, &mut self.work)?;
            let allowed = value_allowed.entry(filter.field).or_default();
            allowed.clear();
            for (_, records) in ranked {
                if let Some(&row) = records.first() {
                    let (key, _) = self.pivot_field(&groupings, (source_sheet, left), row, filter.field, depth)?;
                    self.work = self.work.checked_sub(128)?;
                    allowed.insert(key);
                }
                self.work = self.work.checked_sub(records.len().checked_mul(8)?)?;
                source_rows.extend(records);
            }
            self.work = self.work.checked_sub(
                source_rows
                    .len()
                    .checked_mul(source_rows.len().checked_ilog2().unwrap_or(0) as usize + 1)?,
            )?;
            source_rows.sort_unstable();
        }
        let mut collapsed = BTreeMap::new();
        for field in &pivot.collapsed {
            let items = field
                .items
                .iter()
                .map(|v|match groupings.get(&field.field) {Some(g)=>g.selected_key(v,&mut self.work),None=>selected_key(v,&mut self.work)})
                .collect::<Option<BTreeSet<_>>>()?;
            collapsed.insert(field.field, items);
        }
        for row in source_rows {
            let mut axes = [Vec::new(), Vec::new()];
            for ((fields, groups), ids) in
                [(&pivot.rows, &mut rows), (&pivot.columns, &mut columns)]
                    .into_iter()
                    .zip(&mut axes)
            {
                for length in 0..=fields.len() {
                    if length == fields.len()
                        || length > 0
                            && pivot.values.iter().any(|v| {
                                v.calculation
                                    .as_ref()
                                    .is_some_and(|c| c.kind.starts_with("percentOfParent"))
                            })
                        || length > 0 && pivot.layout.as_ref().is_some_and(|layout|
                            layout.fields.iter().any(|f| f.value_sort.as_ref().is_some_and(|sort|
                                f.field == fields[length - 1] || sort.scope.iter().any(|(f,_)| *f == Some(fields[length - 1])))))
                        || length > 0 && subtotals.contains_key(&fields[length - 1])
                        || length > 0 && collapsed.contains_key(&fields[length - 1])
                    {
                        ids.push(Some(self.pivot_group(
                            &groupings,
                            (source_sheet, left),
                            row,
                            &fields[..length],
                            groups,
                            &items,
                            depth,
                        )?));
                    }
                }
                ids.push(None);
            }
            for &r in &axes[0] {
                for &c in &axes[1] {
                    self.work = self.work.checked_sub(64)?;
                    groups.entry((r, c)).or_default().push(row);
                }
            }
        }

        if pivot.rows.is_empty() && rows.is_empty() {
            rows.insert(Vec::new(), (Vec::new(), 0));
        }
        if pivot.columns.is_empty() && columns.is_empty() {
            columns.insert(Vec::new(), (Vec::new(), 0));
        }
        for (fields, axis) in [(&pivot.rows, &mut rows), (&pivot.columns, &mut columns)] {
            self.pivot_empty_items(pivot, fields, axis, &items, &groupings, &filters, &value_allowed)?;
        }
        let item_formulas = item_values::prepare(self, pivot, &mut [&mut rows, &mut columns], &groupings, (source_sheet, left), &records, depth)?;
        let unsorted_order = [BTreeMap::new(), BTreeMap::new()];
        let mut visible = if item_formulas.is_empty() { None } else {
            Some([item_values::visible(self, &rows, &pivot.rows, &filters, &pivot.filters)?,
                item_values::visible(self, &columns, &pivot.columns, &filters, &pivot.filters)?])
        };
        if let Some(axes) = visible.as_mut() {
            for filter in &pivot.filters {
                let Some(condition) = &filter.value else { continue; };
                let Some((axis, field_depth)) = [&pivot.rows, &pivot.columns].iter().enumerate()
                    .find_map(|(axis, fields)| fields.iter().position(|&f| f == filter.field).map(|depth| (axis, depth))) else { continue; };
                self.work = self.work.checked_sub((rows.len() + columns.len()).checked_mul(32)?)?;
                let mut keys = [vec![&[][..]; rows.len()], vec![&[][..]; columns.len()]];
                for (groups, keys) in [&rows, &columns].into_iter().zip(&mut keys) {
                    for (key, (_, id)) in groups { keys[*id] = key.as_slice(); }
                }
                // Each pass scores the previous pass's visible leaves. Fresh
                // aggregate caches prevent old totals from leaking across filters.
                let mut values = calculation::Values {
                    groups: &groups,
                    order: &unsorted_order,
                    axes: [&axes[0], &axes[1]],
                    all_axes: [&rows, &columns],
                    item_formulas: &item_formulas,
                    active_items: BTreeSet::new(),
                    items: &items,
                    keys,
                    source: (source_sheet, left, right),
                    pos,
                    depth,
                    empty: Value::Empty,
                    pivot,
                    collapsed: &collapsed,
                    groupings: &groupings,
                    expressions: &expressions,
                    formula_values: BTreeMap::new(),
                    original: BTreeMap::new(),
                    relative: BTreeMap::new(),
                };
                axes[axis] = values.filtered(self, axis, field_depth, condition)?;
            }
        }
        let visible_rows = visible.as_ref().map_or(&rows, |v| &v[0]);
        let visible_columns = visible.as_ref().map_or(&columns, |v| &v[1]);
        let mut keys = [vec![&[][..]; rows.len()], vec![&[][..]; columns.len()]];
        self.work = self
            .work
            .checked_sub((rows.len() + columns.len()).checked_mul(32)?)?;
        for (groups, keys) in [&rows, &columns].into_iter().zip(&mut keys) {
            for (key, (_, id)) in groups {
                keys[*id] = key.as_slice();
            }
        }
        let empty = if pivot.layout.is_some() {
            Value::Empty
        } else {
            Value::Text(String::new())
        };
        let mut values = calculation::Values {
            groups: &groups,
            order: &unsorted_order,
            axes: [visible_rows, visible_columns],
            all_axes: [&rows, &columns],
            item_formulas: &item_formulas,
            active_items: BTreeSet::new(),
            items: &items,
            keys,
            source: (source_sheet, left, right),
            pos,
            depth,
            empty: empty.clone(),
            pivot,
            collapsed: &collapsed,
            groupings: &groupings,
            expressions: &expressions,
            formula_values: BTreeMap::new(),
            original: BTreeMap::new(),
            relative: BTreeMap::new(),
        };
        let order = values.sorted(self)?;
        values.order = &order;
        // Positional item formulas now follow the sorted displayed siblings.
        if !item_formulas.is_empty() {
            values.original.clear();
            values.formula_values.clear();
        }
        let axis = pivot.data_axis();
        let row_position = axis.filter(|a| a.rows).map(|a| a.position);
        let column_position = axis.filter(|a| !a.rows).map(|a| a.position);
        let on_rows = row_position.is_some();
        let (header_rows, label_columns) = pivot.header_size();
        let column_header_offset = usize::from(
            pivot.layout.as_ref().is_some_and(|l| {
                !pivot.columns.is_empty() || column_position.is_some() && !l.hide_values_row
            }),
        );
        let row_groups = axis_groups(visible_rows, pivot, true, &subtotals, &items, &order, &collapsed, &mut self.work)?;
        let column_groups = axis_groups(
            visible_columns,
            pivot,
            false,
            &subtotals,
            &items,
            &order,
            &collapsed,
            &mut self.work,
        )?;
        let grouped_headers = pivot
            .layout
            .as_ref()
            .is_some_and(|layout| headers.keys().any(|&field| layout.field(field).compact));
        let caption_columns = if pivot.layout.is_some() && !grouped_headers {
            pivot.columns.len() + usize::from(column_position.is_some())
        } else {
            0
        };
        let width = label_columns.checked_add(column_groups.len().max(caption_columns))?;
        let height = header_rows.checked_add(row_groups.len())?;
        if width > 16_384 - pos.2 || height > 1_048_576 - pos.1 {
            return Some(Value::Error("#SPILL!"));
        }
        self.work = self
            .work
            .checked_sub(width.checked_mul(height)?.checked_mul(160)?)?;
        let mut controls = BTreeMap::new();
        let slots = pivot.row_slots();
        let mut indents = BTreeMap::new();
        let data_caption = pivot.captions.data.as_deref().unwrap_or("Values");
        let row_caption = pivot.captions.row_header.as_deref().unwrap_or("Row Labels");
        let column_caption = pivot
            .captions
            .column_header
            .as_deref()
            .unwrap_or("Column Labels");
        let total_caption = pivot
            .captions
            .grand_total
            .as_deref()
            .unwrap_or("Grand Total");
        let mut result = vec![vec![empty.clone(); width]; height];
        for (column, &field) in pivot.rows.iter().enumerate() {
            self.work = self.work.checked_sub(headers[&field].len())?;
            let column = column + usize::from(row_position.is_some_and(|p| p <= column));
            result[header_rows - 1][slots[column].0] = Value::Text(headers[&field].clone());
        }
        if let Some(position) = row_position {
            self.work = self.work.checked_sub(data_caption.len())?;
            result[header_rows - 1][slots[position].0] = Value::Text(data_caption.into());
        } else if pivot.rows.is_empty() {
            result[header_rows - 1][0] = Value::Text(
                pivot
                    .values
                    .first()
                    .map_or(pivot.name.as_str(), |v| v.name.as_str())
                    .into(),
            );
        }
        if grouped_headers && !pivot.rows.is_empty() {
            self.work = self.work.checked_sub(row_caption.len())?;
            result[header_rows - 1][..label_columns].fill(empty.clone());
            result[header_rows - 1][0] = Value::Text(row_caption.into());
        }
        if column_header_offset != 0 {
            if !on_rows && pivot.values.len() == 1 {
                self.work = self.work.checked_sub(pivot.values[0].name.len())?;
                result[0][0] = Value::Text(pivot.values[0].name.clone());
            }
            let grouped = grouped_headers;
            for index in 0..pivot.columns.len() + usize::from(column_position.is_some()) {
                if label_columns + index >= width {
                    break;
                }
                let name = if grouped {
                    column_caption
                } else if column_position == Some(index) {
                    data_caption
                } else {
                    &headers[&pivot.columns
                        [index - usize::from(column_position.is_some_and(|p| p < index))]]
                };
                self.work = self.work.checked_sub(name.len())?;
                result[0][label_columns + index] = Value::Text(name.into());
                if grouped {
                    break;
                }
            }
        }
        for (index, group) in column_groups.iter().enumerate() {
            let column = label_columns + index;
            if group.blank {
                continue;
            }
            for (r, label) in group.labels.iter().enumerate() {
                if pivot.layout.as_ref().is_some_and(|l| {
                    let f = l.field(pivot.columns[r]);
                    !f.repeat_labels || f.compact && f.outline
                }) && repeated_label(
                    group,
                    index.checked_sub(1).map(|i| &column_groups[i]),
                    r,
                    column_position,
                ) {
                    continue;
                }
                if r + 1 < pivot.columns.len() && group.subtotal.is_none() {
                    let field = pivot.columns[r];
                    let key = &values.keys[1][group.id?][r];
                    let value = if matches!(key, Key::Blank) {
                        super::super::model::Value::Empty
                    } else {
                        self.charge_value(label)?;
                        super::spill::cell_value(label.clone())?
                    };
                    self.work = self.work.checked_sub(96)?;
                    let row = pos.1
                        + column_header_offset
                        + r
                        + usize::from(column_position.is_some_and(|p| p <= r));
                    controls.insert(
                        (pos.0, row, pos.2 + column),
                        super::super::PivotGroup {
                            field,
                            value,
                            expanded: !collapsed
                                .get(&field)
                                .is_some_and(|items| items.contains(key)),
                        },
                    );
                }
                self.charge_value(label)?;
                let r = r + usize::from(column_position.is_some_and(|p| p <= r));
                result[column_header_offset + r][column] = label.clone();
            }
            if group.subtotal.is_some() {
                let r = group.labels.len() - 1;
                result[column_header_offset
                    + r
                    + usize::from(column_position.is_some_and(|p| p <= r))][column] =
                    subtotal_label(
                        group,
                        pivot
                            .layout
                            .as_ref()
                            .and_then(|_| {
                                column_position.map(|_| pivot.values[group.measure].name.as_str())
                            })
                            .filter(|_| pivot.values.len() > 1),
                        subtotal_captions.get(&pivot.columns[r]).copied(),
                        &mut self.work,
                    )?;
            }
            if group.id.is_none() {
                self.work = self.work.checked_sub(total_caption.len())?;
                result[column_header_offset + usize::from(column_position == Some(0))][column] =
                    Value::Text(total_caption.into());
            }
            if let Some(position) =
                column_position.or_else(|| (!on_rows && pivot.columns.is_empty()).then_some(0))
            {
                let name = &pivot.values[group.measure].name;
                self.work = self.work.checked_sub(name.len())?;
                result[column_header_offset + position][column] = Value::Text(name.clone());
            }
        }
        for (index, row_group) in row_groups.iter().enumerate() {
            let row = header_rows + index;
            if row_group.blank {
                continue;
            }
            for (c, label) in row_group.labels.iter().enumerate() {
                let slot = slots[c + usize::from(row_position.is_some_and(|p| p <= c))];
                if let Some(layout) = &pivot.layout {
                    let field = layout.field(pivot.rows[c]);
                    let repeated = repeated_label(
                        row_group,
                        index.checked_sub(1).map(|i| &row_groups[i]),
                        c,
                        row_position,
                    );
                    if repeated
                        && (!field.repeat_labels || field.outline && field.compact)
                        && !(c + 1 == row_group.labels.len() && row_group.subtotal.is_some())
                    {
                        continue;
                    }
                    self.work = self.work.checked_sub(96)?;
                    indents.insert((pos.0, pos.1 + row, pos.2 + slot.0), slot.1);
                }
                let position = (pos.0, pos.1 + row, pos.2 + slot.0);
                controls.remove(&position);
                if c + 1 < pivot.rows.len() && row_group.subtotal.is_none() {
                    let field = pivot.rows[c];
                    let key = &values.keys[0][row_group.id?][c];
                    let value = if matches!(key, Key::Blank) {
                        super::super::model::Value::Empty
                    } else {
                        self.charge_value(label)?;
                        super::spill::cell_value(label.clone())?
                    };
                    self.work = self.work.checked_sub(96)?;
                    controls.insert(
                        position,
                        super::super::PivotGroup {
                            field,
                            value,
                            expanded: !collapsed
                                .get(&field)
                                .is_some_and(|items| items.contains(key)),
                        },
                    );
                }
                self.charge_value(label)?;
                result[row][slot.0] = label.clone();
            }
            if row_group.subtotal.is_some() && !(row_group.top && pivot.layout.is_some()) {
                let c = row_group.labels.len() - 1;
                result[row][slots[c + usize::from(row_position.is_some_and(|p| p <= c))].0] =
                    subtotal_label(
                        row_group,
                        pivot
                            .layout
                            .as_ref()
                            .and_then(|_| {
                                row_position.map(|_| pivot.values[row_group.measure].name.as_str())
                            })
                            .filter(|_| pivot.values.len() > 1),
                        subtotal_captions.get(&pivot.rows[c]).copied(),
                        &mut self.work,
                    )?;
            }
            if row_group.id.is_none() {
                let slot = slots
                    .get(usize::from(row_position == Some(0)))
                    .map_or(0, |s| s.0);
                let measure_caption = pivot.captions.measure_total.as_ref()
                    .filter(|_| pivot.layout.is_some() && on_rows && pivot.values.len() > 1);
                let label = if let Some((prefix, suffix)) = measure_caption {
                    let name = &pivot.values[row_group.measure].name;
                    self.work = self.work.checked_sub(prefix.len().checked_add(name.len())?.checked_add(suffix.len())?)?;
                    format!("{prefix}{name}{suffix}")
                } else if let Some(caption) = &pivot.captions.grand_total {
                    self.work = self.work.checked_sub(caption.len())?;
                    caption.clone()
                } else if pivot.layout.is_some() && on_rows && pivot.values.len() > 1 {
                    format!("Total {}", pivot.values[row_group.measure].name)
                } else {
                    "Grand Total".into()
                };
                self.work = self.work.checked_sub(label.len())?;
                result[row][slot] = Value::Text(label);
                if pivot.layout.is_some() {
                    self.work = self.work.checked_sub(96)?;
                    indents.insert((pos.0, pos.1 + row, pos.2 + slot), 0);
                }
            }
            if let Some(position) = row_position {
                let show = (!row_group.header || row_group.data_header)
                    && (pivot.layout.is_none()
                        || row_group.id.is_some() && row_group.subtotal.is_none());
                let repeated = index.checked_sub(1).is_some_and(|i| {
                    let previous = &row_groups[i];
                    !previous.blank
                        && previous.measure == row_group.measure
                        && previous.labels.get(..position) == row_group.labels.get(..position)
                });
                if show && (pivot.layout.is_none() || !repeated || position == pivot.rows.len()) {
                    let name = &pivot.values[row_group.measure].name;
                    self.work = self.work.checked_sub(name.len() + 96)?;
                    let slot = slots[position];
                    result[row][slot.0] = Value::Text(name.clone());
                    controls.remove(&(pos.0, pos.1 + row, pos.2 + slot.0));
                    if pivot.layout.is_some() {
                        indents.insert((pos.0, pos.1 + row, pos.2 + slot.0), slot.1);
                    }
                }
            }
            if row_group.header {
                continue;
            }
            for (column, column_group) in column_groups.iter().enumerate() {
                if column_group.blank {
                    continue;
                }
                let measure = if on_rows {
                    row_group.measure
                } else {
                    column_group.measure
                };
                let field = &pivot.values[measure];
                let row_aggregate = row_group.subtotal.filter(|&s| s != "automatic");
                let column_aggregate = column_group.subtotal.filter(|&s| s != "automatic");
                if row_aggregate.is_some()
                    && column_aggregate.is_some()
                    && row_aggregate != column_aggregate
                {
                    continue;
                }
                let name = aggregate(
                    row_aggregate
                        .or(column_aggregate)
                        .unwrap_or(&field.aggregate),
                )?;
                let value = values.get(self, (row_group.id, column_group.id), measure, name)?;
                result[row][label_columns + column] = if matches!(value, Value::Error(_) | Value::LiteralError(_))
                    && let Some(caption) = &pivot.captions.error {
                    self.work = self.work.checked_sub(caption.len())?;
                    Value::Text(caption.clone())
                } else { value };
            }
        }
        self.pivot_indents.insert(pos, indents);
        self.pivot_groups.insert(pos, controls);
        Some(Value::Matrix(result, Default::default()))
    }
}
