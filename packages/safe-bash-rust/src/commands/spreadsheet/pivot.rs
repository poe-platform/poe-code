//! Editable pivot definitions; calculated cells belong to the calculation cache.
//! Field/aggregate contracts follow XlsxWriter 238e935a (LICENSE.XlsxWriter)
//! and ClosedXML 057f5976 (LICENSE.ClosedXML).
use super::{Spreadsheet, Value, formulas};
use std::collections::{BTreeMap, BTreeSet};

// Visit stored/formula/spill rows, plus the first completely absent record.
// All pivot measures ignore absent cells, and calculated fields use field sums,
// so additional absent records cannot change their aggregates. Keep one record
// for blank categories and ordering, with its multiplicity for filter counts.
// The declared source rectangle remains unchanged for dependency tracking/export.
pub(super) fn source_rows(
    cells: impl Iterator<Item = (usize, usize)>,
    [top, left, bottom, right]: [usize; 4],
    work: &mut usize,
) -> Option<BTreeMap<usize, usize>> {
    let mut rows = BTreeMap::new();
    for (row, column) in cells {
        *work = work.checked_sub(1)?;
        if row > top && row <= bottom && column >= left && column <= right {
            if let std::collections::btree_map::Entry::Vacant(entry) = rows.entry(row) {
                *work = work.checked_sub(64)?;
                entry.insert(1);
            }
        }
    }
    let absent = bottom.checked_sub(top)?.checked_sub(rows.len())?;
    if absent > 0 {
        let mut first = top + 1;
        for &row in rows.keys() {
            *work = work.checked_sub(1)?;
            if row != first { break; }
            first += 1;
        }
        *work = work.checked_sub(64)?;
        rows.insert(first, absent);
    }
    Some(rows)
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Key {
    Group(usize),
    Number(u64),
    Text((Vec<u8>, Vec<u8>, Vec<u8>)),
    Bool(bool),
    Error(String),
    Blank,
}

pub(super) fn number_key(n: f64) -> u64 {
    let bits = if n == 0. { 0. } else { n }.to_bits();
    if n < 0. { !bits } else { bits ^ (1 << 63) }
}

pub(super) fn selected_key(value: &Value<String>, work: &mut usize) -> Option<Key> {
    *work = work.checked_sub(64)?;
    Some(match value {
        Value::Number(n) if n.is_finite() => Key::Number(number_key(*n)),
        Value::Number(_) | Value::Image(_) => return None,
        Value::Bool(b) => Key::Bool(*b),
        Value::Text(s) => Key::Text(super::collation::key(s, false, work)?),
        Value::Error(s) => {
            *work = work.checked_sub(s.len())?;
            Key::Error(s.clone())
        }
        Value::Empty => Key::Blank,
    })
}

pub(super) fn field_item_value(item: &super::RecordValue, work: &mut usize) -> Option<Value<String>> {
    use super::RecordValue as R;
    *work = work.checked_sub(64 + match item { R::String(s) | R::Error(s) => s.len(), _ => 0 })?;
    Some(match item {
        R::Image(_) => return None,
        R::Blank => Value::Empty,
        R::String(s) => Value::Text(s.clone()),
        R::Error(s) => Value::Error(s.clone()),
        R::Number(n) | R::Date(n) => Value::Number(*n),
        R::Boolean(b) => Value::Bool(*b),
    })
}

#[derive(Clone)]
pub enum PivotItem {
    Previous,
    Next,
    Value(Value<String>),
}

#[derive(Clone)]
pub struct PivotCalculation {
    /// OOXML showDataAs or Office 2010 pivotShowAs name, except the legacy
    /// percentage names totalPercent, rowPercent, and colPercent.
    pub kind: String,
    /// None also represents a deleted base field; evaluation returns #REF!.
    pub base_field: Option<usize>,
    pub base_item: Option<PivotItem>,
}

impl PivotCalculation {
    pub fn needs_field(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "difference"
                | "percent"
                | "percentDiff"
                | "runTotal"
                | "percentOfParent"
                | "percentOfRunningTotal"
                | "rankAscending"
                | "rankDescending"
        )
    }
    pub fn needs_item(&self) -> bool {
        matches!(self.kind.as_str(), "difference" | "percent" | "percentDiff")
    }
    pub(super) fn extended(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "percentOfParent"
                | "percentOfParentRow"
                | "percentOfParentCol"
                | "percentOfRunningTotal"
                | "rankAscending"
                | "rankDescending"
        )
    }
    pub(super) fn valid(&self) -> bool {
        self.needs_field()
            || self.extended()
            || matches!(
                self.kind.as_str(),
                "rowPercent" | "colPercent" | "totalPercent" | "index"
            )
    }
}

#[derive(Clone)]
pub struct PivotValue {
    pub field: usize,
    pub aggregate: String,
    pub name: String,
    pub calculation: Option<PivotCalculation>,
}

#[derive(Clone)]
pub struct PivotFilter {
    pub date: Option<super::PivotDateFilter>,
    pub field: usize,
    /// None selects all values; an empty selection selects no records.
    pub selected: Option<Vec<Value<String>>>,
    pub label: Option<PivotLabelFilter>,
    pub value: Option<PivotValueFilter>,
}

/// Conditions on an item's aggregate, in filter order. The measure indexes
/// `PivotTable::values`; None retains a deleted measure as a broken reference.
#[derive(Clone, Debug, PartialEq)]
pub struct PivotValueFilter {
    pub operator: String,
    pub measure: Option<usize>,
    pub value: f64,
    pub second: Option<f64>,
}

impl PivotValueFilter {
    pub(super) fn top(&self) -> Option<(&'static str, bool)> {
        Some(match self.operator.as_str() {
            "topCount" => ("count", true),
            "bottomCount" => ("count", false),
            "topPercent" => ("percent", true),
            "bottomPercent" => ("percent", false),
            "topSum" => ("sum", true),
            "bottomSum" => ("sum", false),
            _ => return None,
        })
    }

