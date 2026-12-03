//! SpreadsheetML 18.3.1.19 / 18.10.1.69: typed pivot formatting selections.
//! Display-item indexes are resolved through the authored cache, never through
//! worksheet captions. Positional and measure indexes retain their own meaning.
use super::super::Value;
use super::*;
use refresh::{field_id, truth};

#[derive(Clone, Debug, PartialEq)]
pub enum PivotAreaItem {
    Value(Value<String>),
    Index(usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct PivotAreaReference {
    pub field: u32,
    pub selected: bool,
    pub by_position: bool,
    pub relative: bool,
    pub subtotals: Vec<String>,
    pub items: Vec<PivotAreaItem>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PivotArea {
    pub kind: String,
    pub field: Option<u32>,
    pub data_only: bool,
    pub label_only: bool,
    pub grand_row: bool,
    pub grand_column: bool,
    pub outline: bool,
    pub collapsed_levels_are_subtotals: bool,
    pub axis: Option<String>,
    pub field_position: Option<usize>,
    pub offset: Option<[usize; 4]>,
    pub references: Vec<PivotAreaReference>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PivotConditionalScope {
    pub priority: usize,
    pub scope: String,
    pub rule_type: String,
    pub areas: Vec<PivotArea>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PivotFormatScope {
    pub dxf_id: Option<u32>,
    pub action: String,
    pub area: PivotArea,
}

// A missing selection means "all" in several consumers. Never silently treat
// a foreign or repeated selection container as if it were absent.
fn unique_child<'a>(parent: &'a Element, name: &str) -> Result<Option<&'a Element>, String> {
    let mut found = None;
    for child in children(parent).filter(|child| local(child) == name) {
        if found.is_some() || child.namespace != parent.namespace {
            return Err(INVALID.into());
        }
        found = Some(child);
    }
    Ok(found)
}

fn count(e: &Element, length: usize) -> Result<(), String> {
    if attr(e, "count").is_some() && id(e, "count")? as usize != length {
        return Err("Invalid pivot area item count".into());
    }
    Ok(())
}

fn area(
    source: &Element,
    cache: &Element,
    area: &Element,
    date1904: bool,
    work: &mut usize,
) -> Result<PivotArea, String> {
    *work = work.checked_sub(512).ok_or(LIMIT)?;
    let cache_index = truth(area, "cacheIndex", false)?;
    let mut references = Vec::new();
    if let Some(list) = unique_child(area, "references")? {
        for reference in children(list) {
            if local(reference) == "extLst" && reference.namespace == list.namespace {
                continue;
            }
            if local(reference) != "reference" || reference.namespace != list.namespace {
                return Err(INVALID.into());
            }
            *work = work.checked_sub(256).ok_or(LIMIT)?;
            let field = field_id(reference)?;
            let by_position = truth(reference, "byPosition", false)?;
            let mut subtotals = Vec::new();
            for (attribute, aggregate) in [
                ("defaultSubtotal", "automatic"),
                ("sumSubtotal", "sum"),
                ("countASubtotal", "counta"),
                ("avgSubtotal", "average"),
                ("maxSubtotal", "max"),
                ("minSubtotal", "min"),
                ("productSubtotal", "product"),
                ("countSubtotal", "count"),
                ("stdDevSubtotal", "stdev"),
                ("stdDevPSubtotal", "stdevp"),
                ("varSubtotal", "var"),
                ("varPSubtotal", "varp"),
            ] {
                if truth(reference, attribute, false)? {
                    subtotals.push(aggregate.into());
                }
            }
            let mut items = Vec::new();
            for item in children(reference) {
                if local(item) == "extLst" && item.namespace == reference.namespace {
                    continue;
                }
                if local(item) != "x" || item.namespace != reference.namespace {
                    return Err(INVALID.into());
                }
                *work = work.checked_sub(128).ok_or(LIMIT)?;
                let index = id(item, "v")?;
                items.push(if by_position || field == u32::MAX - 1 {
                    PivotAreaItem::Index(index as usize)
                } else {
                    let value = refresh::item(source, cache, field, index, cache_index)?;
                    *work = work
                        .checked_sub(attr(&value, "v").map_or(0, str::len).saturating_mul(4))
                        .ok_or(LIMIT)?;
                    PivotAreaItem::Value(super::super::xlsx_import::pivot::shared_value(
                        &value, date1904,
                    )?)
                });
            }
            count(reference, items.len())?;
            references.push(PivotAreaReference {
                field,
                by_position,
                selected: truth(reference, "selected", true)?,
                relative: truth(reference, "relative", false)?,
                subtotals,
                items,
            });
        }
        count(list, references.len())?;
    }
    let offset = if let Some(offset) = attr(area, "offset") {
        *work = work
            .checked_sub(offset.len().saturating_mul(32).saturating_add(128))
            .ok_or(LIMIT)?;
        if !offset
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'$' | b':'))
        {
            return Err(INVALID.into());
        }
        let ranges = super::super::parse_cell_ranges(offset, &["Pivot".into()], 0, *work)?;
        if ranges.len() != 1 {
            return Err(INVALID.into());
        }
        Some(ranges[0])
    } else {
        None
    };
    Ok(PivotArea {
        kind: attr(area, "type").unwrap_or("normal").into(),
        field: attr(area, "field").map(|_| field_id(area)).transpose()?,
        data_only: truth(area, "dataOnly", true)?,
        label_only: truth(area, "labelOnly", false)?,
        grand_row: truth(area, "grandRow", false)?,
        grand_column: truth(area, "grandCol", false)?,
        outline: truth(area, "outline", true)?,
        collapsed_levels_are_subtotals: truth(area, "collapsedLevelsAreSubtotals", false)?,
        axis: attr(area, "axis").map(str::to_owned),
        field_position: attr(area, "fieldPosition")
            .map(|_| id(area, "fieldPosition").map(|i| i as usize))
            .transpose()?,
        offset,
        references,
    })
}

/// Decode independent area selectors without changing saved worksheet ranges.
/// Cache dates use the workbook's date system; ordinary and measure indexes
/// are deliberately distinct. Malformed input and budget exhaustion fail as a
/// whole, without returning a partially widened selection.
pub fn parse_pivot_conditional_scopes(
    definition: &[u8],
    cache: &[u8],
    date1904: bool,
    limit: usize,
) -> Result<Vec<PivotConditionalScope>, String> {
    let mut work = limit;
    let source = read(definition, "pivotTableDefinition", &mut work)?;
    let Some(formats) = unique_child(&source, "conditionalFormats")? else {
        return Ok(Vec::new());
    };
    let cache = read(cache, "pivotCacheDefinition", &mut work)?;
    let mut result = Vec::new();
    for format in children(formats) {
        if local(format) != "conditionalFormat" || format.namespace != formats.namespace {
            return Err(INVALID.into());
        }
        work = work.checked_sub(256).ok_or(LIMIT)?;
        let priority = id(format, "priority")? as usize;
        if priority == 0 {
            return Err(INVALID.into());
        }
        let list = unique_child(format, "pivotAreas")?.ok_or(INVALID)?;
        let mut areas = Vec::new();
        for node in children(list) {
            if local(node) != "pivotArea" || node.namespace != list.namespace {
                return Err(INVALID.into());
            }
            areas.push(area(&source, &cache, node, date1904, &mut work)?);
        }
        count(list, areas.len())?;
        result.push(PivotConditionalScope {
            priority,
            scope: attr(format, "scope").unwrap_or("selection").into(),
            rule_type: attr(format, "type").unwrap_or("none").into(),
            areas,
        });
    }
    count(formats, result.len())?;
    Ok(result)
}

/// Decode ordinary pivot formats in their authored order. Style IDs refer to
/// the workbook's differential table; a missing ID remains absent. Non-format
/// actions retain their meaning instead of becoming unconditional cell styles.
/// Uses the same typed area and cache resolution as conditional pivot rules.
pub fn parse_pivot_format_scopes(
    definition: &[u8],
    cache: &[u8],
    date1904: bool,
    limit: usize,
) -> Result<Vec<PivotFormatScope>, String> {
    let mut work = limit;
    let source = read(definition, "pivotTableDefinition", &mut work)?;
    let Some(formats) = unique_child(&source, "formats")? else {
        return Ok(Vec::new());
    };
    let cache = read(cache, "pivotCacheDefinition", &mut work)?;
    let mut result = Vec::new();
    for format in children(formats) {
        if local(format) != "format" || format.namespace != formats.namespace {
            return Err(INVALID.into());
        }
        work = work.checked_sub(256).ok_or(LIMIT)?;
        let action = attr(format, "action").unwrap_or("formatting");
        if !matches!(action, "formatting" | "drill" | "formula" | "blank") {
            return Err(INVALID.into());
        }
        if children(format).any(|child| {
            !matches!(local(child), "pivotArea" | "extLst") || child.namespace != format.namespace
        }) {
            return Err(INVALID.into());
        }
        let node = unique_child(format, "pivotArea")?.ok_or(INVALID)?;
        result.push(PivotFormatScope {
            dxf_id: attr(format, "dxfId")
                .map(|_| id(format, "dxfId"))
                .transpose()?,
            action: action.into(),
            area: area(&source, &cache, node, date1904, &mut work)?,
        });
    }
    count(formats, result.len())?;
    Ok(result)
}