    pub(super) fn validate(&self, work: &mut usize) -> Result<(), String> {
        *work = work
            .checked_sub(self.operator.len().saturating_add(128))
            .ok_or("Pivot value filter exceeds limit")?;
        if !matches!(
            self.operator.as_str(),
            "equal"
                | "notEqual"
                | "greaterThan"
                | "greaterThanOrEqual"
                | "lessThan"
                | "lessThanOrEqual"
                | "between"
                | "notBetween"
                | "topCount"
                | "bottomCount"
                | "topPercent"
                | "bottomPercent"
                | "topSum"
                | "bottomSum"
        ) || matches!(self.operator.as_str(), "between" | "notBetween") != self.second.is_some()
            || !self.value.is_finite()
            || self.second.is_some_and(|v| !v.is_finite())
            || self.measure.is_some_and(|m| m >= 16384)
            || self.top().is_some_and(|(kind, _)| {
                self.value <= 0.
                    || kind == "percent" && self.value > 100.
                    || kind == "count" && self.value.fract() != 0.
            })
        {
            return Err("Invalid pivot value filter".into());
        }
        Ok(())
    }

    pub(super) fn matches(&self, value: f64) -> bool {
        // Use the same numeric comparison as formulas/database criteria: tiny
        // rounding residuals from aggregates must not change an equality filter.
        let compare = |bound| {
            if formulas::approximately_equal(value, bound) {
                std::cmp::Ordering::Equal
            } else {
                value.total_cmp(&bound)
            }
        };
        let order = compare(self.value);
        match self.operator.as_str() {
            "equal" => order.is_eq(),
            "notEqual" => !order.is_eq(),
            "greaterThan" => order.is_gt(),
            "greaterThanOrEqual" => !order.is_lt(),
            "lessThan" => order.is_lt(),
            "lessThanOrEqual" => !order.is_gt(),
            "between" => !order.is_lt() && self.second.is_some_and(|end| !compare(end).is_gt()),
            "notBetween" => order.is_lt() || self.second.is_some_and(|end| compare(end).is_gt()),
            _ => false,
        }
    }
}

/// OOXML caption conditions, evaluated independently of manual item selections.
/// Names and operands follow LibreOffice abf91474804c PivotTableFilter::importFilter
/// (MPL-2.0, LICENSE.LibreOffice); matching reuses the native wildcard/collation code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PivotLabelFilter {
    pub operator: String,
    pub value: String,
    pub second: Option<String>,
}

impl PivotLabelFilter {
    pub(super) fn pattern(&self) -> String {
        let prefix = matches!(
            self.operator.as_str(),
            "endsWith" | "notEndsWith" | "contains" | "notContains"
        );
        let suffix = matches!(
            self.operator.as_str(),
            "beginsWith" | "notBeginsWith" | "contains" | "notContains"
        );
        let mut pattern = String::with_capacity(self.value.len() + 3);
        if prefix {
            pattern.push('*');
        }
        pattern.push_str(&self.value);
        if suffix {
            // A dangling escape is a literal tilde; the added wildcard must
            // not turn it into an escape for that wildcard.
            if self.value.bytes().rev().take_while(|b| *b == b'~').count() % 2 == 1 {
                pattern.push('~');
            }
            pattern.push('*');
        }
        pattern
    }

    pub(super) fn validate(&self, work: &mut usize) -> Result<(), String> {
        *work = work
            .checked_sub(
                self.operator
                    .len()
                    .saturating_add(self.value.len())
                    .saturating_add(self.second.as_ref().map_or(0, String::len))
                    .saturating_add(128),
            )
            .ok_or("Pivot label filter exceeds limit")?;
        if !matches!(
            self.operator.as_str(),
            "equal"
                | "notEqual"
                | "beginsWith"
                | "notBeginsWith"
                | "endsWith"
                | "notEndsWith"
                | "contains"
                | "notContains"
                | "greaterThan"
                | "greaterThanOrEqual"
                | "lessThan"
                | "lessThanOrEqual"
                | "between"
                | "notBetween"
        ) || matches!(self.operator.as_str(), "between" | "notBetween") != self.second.is_some()
            || std::iter::once(&self.value)
                .chain(self.second.iter())
                .any(|s| {
                    s.encode_utf16().count() > 32767
                        || s.chars().any(|c| {
                            c < ' ' && !matches!(c, '\t' | '\n' | '\r')
                                || matches!(c, '\u{fffe}' | '\u{ffff}')
                        })
                })
        {
            return Err("Invalid pivot label filter".into());
        }
        Ok(())
    }

    pub(super) fn matches(&self, text: &str, work: &mut usize) -> Option<bool> {
        *work = work.checked_sub(self.value.len().checked_add(text.len())?.checked_add(64)?)?;
        let op = self.operator.as_str();
        if matches!(
            op,
            "equal"
                | "notEqual"
                | "beginsWith"
                | "notBeginsWith"
                | "endsWith"
                | "notEndsWith"
                | "contains"
                | "notContains"
        ) {
            let pattern = self.pattern();
            let matched = super::wildcard::matches(&pattern, text, true, false, work)?;
            return Some(matched != op.starts_with("not"));
        }
        let order = super::collation::compare(text, &self.value, false, work)?;
        Some(match op {
            "greaterThan" => order.is_gt(),
            "greaterThanOrEqual" => !order.is_lt(),
            "lessThan" => order.is_lt(),
            "lessThanOrEqual" => !order.is_gt(),
            "between" | "notBetween" => {
                let end = super::collation::compare(text, self.second.as_deref()?, false, work)?;
                (!order.is_lt() && !end.is_gt()) != (op == "notBetween")
            }
            _ => return None,
        })
    }
}

/// Stable native identities. Deleting a source never captures a reused label.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PivotSource {
    Name(usize),
    Table(usize),
    Missing,
}

/// Placement of the values pseudo-field among row or column fields.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PivotDataAxis {
    pub rows: bool,
    pub position: usize,
}

#[derive(Clone)]
pub struct PivotSubtotal {
    pub field: usize,
    /// "automatic" uses each value field's aggregate; otherwise use explicit aggregates.
    pub aggregates: Vec<String>,
    pub at_top: bool,
}

/// Order sibling categories by an original aggregate. A removed measure stays
/// unresolved so a later value field cannot silently capture its identity.
#[derive(Clone, Debug, PartialEq)]
pub struct PivotValueSort {
    /// Opposite-axis field/item prefix. Empty selects the grand total.
    /// A deleted field stays unresolved instead of capturing another field.
    pub scope: Vec<(Option<usize>, Value<String>)>,
    pub measure: Option<usize>,
    pub descending: bool,
}

/// Excel stores layout on every cache field, including fields not on an axis.
#[derive(Clone, Debug, PartialEq)]
pub struct PivotFieldLayout {
    pub value_sort: Option<PivotValueSort>,
    pub field: usize,
    pub compact: bool,
    pub outline: bool,
    pub repeat_labels: bool,
    pub blank_row: bool,
    /// Retain unfiltered categories even when other fields hide all their records.
    pub show_all: bool,
    /// Shared cache items in the field's explicit item order.
    pub items: std::sync::Arc<Vec<super::RecordValue>>,
    pub sort: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PivotLayout {
    pub compact: bool,
    pub outline: bool,
    pub compact_data: bool,
    pub outline_data: bool,
    /// Suppress the extra caption row when Values is the only column field.
    pub hide_values_row: bool,
    pub indent: u8,
    pub fields: Vec<PivotFieldLayout>,
}

impl PivotLayout {
    pub fn field(&self, field: usize) -> PivotFieldLayout {
        self.fields
            .get(field)
            .filter(|f| f.field == field)
            .or_else(|| self.fields.iter().find(|f| f.field == field))
            .cloned()
            .unwrap_or(PivotFieldLayout {
                value_sort: None,
                field,
                compact: self.compact,
                outline: self.outline,
                repeat_labels: false,
                blank_row: false,
                show_all: false,
                items: std::sync::Arc::new(Vec::new()),
                sort: "ascending".into(),
            })
    }
}

/// Authored captions are separate from source field names and value labels.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PivotCaptions {
    /// Text shown for aggregate errors; None keeps the original error.
    pub error: Option<String>,
    /// Localized prefix and suffix around each measure name in row grand totals.
    pub measure_total: Option<(String, String)>,
    pub subtotals: Vec<(usize, String)>,
    pub fields: Vec<(usize, String)>,
    pub row_header: Option<String>,
    pub column_header: Option<String>,
    pub data: Option<String>,
    pub grand_total: Option<String>,
}

/// A visible grouping label. Its typed item identifies every occurrence in the field.
#[derive(Clone)]
pub struct PivotGroup {
    pub field: usize,
    pub value: Value<String>,
    pub expanded: bool,
}

/// Field items whose child groups are hidden. Source records remain included.
#[derive(Clone)]
pub struct PivotCollapsed {
    pub field: usize,
    pub items: Vec<Value<String>>,
}

#[derive(Clone)]
pub struct PivotTable {
    pub calculated_items: Vec<super::PivotCalculatedItem>,
    pub calculated_fields: Vec<super::PivotCalculatedField>,
    pub groupings: Vec<super::PivotFieldGroup>,
    pub captions: PivotCaptions,
    pub name: String,
    pub sheet: usize,
    pub row: usize,
    pub column: usize,
    pub source_sheet: usize,
    /// Inclusive source range, including its header row.
    pub source: [usize; 4],
    pub source_binding: Option<PivotSource>,
    pub rows: Vec<usize>,
    pub columns: Vec<usize>,
    pub values: Vec<PivotValue>,
    pub data_axis: Option<PivotDataAxis>,
    pub subtotals: Vec<PivotSubtotal>,
    pub collapsed: Vec<PivotCollapsed>,
    /// None preserves the coordinates and repeating labels of older JSON files.
    pub layout: Option<PivotLayout>,
    pub filters: Vec<PivotFilter>,
    pub row_totals: bool,
    pub column_totals: bool,
}

impl PivotTable {
    pub(super) fn remap_fields(&mut self, mut map: impl FnMut(usize)->usize) {
        for item in &mut self.calculated_items {
            item.field = map(item.field);
            for (field, _) in &mut item.scope { *field = field.map(&mut map); }
        }
        for formula in &mut self.calculated_fields { formula.field=map(formula.field);for field in formula.bindings.values_mut().flatten() {*field=map(*field);} }
        for field in self.rows.iter_mut().chain(&mut self.columns) { *field=map(*field); }
        for value in &mut self.values {
            value.field=map(value.field);
            if let Some(c)=&mut value.calculation { c.base_field=c.base_field.map(&mut map); }
        }
        for filter in &mut self.filters {filter.field=map(filter.field);}
        for subtotal in &mut self.subtotals {subtotal.field=map(subtotal.field);}
        for collapsed in &mut self.collapsed {collapsed.field=map(collapsed.field);}
        for (field,_) in self.captions.fields.iter_mut().chain(&mut self.captions.subtotals) {*field=map(*field);}
        if let Some(layout)=&mut self.layout {for f in &mut layout.fields {
            f.field=map(f.field);
            if let Some(sort)=&mut f.value_sort {for (field,_) in &mut sort.scope {*field=field.map(&mut map);}}
        }}
        for group in &mut self.groupings {group.field=map(group.field);group.base=map(group.base);group.parent=group.parent.map(&mut map);}
    }

    /// Legacy definitions place multiple values after the column fields.
    pub fn data_axis(&self) -> Option<PivotDataAxis> {
        if self.values.is_empty() {
            return None;
        }
        self.data_axis.or_else(|| {
            (self.values.len() > 1).then_some(PivotDataAxis {
                rows: false,
                position: self.columns.len(),
            })
        })
    }

    /// Column and indentation for each row-axis field, including Values.
    pub(super) fn row_slots(&self) -> Vec<(usize, u8)> {
        let position = self.data_axis().filter(|a| a.rows).map(|a| a.position);
        let mut slots = Vec::new();
        let mut column = 0;
        let mut indent = 0u8;
        let mut compact = false;
        for index in 0..self.rows.len() + usize::from(position.is_some()) {
            if index > 0 {
                if compact {
                    indent = indent.saturating_add(self.layout.as_ref().map_or(0, |l| l.indent));
                } else {
                    column += 1;
                    indent = 0;
                }
            }
            slots.push((column, indent));
            compact = self.layout.as_ref().is_some_and(|layout| {
                if position == Some(index) {
                    layout.outline_data && layout.compact_data
                } else {
                    let field = self.rows[index - usize::from(position.is_some_and(|p| p < index))];
                    let field = layout.field(field);
                    field.outline && field.compact
                }
            });
        }
        slots
    }

    pub(super) fn header_size(&self) -> (usize, usize) {
        let axis = self.data_axis();
        (
            (self.columns.len()
                + usize::from(axis.is_some_and(|a| !a.rows))
                + usize::from(self.layout.as_ref().is_some_and(|l| {
                    !l.hide_values_row || !self.columns.is_empty()
                })))
            .max(1),
            self.row_slots().last().map_or(1, |&(column, _)| column + 1),
        )
    }
}

pub(super) fn aggregate(name: &str) -> Option<&'static str> {
    Some(match name {
        "sum" => "SUM",
        "count" => "COUNTA",
        "countNums" => "COUNT",
        "average" => "AVERAGE",
        "min" => "MIN",
        "max" => "MAX",
        "product" => "PRODUCT",
        "stdDev" => "STDEV.S",
        "stdDevp" => "STDEV.P",
        "var" => "VAR.S",
        "varp" => "VAR.P",
        _ => return None,
    })
}

// OOXML field flags, item types, and captions. Count is COUNTA; countNums is COUNT.
pub(super) const SUBTOTALS: [(&str, &str, &str, &str); 12] = [
    ("automatic", "defaultSubtotal", "default", "Total"),
    ("sum", "sumSubtotal", "sum", "Sum"),
    ("count", "countASubtotal", "countA", "Count"),
    ("average", "avgSubtotal", "avg", "Average"),
    ("max", "maxSubtotal", "max", "Max"),
    ("min", "minSubtotal", "min", "Min"),
    ("product", "productSubtotal", "product", "Product"),
    ("countNums", "countSubtotal", "count", "Count"),
    ("stdDev", "stdDevSubtotal", "stdDev", "StdDev"),
    ("stdDevp", "stdDevPSubtotal", "stdDevP", "StdDevp"),
    ("var", "varSubtotal", "var", "Var"),
    ("varp", "varPSubtotal", "varP", "Varp"),
];

impl Spreadsheet {
    pub(super) fn validate_pivots(&self, work: &mut usize) -> Result<(), String> {
        let mut names = BTreeSet::new();
        let mut anchors = BTreeSet::new();
        for (id, pivot) in &self.options.pivots {
            *work = work
                .checked_sub(id.len() + pivot.name.len() + 256)
                .ok_or("Pivot tables exceed limit")?;
            let [top, left, bottom, right] = pivot.source;
            if id.is_empty()
                || id.len() > 256
                || pivot.name.is_empty()
                || pivot.name.len() > 1024
                || !names.insert((pivot.sheet, super::case_fold::sheet_key(&pivot.name)))
                || pivot.sheet >= self.sheets.len()
                || pivot.source_sheet >= self.sheets.len()
                || match pivot.source_binding {
                    Some(PivotSource::Name(i)) => i >= self.options.names.len(),
                    Some(PivotSource::Table(i)) => i >= self.options.tables.len(),
                    _ => false,
                }
                || pivot.row >= 1_048_576
                || pivot.column >= 16_384
                || top >= bottom
                || left > right
                || bottom >= 1_048_576
                || right >= 16_384
                || !anchors.insert((pivot.sheet, pivot.row, pivot.column))
            {
                return Err("Invalid pivot table definition".into());
            }
            if pivot.data_axis.is_some_and(|axis| {
                axis.position
                    > if axis.rows {
                        pivot.rows.len()
                    } else {
                        pivot.columns.len()
                    }
            }) {
                return Err("Invalid pivot values position".into());
            }
            let mut grouped = BTreeSet::new();
            for group in &pivot.groupings {
                group.validate(self.options.date1904, work)?;
                if group.base >= 16_384 || pivot.source_binding.is_none() && group.base > right-left
                    || group.field >= 32_768 || !grouped.insert(group.field)
                    || if group.field < 16_384 { group.field != group.base || group.name.is_some() }
                       else { group.name.is_none() }
                { return Err("Invalid or duplicate pivot grouping field".into()); }
            }
            for group in &pivot.groupings {
                let mut seen=BTreeSet::new();
                let mut parent=group.parent;
                seen.insert(group.field);
                while let Some(field)=parent {
                    *work=work.checked_sub(64).ok_or("Pivot grouping exceeds limit")?;
                    let ancestor=pivot.groupings.iter().find(|g|g.field==field).ok_or("Missing parent pivot group")?;
                    if !seen.insert(field) || ancestor.base != group.base { return Err("Invalid pivot grouping parent".into()); }
                    parent=ancestor.parent;
                }
            }
            pivot.validate_calculated_items(work)?;
            for formula in &pivot.calculated_fields {
                formula.validate(work)?;
                if !grouped.insert(formula.field) { return Err("Duplicate derived pivot field".into()); }
            }
            let invalid_field=|field:usize| if field>=16_384 { !grouped.contains(&field) }
                else { pivot.source_binding.is_none() && field>right-left };
            for formula in &pivot.calculated_fields {
                if formula.bindings.values().flatten().any(|&f| invalid_field(f)) { return Err("Invalid calculated field dependency".into()); }
            }
            if pivot.rows.iter().chain(&pivot.columns).chain(pivot.filters.iter().map(|f| &f.field)).any(|field|pivot.calculated_fields.iter().any(|f|f.field==*field)) {
                return Err("Calculated fields belong in Values".into());
            }
            for captions in [&pivot.captions.fields, &pivot.captions.subtotals] {
                let mut caption_fields = BTreeSet::new();
                for (field, _) in captions {
                    *work = work.checked_sub(64).ok_or("Pivot captions exceed limit")?;
                    if invalid_field(*field)
                        || !caption_fields.insert(*field)
                    {
                        return Err("Invalid or duplicate pivot caption field".into());
                    }
                }
            }
            for caption in pivot
                .captions
                .fields
                .iter()
                .map(|(_, name)| name)
                .chain(pivot.captions.subtotals.iter().map(|(_, name)| name))
                .chain(pivot.captions.row_header.iter())
                .chain(pivot.captions.column_header.iter())
                .chain(pivot.captions.data.iter())
                .chain(pivot.captions.grand_total.iter())
                .chain(pivot.captions.error.iter())
                .chain(pivot.captions.measure_total.iter().flat_map(|(prefix, suffix)| [prefix, suffix]))
            {
                *work = work
                    .checked_sub(caption.len().saturating_add(64))
                    .ok_or("Pivot captions exceed limit")?;
                if caption.encode_utf16().count() > 32767
                    || caption.chars().any(|c| {
                        c < ' ' && !matches!(c, '\t' | '\n' | '\r')
                            || matches!(c, '\u{fffe}' | '\u{ffff}')
                    })
                {
                    return Err("Invalid pivot caption".into());
                }
            }
            if let Some(layout) = &pivot.layout {
                let mut seen = BTreeSet::new();
                for field in &layout.fields {
                    *work = work.checked_sub(128).ok_or("Pivot layout exceeds limit")?;
                    if !matches!(field.sort.as_str(), "manual" | "ascending" | "descending") {
                        return Err("Invalid pivot field sort order".into());
                    }
                    for item in field.items.iter() {
                        let value = field_item_value(item, work).ok_or("Pivot items exceed limit")?;
                        selected_key(&value, work).ok_or("Invalid pivot item or limit exceeded")?;
                    }
                    if field.value_sort.as_ref().is_some_and(|s| s.measure.is_some_and(|m| m >= pivot.values.len())) {
                        return Err("Invalid pivot sort measure".into());
                    }
                    if let Some(sort)=&field.value_sort {
                        let mut seen=BTreeSet::new();
                        for (field,item) in &sort.scope {
                            *work=work.checked_sub(128).ok_or("Pivot sort scope exceeds limit")?;
                            if field.is_some_and(|f| invalid_field(f) || !seen.insert(f)) {
                                return Err("Invalid or duplicate pivot sort scope field".into());
                            }
                            selected_key(item,work).ok_or("Invalid pivot sort scope item or limit exceeded")?;
                        }
                    }
                    if invalid_field(field.field)
                        || !seen.insert(field.field)
                    {
                        return Err("Invalid or duplicate pivot layout field".into());
                    }
                }
            }
            let mut fields = BTreeSet::new();
            for &field in pivot.rows.iter().chain(&pivot.columns) {
                *work = work.checked_sub(64).ok_or("Pivot fields exceed limit")?;
                if invalid_field(field)
                    || !fields.insert(field)
                {
                    return Err("Invalid or duplicate pivot field".into());
                }
            }
            fields.clear();
            for subtotal in &pivot.subtotals {
                *work = work
                    .checked_sub(128)
                    .ok_or("Pivot subtotals exceed limit")?;
                if !pivot.rows.contains(&subtotal.field) && !pivot.columns.contains(&subtotal.field)
                    || !fields.insert(subtotal.field)
                    || subtotal.aggregates.is_empty()
                    || subtotal.aggregates.len() > 11
                {
                    return Err("Invalid pivot subtotal field".into());
                }
                let mut aggregates = BTreeSet::new();
                for name in &subtotal.aggregates {
                    *work = work
                        .checked_sub(name.len() + 64)
                        .ok_or("Pivot subtotals exceed limit")?;
                    if !aggregates.insert(name)
                        || if name == "automatic" {
                            subtotal.aggregates.len() != 1
                        } else {
                            aggregate(name).is_none()
                        }
                    {
                        return Err("Invalid pivot subtotal aggregate".into());
                    }
                }
            }
            fields.clear();
            for collapsed in &pivot.collapsed {
                *work = work
                    .checked_sub(64)
                    .ok_or("Pivot collapsed items exceed limit")?;
                if invalid_field(collapsed.field)
                    || !fields.insert(collapsed.field)
                {
                    return Err("Invalid or duplicate collapsed pivot field".into());
                }
                for value in &collapsed.items {
                    selected_key(value, work)
                        .ok_or("Invalid collapsed pivot item or limit exceeded")?;
                }
            }
            fields.clear();
            for filter in &pivot.filters {
                *work = work.checked_sub(64).ok_or("Pivot filters exceed limit")?;
                if let Some(date) = &filter.date {
                    date.validate(work)?;
                }
                if let Some(label) = &filter.label {
                    label.validate(work)?;
                }
                if let Some(value) = &filter.value {
                    value.validate(work)?;
                    if value.measure.is_some_and(|m| m >= pivot.values.len()) {
                        return Err("Invalid pivot filter measure".into());
                    }
                }
                if invalid_field(filter.field)
                    || !fields.insert(filter.field)
                {
                    return Err("Invalid or duplicate pivot filter".into());
                }
            }
            for value in &pivot.values {
                if let Some(calculation) = &value.calculation {
                    *work = work
                        .checked_sub(calculation.kind.len() + 128)
                        .ok_or("Pivot calculation exceeds limit")?;
                    if !calculation.valid()
                        || calculation.base_field.is_some_and(|f| {
                            invalid_field(f)
                        })
                        || calculation.needs_item()
                            && calculation.base_field.is_some()
                            && calculation.base_item.is_none()
                    {
                        return Err("Invalid pivot calculation".into());
                    }
                    if let Some(PivotItem::Value(value)) = &calculation.base_item {
                        selected_key(value, work)
                            .ok_or("Invalid pivot base item or limit exceeded")?;
                    }
                }
                *work = work
                    .checked_sub(value.name.len() + value.aggregate.len() + 64)
                    .ok_or("Pivot values exceed limit")?;
                if invalid_field(value.field)
                    || value.name.is_empty()
                    || aggregate(&value.aggregate).is_none()
                {
                    return Err("Invalid pivot value field".into());
                }
            }
            if self.sheets[pivot.sheet]
                .cells
                .get(&(pivot.row, pivot.column))
                .is_some_and(|cell| {
                    cell.formula.is_some()
                        || cell
                            .value
                            .as_ref()
                            .is_some_and(|v| !matches!(v, Value::Empty))
                })
            {
                return Err("Pivot table would replace an existing cell".into());
            }
        }
        Ok(())
    }

    /// Show or hide a typed item's child groups without filtering source records.
    pub fn set_pivot_expanded(
        &mut self,
        id: &str,
        field: usize,
        value: Value<String>,
        expanded: bool,
        limit: usize,
    ) -> Result<(), String> {
        let mut work = limit;
        let key = selected_key(&value, &mut work).ok_or("Invalid pivot item or limit exceeded")?;
        let mut pivot = self
            .options
            .pivots
            .get(id)
            .ok_or("Unknown pivot table")?
            .clone();
        if !pivot.groupings.iter().any(|g|g.field==field)
            && (field >= 16_384 || pivot.source_binding.is_none() && field > pivot.source[3] - pivot.source[1])
        {
            return Err("Invalid pivot group field".into());
        }
        if let Some(collapsed) = pivot.collapsed.iter_mut().find(|c| c.field == field) {
            let mut retained = Vec::new();
            for item in &collapsed.items {
                let candidate = selected_key(item, &mut work).ok_or("Pivot items exceed limit")?;
                if candidate != key {
                    retained.push(item.clone());
                }
            }
            collapsed.items = retained;
            if !expanded {
                collapsed.items.push(value);
            }
        } else if !expanded {
            pivot.collapsed.push(PivotCollapsed {
                field,
                items: vec![value],
            });
        }
        pivot.collapsed.retain(|c| !c.items.is_empty());
        self.set_pivot(id, Some(pivot), work)
    }

    /// Replace one definition atomically. Output is recalculated, never authored.
    pub fn set_pivot(
        &mut self,
        id: &str,
        pivot: Option<PivotTable>,
        limit: usize,
    ) -> Result<(), String> {
        let previous = match pivot {
            Some(pivot) => self.options.pivots.insert(id.into(), pivot),
            None => self.options.pivots.remove(id),
        };
        let mut work = limit;
        let result = self.validate_pivots(&mut work).and_then(|()| {
            formulas::cache(&mut self.sheets, &self.options, None, work, true)
                .ok_or_else(|| "Pivot calculation exceeds its limit".to_owned())
        });
        match result {
            Ok(cache) => {
                self.spills = cache;
                Ok(())
            }
            Err(error) => {
                match previous {
                    Some(pivot) => {
                        self.options.pivots.insert(id.into(), pivot);
                    }
                    None => {
                        self.options.pivots.remove(id);
                    }
                }
                Err(error)
            }
        }
    }

    pub(super) fn edit_pivots(
        &mut self,
        edit: super::editor_structure::AxisEdit,
    ) -> Result<(), String> {
        let mut removed = Vec::new();
        for (id, pivot) in &mut self.options.pivots {
            let resolved = self
                .spills
                .pivot_sources
                .get(&(pivot.sheet, pivot.row, pivot.column))
                .copied();
            if pivot.source_binding.is_some()
                && let Some((sheet, area)) = resolved
            {
                pivot.source_sheet = sheet;
                pivot.source = area;
            }
            if pivot.sheet == edit.sheet {
                let [width, height] = self
                    .spills
                    .pivot_ranges
                    .get(&(pivot.sheet, pivot.row, pivot.column))
                    .copied()
                    .unwrap_or([1, 1]);
                let first = if edit.columns {
                    pivot.column
                } else {
                    pivot.row
                };
                let last = first + if edit.columns { width } else { height } - 1;
                if edit.delta < 0 && edit.start <= first && edit.start + edit.count() > last {
                    removed.push(id.clone());
                    continue;
                }
                let splits = if edit.delta > 0 {
                    edit.start > first && edit.start <= last
                } else {
                    edit.start <= last && edit.start + edit.count() > first
                };
                if splits {
                    return Err("Cannot change part of a pivot table".into());
                }
                if edit.point(last).is_none() {
                    return Err("Insertion would push a pivot table off the sheet".into());
                }
                let position = edit.point(first).ok_or("Pivot destination was deleted")?;
                if edit.columns {
                    pivot.column = position;
                } else {
                    pivot.row = position;
                }
            }
            if pivot.source_binding.is_some() && resolved.is_none() {
                continue;
            }
            if pivot.source_sheet == edit.sheet {
                let axis = usize::from(edit.columns);
                let before = pivot.source;
                let Some((first, last)) = edit.range(before[axis], before[axis + 2]) else {
                    if pivot.source_binding.is_some() {
                        continue;
                    }
                    return Err("Remove the pivot table before deleting its source".into());
                };
                if !edit.columns && (first >= last || edit.point(before[0]).is_none()) {
                    if pivot.source_binding.is_some() {
                        continue;
                    }
                    return Err("A pivot source needs its header and at least one data row".into());
                }
                pivot.source[axis] = first;
                pivot.source[axis + 2] = last;
                if edit.columns {
                    let deleted: BTreeSet<_> = pivot.groupings.iter().filter(|g|edit.point(before[1]+g.base).is_none()).map(|g|g.field).collect();
                    let field = |f| if f>=16_384 { (!deleted.contains(&f)).then_some(f) }
                        else { edit.point(before[1] + f).and_then(|c| c.checked_sub(first)) };
                    for formula in &mut pivot.calculated_fields { for binding in formula.bindings.values_mut() { *binding=binding.and_then(field); } }
                    pivot.groupings.retain_mut(|g| {
                        let Some(base)=field(g.base) else {return false};
                        let Some(target)=field(g.field) else {return false};
                        g.base=base;g.field=target;g.parent=g.parent.and_then(field);true
                    });
                    if let Some(axis) = &mut pivot.data_axis {
                        let fields = if axis.rows {
                            &pivot.rows
                        } else {
                            &pivot.columns
                        };
                        axis.position = fields[..axis.position]
                            .iter()
                            .filter(|&&f| field(f).is_some())
                            .count();
                    }
                    pivot.rows = pivot.rows.iter().filter_map(|&f| field(f)).collect();
                    pivot.columns = pivot.columns.iter().filter_map(|&f| field(f)).collect();
                    let mut measures = Vec::with_capacity(pivot.values.len());
                    let mut next_measure = 0;
                    pivot.values.retain_mut(|value| {
                        let mapped = field(value.field);
                        measures.push(mapped.map(|_| {
                            let index = next_measure;
                            next_measure += 1;
                            index
                        }));
                        if let Some(f) = mapped {
                            value.field = f;
                            if let Some(calculation) = &mut value.calculation {
                                calculation.base_field = calculation.base_field.and_then(field);
                                if calculation.base_field.is_none() {
                                    calculation.base_item = None;
                                }
                            }
                            true
                        } else {
                            false
                        }
                    });
                    pivot.filters.retain_mut(|filter| {
                        if let Some(f) = field(filter.field) {
                            filter.field = f;
                            if let Some(value) = &mut filter.value {
                                value.measure = value
                                    .measure
                                    .and_then(|m| measures.get(m).copied().flatten());
                            }
                            true
                        } else {
                            false
                        }
                    });
                    for captions in [&mut pivot.captions.fields, &mut pivot.captions.subtotals] {
                        captions.retain_mut(|(index, _)| {
                            if let Some(mapped) = field(*index) {
                                *index = mapped;
                                true
                            } else {
                                false
                            }
                        });
                    }
                    if let Some(layout) = &mut pivot.layout {
                        layout.fields.retain_mut(|item| {
                            if let Some(f) = field(item.field) {
                                item.field = f;
                                if let Some(sort) = &mut item.value_sort {
                                    sort.measure = sort.measure.and_then(|m| measures.get(m).copied().flatten());
                                    for (scope_field,_) in &mut sort.scope {*scope_field=scope_field.and_then(&field);}
                                }
                                true
                            } else {
                                false
                            }
                        });
                    }
                    pivot.collapsed.retain_mut(|item| {
                        if let Some(f) = field(item.field) {
                            item.field = f;
                            true
                        } else {
                            false
                        }
                    });
                    pivot.subtotals.retain_mut(|subtotal| {
                        if let Some(f) = field(subtotal.field) {
                            subtotal.field = f;
                            true
                        } else {
                            false
                        }
                    });
                }
            }
        }
        for id in removed {
            self.options.pivots.remove(&id);
        }
        Ok(())
    }

    pub(super) fn pivot_intersects(
        &self,
        sheet: usize,
        [row, column, width, height]: [usize; 4],
    ) -> bool {
        self.options.pivots.values().any(|pivot| {
            if pivot.sheet != sheet {
                return false;
            }
            let [w, h] = self
                .spills
                .pivot_ranges
                .get(&(sheet, pivot.row, pivot.column))
                .copied()
                .unwrap_or([1, 1]);
            row < pivot.row + h
                && pivot.row < row.saturating_add(height)
                && column < pivot.column + w
                && pivot.column < column.saturating_add(width)
        })
    }

    /// Current resolved source, including headers and excluding table totals.
    pub fn pivot_source_range(&self, id: &str) -> Option<(usize, [usize; 4])> {
        let pivot = self.options.pivots.get(id)?;
        self.spills
            .pivot_sources
            .get(&(pivot.sheet, pivot.row, pivot.column))
            .copied()
    }

    /// Expand/collapse controls only exist on visible labels of placed pivot results.
    pub fn pivot_group_at(
        &self,
        sheet: usize,
        row: usize,
        column: usize,
    ) -> Option<(&str, &PivotGroup)> {
        let group = self.spills.pivot_groups.get(&(sheet, row, column))?;
        Some((self.pivot_at(sheet, row, column)?.0, group))
    }

    pub fn pivot_at(&self, sheet: usize, row: usize, column: usize) -> Option<(&str, [usize; 4])> {
        self.options.pivots.iter().find_map(|(id, pivot)| {
            if pivot.sheet != sheet {
                return None;
            }
            let [width, height] = self
                .spills
                .pivot_ranges
                .get(&(sheet, pivot.row, pivot.column))
                .copied()
                .unwrap_or([1, 1]);
            (row >= pivot.row
                && row - pivot.row < height
                && column >= pivot.column
                && column - pivot.column < width)
                .then_some((id.as_str(), [pivot.row, pivot.column, width, height]))
        })
    }
}

fn filter_source(
    book: &Spreadsheet,
    sheet: usize,
    source: [usize; 4],
    field: usize,
) -> Result<(), String> {
    let [top, left, bottom, right] = source;
    if sheet >= book.sheets.len()
        || top >= bottom
        || left > right
        || bottom >= 1_048_576
        || right >= 16_384
        || field > right - left
    {
        return Err("Invalid pivot filter source".into());
    }
    Ok(())
}

impl Spreadsheet {
    /// Typed distinct source values, formatted labels, row counts and selection.
    /// Calculated categories and saved selections absent from the source have count 0.
    /// Pass the draft calculated items so unsaved categories participate too.
    /// Comparison and ordering are identical to pivot calculation.
    pub fn pivot_filter_values(
        &self,
        sheet: usize,
        source: [usize; 4],
        filter: &PivotFilter,
        grouping: Option<&super::PivotFieldGroup>,
        calculated_items: &[super::PivotCalculatedItem],
        limit: usize,
    ) -> Result<Vec<(Value<String>, String, usize, bool)>, String> {
        filter_source(self, sheet, source, grouping.map_or(filter.field,|g|g.base))?;
        let mut work = limit;
        if let Some(date) = &filter.date {
            date.validate(&mut work)?;
        }
        if let Some(label) = &filter.label {
            label.validate(&mut work)?;
        }
        if let Some(value) = &filter.value {
            value.validate(&mut work)?;
        }
        let column = source[1] + grouping.map_or(filter.field, |g| g.base);
        let rows = source_rows(
            self.sheets[sheet].cells.range((source[0] + 1, 0)..=(source[2], usize::MAX)).map(|(&p, _)| p)
                .chain(self.spills.values.range((sheet, source[0] + 1, 0)..=(sheet, source[2], usize::MAX))
                    .map(|(&( _, r, c), _)| (r, c))),
            [source[0], column, source[2], column], &mut work,
        ).ok_or("Pivot filter exceeds limit")?;
        let grouping=if let Some(group)=grouping {
            if group.field!=filter.field {return Err("Pivot grouping field does not match filter".into());}
            group.validate(self.options.date1904,&mut work)?;
            let mut bounds:Option<(f64,f64,bool)>=None;
            for &row in rows.keys() {
                work=work.checked_sub(64).ok_or("Pivot filter exceeds limit")?;
                if let Some(Value::Number(n))=self.cell(sheet,row,source[1]+group.base).and_then(|c|c.value.clone())
                    && group.eligible(n,self.options.date1904) {
                    bounds=Some(bounds.map_or((n,n,n.fract()==0.),|(min,max,integer)|(min.min(n),max.max(n),integer&&n.fract()==0.)));
                }
            }
            Some(group.resolve(bounds,self.options.date1904,&mut work).ok_or("Pivot grouping exceeds limit")?)
        } else {None};
        let mut selected = BTreeMap::new();
        for value in filter.selected.iter().flatten() {
            work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
            let key = selected_key(value, &mut work)
                .ok_or("Invalid pivot selection or limit exceeded")?;
            selected.insert(key, value);
        }
        let mut values = BTreeMap::new();
        let column = source[1] + grouping.as_ref().map_or(filter.field,|g|g.group.base);
        for (&row, &multiplicity) in &rows {
            work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
            let cell = self.cell(sheet, row, column);
            let value = cell
                .as_ref()
                .and_then(|c| c.value.as_ref())
                .unwrap_or(&Value::Empty);
            let grouped=match &grouping {Some(g)=>Some(g.value(value,&mut work).ok_or("Pivot grouping exceeds limit")?),None=>None};
            let value=grouped.as_ref().map_or(value,|(_,v)|v);
            let selected_key=selected_key(value,&mut work).ok_or("Invalid pivot value or limit exceeded")?;
            let key=grouped.as_ref().map_or_else(||selected_key.clone(),|(k,_)|k.clone());
            let included = filter.selected.is_none() || selected.contains_key(&selected_key);
            if let Some((_, _, count, _)) = values.get_mut(&key) {
                *count += multiplicity;
            } else {
                let label = if matches!(value, Value::Empty) {
                    "(blank)".into()
                } else if grouping.is_some() && let Value::Text(s) | Value::Error(s)=value {s.clone()}
                else if grouping.is_some() && let Value::Bool(b)=value { if *b { "TRUE" } else { "FALSE" }.into() }
                else if grouping.is_some() && let Value::Number(n)=value
                    && !matches!(cell.as_ref().and_then(|c| c.value.as_ref()),Some(Value::Number(raw)) if raw==n)
                { super::number_format::number(*n,false) }
                else {
                    super::csv::cell_text(
                        cell.as_deref().ok_or("Missing pivot value")?,
                        None,
                        self.options.date1904,
                        super::number_format::Mode::ExcelDisplay,
                        &mut work,
                    )
                    .map(|(label, _)| label)
                    .ok_or("Pivot filter formatting exceeds limit")?
                };
                work = work
                    .checked_sub(label.len().saturating_mul(2))
                    .ok_or("Pivot filter exceeds limit")?;
                values.insert(key, (value.clone(), label, multiplicity, included));
            }
        }
        for (field, value, saved) in calculated_items.iter().map(|item| (item.field, &item.item, false))
            .chain(selected.values().map(|value| (filter.field, *value, true)))
        {
            work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
            if field != filter.field { continue; }
            let key = selected_key(value, &mut work).ok_or("Invalid pivot value or limit exceeded")?;
            let included = saved || filter.selected.is_none() || selected.contains_key(&key);
            let key=match &grouping {Some(g)=>g.selected_key(value,&mut work).ok_or("Pivot grouping exceeds limit")?,None=>key};
            if let std::collections::btree_map::Entry::Vacant(entry) = values.entry(key) {
                let label = match value {
                    Value::Empty => "(blank)".into(),
                    Value::Image(image) => image.alt_text.clone(),
                    Value::Text(s) | Value::Error(s) => s.clone(),
                    Value::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
                    Value::Number(n) => super::number_format::number(*n, false),
                };
                work = work
                    .checked_sub(label.len().saturating_mul(2))
                    .ok_or("Pivot filter exceeds limit")?;
                entry.insert((value.clone(), label, 0, included));
            }
        }
        Ok(values.into_values().collect())
    }

    /// Resolve checklist edits as one batch, leaving the workbook unchanged.
    /// None retains all current and future values; explicit selections retain
    /// their absent items. Repeated edits use the last decision for each typed key.
    pub fn pivot_filter_selection(
        &self,
        sheet: usize,
        source: [usize; 4],
        filter: &PivotFilter,
        changes: &[(Value<String>, bool)],
        grouping: Option<&super::PivotFieldGroup>,
        calculated_items: &[super::PivotCalculatedItem],
        limit: usize,
    ) -> Result<PivotFilter, String> {
        filter_source(self, sheet, source, grouping.map_or(filter.field,|g|g.base))?;
        let mut work = limit / 2;
        if let Some(group)=grouping {
            group.validate(self.options.date1904,&mut work)?;
            if group.field!=filter.field {return Err("Pivot grouping field does not match filter".into());}
        }
        if let Some(date) = &filter.date {
            date.validate(&mut work)?;
        }
        if let Some(label) = &filter.label {
            label.validate(&mut work)?;
        }
        if let Some(value) = &filter.value {
            value.validate(&mut work)?;
        }
        let mut edits = BTreeMap::new();
        for (value, included) in changes {
            work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
            edits.insert(
                selected_key(value, &mut work)
                    .ok_or("Invalid pivot selection or limit exceeded")?,
                (value, *included),
            );
        }
        if filter.selected.is_none() && edits.values().all(|(_, included)| *included) {
            return Ok(filter.clone());
        }
        let mut selected = BTreeMap::new();
        if let Some(values) = &filter.selected {
            for value in values {
                work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
                selected.insert(
                    selected_key(value, &mut work)
                        .ok_or("Invalid pivot selection or limit exceeded")?,
                    value.clone(),
                );
            }
        } else {
            for (value, _, _, _) in self.pivot_filter_values(sheet, source, filter, grouping, calculated_items, limit / 2)? {
                work = work.checked_sub(128).ok_or("Pivot filter exceeds limit")?;
                selected.insert(
                    selected_key(&value, &mut work).ok_or("Pivot filter exceeds limit")?,
                    value,
                );
            }
        }
        for (key, (value, included)) in edits {
            if included {
                selected.insert(key, value.clone());
            } else {
                selected.remove(&key);
            }
        }
        Ok(PivotFilter {
            date: filter.date.clone(),
            field: filter.field,
            selected: Some(selected.into_values().collect()),
            label: filter.label.clone(),
            value: filter.value.clone(),
        })
    }
}
