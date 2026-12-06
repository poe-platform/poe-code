//! Excel error-checking exceptions, attached to editable worksheet ranges.
use super::{Spreadsheet, xml_attribute as attr, xml_elements as elements};
use crate::commands::structured::{xlsx_idx_to_col_ref, xml};
use std::{collections::BTreeMap, fmt::Write};

const FLAGS: &[&str] = &[
    "calculatedColumn",
    "emptyCellReference",
    "evalError",
    "formula",
    "formulaRange",
    "listDataValidation",
    "numberStoredAsText",
    "twoDigitTextYear",
    "unlockedFormula",
];

#[derive(Clone)]
pub struct IgnoredError {
    /// Host identity for independent collaborative rule edits; not written to Excel.
    pub uid: Option<String>,
    /// Inclusive zero-based rectangles, preserving independent source rules.
    pub ranges: Vec<[usize; 4]>,
    pub flags: BTreeMap<String, bool>,
}
impl IgnoredError {
    pub(super) fn valid(&self) -> bool {
        self.uid
            .as_ref()
            .is_none_or(|id| !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control))
            && !self.ranges.is_empty()
            && self
                .ranges
                .iter()
                .all(|&[r, c, b, d]| r <= b && c <= d && b < 1_048_576 && d < 16_384)
            && self.flags.keys().all(|k| FLAGS.contains(&k.as_str()))
    }
    pub fn suppresses(&self, flag: &str, row: usize, column: usize) -> bool {
        self.flags.get(flag) == Some(&true)
            && self
                .ranges
                .iter()
                .any(|&[r, c, b, d]| (r..=b).contains(&row) && (c..=d).contains(&column))
    }
}
pub(super) fn read(nodes: &[xml::Node], work: &mut usize) -> Result<Vec<IgnoredError>, String> {
    let mut rules = Vec::new();
    for el in elements(nodes, "ignoredError") {
        let reference = attr(el, "sqref").ok_or("Missing ignored-error range")?;
        *work = work
            .checked_sub(reference.len().saturating_mul(32).saturating_add(1024))
            .ok_or("Ignored errors exceed their limit")?;
        let mut ranges = Vec::new();
        for source in reference.split_whitespace() {
            let (a, b) = source.split_once(':').unwrap_or((source, source));
            let (r, c) = super::coordinate(a).ok_or("Invalid ignored-error range")?;
            let (b, d) = super::coordinate(b).ok_or("Invalid ignored-error range")?;
            ranges.push([r, c, b, d]);
        }
        let mut flags = BTreeMap::new();
        for &name in FLAGS {
            if let Some(value) = attr(el, name) {
                flags.insert(
                    name.into(),
                    match value {
                        "1" | "true" => true,
                        "0" | "false" => false,
                        _ => return Err("Invalid ignored-error flag".into()),
                    },
                );
            }
        }
        let rule = IgnoredError {
            uid: None,
            ranges,
            flags,
        };
        if !rule.valid() {
            return Err("Invalid ignored-error rule".into());
        }
        rules.push(rule);
    }
    Ok(rules)
}
pub(super) fn write(rules: &[IgnoredError], work: &mut usize) -> Option<String> {
    if rules.is_empty() {
        return Some(String::new());
    }
    let mut xml = String::from("<ignoredErrors>");
    *work = work.checked_sub(31)?;
    for rule in rules {
        if !rule.valid() {
            return None;
        }
        *work = work.checked_sub(rule.ranges.len().checked_mul(32)?.checked_add(1024)?)?;
        xml.push_str("<ignoredError");
        for (name, value) in &rule.flags {
            write!(xml, " {name}=\"{}\"", u8::from(*value)).ok()?;
        }
        xml.push_str(" sqref=\"");
        for (i, &[r, c, b, d]) in rule.ranges.iter().enumerate() {
            if i > 0 {
                xml.push(' ');
            }
            write!(xml, "{}{}", xlsx_idx_to_col_ref(c), r + 1).ok()?;
            if (r, c) != (b, d) {
                write!(xml, ":{}{}", xlsx_idx_to_col_ref(d), b + 1).ok()?;
            }
        }
        xml.push_str("\"/>");
    }
    xml.push_str("</ignoredErrors>");
    Some(xml)
}
fn outside(
    areas: Vec<[usize; 4]>,
    cut: [usize; 4],
    work: &mut usize,
) -> Result<Vec<[usize; 4]>, String> {
    let mut result = Vec::new();
    for [r, c, b, d] in areas {
        *work = work
            .checked_sub(160)
            .ok_or("Ignored-error editing exceeds its limit")?;
        let [top, left, bottom, right] =
            [r.max(cut[0]), c.max(cut[1]), b.min(cut[2]), d.min(cut[3])];
        if top > bottom || left > right {
            result.push([r, c, b, d]);
            continue;
        }
        if r < top {
            result.push([r, c, top - 1, d]);
        }
        if bottom < b {
            result.push([bottom + 1, c, b, d]);
        }
        if c < left {
            result.push([top, c, bottom, left - 1]);
        }
        if right < d {
            result.push([top, right + 1, bottom, d]);
        }
    }
    Ok(result)
}

impl Spreadsheet {
    /// Change one background-checking flag over sparse inclusive ranges.
    /// Other flags and all cells are untouched; invalid or over-budget edits are atomic.
    pub fn set_error_checking(
        &mut self,
        sheet: usize,
        flag: &str,
        ranges: &[[usize; 4]],
        ignored: bool,
        limit: usize,
    ) -> Result<bool, String> {
        if !FLAGS.contains(&flag)
            || ranges
                .iter()
                .any(|&[r, c, b, d]| r > b || c > d || b >= 1_048_576 || d >= 16_384)
        {
            return Err("Invalid error-checking flag or range".into());
        }
        let source = self.sheets.get(sheet).ok_or("Unknown worksheet")?;
        if source.chart_sheet.is_some() {
            return Err("Error checking requires a cell worksheet".into());
        }
        let mut work = limit
            .checked_sub(ranges.len().saturating_mul(32))
            .ok_or("Ignored-error editing exceeds its limit")?;
        if ranges.is_empty() {
            return Ok(false);
        }
        let rules = source.ignored_errors.as_deref().unwrap_or_default();
        for rule in rules {
            work = work
                .checked_sub(rule.ranges.len().saturating_mul(32).saturating_add(1024))
                .ok_or("Ignored-error editing exceeds its limit")?;
        }
        let mut next = Vec::new();
        let mut changed = false;
        if ignored {
            let mut remaining = ranges.to_vec();
            for rule in rules.iter().filter(|r| r.flags.get(flag) == Some(&true)) {
                for &area in &rule.ranges {
                    remaining = outside(remaining, area, &mut work)?;
                }
            }
            if remaining.is_empty() {
                return Ok(false);
            }
            work.checked_sub(remaining.len().saturating_mul(32).saturating_add(1024))
                .ok_or("Ignored-error editing exceeds its limit")?;
            next.extend_from_slice(rules);
            next.push(IgnoredError {
                uid: None,
                ranges: remaining,
                flags: BTreeMap::from([(flag.into(), true)]),
            });
            changed = true;
        } else {
            for rule in rules {
                if rule.flags.get(flag) != Some(&true) {
                    next.push(rule.clone());
                    continue;
                }
                let mut remaining = rule.ranges.clone();
                for &area in ranges {
                    remaining = outside(remaining, area, &mut work)?;
                }
                if remaining == rule.ranges {
                    next.push(rule.clone());
                    continue;
                }
                changed = true;
                let mut other = rule.clone();
                other.flags.remove(flag);
                if !other.flags.is_empty() {
                    if !remaining.is_empty() {
                        other.uid = None;
                    }
                    next.push(other);
                }
                if !remaining.is_empty() {
                    let mut numeric = rule.clone();
                    numeric.ranges = remaining;
                    numeric.flags = BTreeMap::from([(flag.into(), true)]);
                    next.push(numeric);
                }
            }
        }
        if changed {
            self.sheets[sheet].ignored_errors = Some(next);
        }
        Ok(changed)
    }

    /// Recover exceptions from older JSON while its original Excel package still matches.
    pub fn migrate_xlsx_ignored_errors(&mut self, limit: usize) -> Result<(), String> {
        if !self.sheets.iter().any(|s| s.ignored_errors.is_none()) || !self.has_unchanged_xlsx() {
            return Ok(());
        }
        let bytes = self.source_package.as_ref().unwrap().write(limit)?;
        let (sheets, _) = super::xlsx_import::workbook(&bytes, limit)?;
        if sheets.len() != self.sheets.len()
            || sheets
                .iter()
                .zip(&self.sheets)
                .any(|(a, b)| a.name != b.name)
        {
            return Err("Legacy XLSX ignored-error sheets do not match".into());
        }
        for (sheet, source) in self.sheets.iter_mut().zip(sheets) {
            if sheet.ignored_errors.is_none() {
                sheet.ignored_errors = source.ignored_errors;
            }
        }
        let hash = self.projection_hash();
        std::sync::Arc::make_mut(self.source_package.as_mut().unwrap()).projection = Some(hash);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const LIMIT: usize = 64 * 1024 * 1024;
    #[test]
    fn old_json_recovers_source_rules_once_without_resurrecting_deleted_rules() {
        let mut book = Spreadsheet::new();
        book.sheets[0].ignored_errors = Some(vec![IgnoredError {
            uid: None,
            ranges: vec![[1, 1, 3, 3]],
            flags: BTreeMap::from([("numberStoredAsText".into(), true)]),
        }]);
        let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        book.sheets[0].ignored_errors = None;
        let hash = book.projection_hash();
        std::sync::Arc::make_mut(book.source_package.as_mut().unwrap()).projection = Some(hash);
        let mut restored = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert!(
            restored.sheets[0].ignored_errors.as_ref().unwrap()[0].suppresses(
                "numberStoredAsText",
                1,
                1
            )
        );
        restored.edit_axis(0, false, 1, -3, LIMIT).unwrap();
        let restored = Spreadsheet::from_json(&restored.to_json(), LIMIT).unwrap();
        assert!(
            restored.sheets[0]
                .ignored_errors
                .as_ref()
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn rule_parsing_and_writing_respect_work_limits() {
        let rules = vec![IgnoredError {
            uid: None,
            ranges: vec![[0, 0, 0, 0]],
            flags: BTreeMap::new(),
        }];
        assert!(write(&rules, &mut 1024).is_none());
        assert!(write(&rules, &mut 2048).is_some());
        let nodes = xml::parse(
            r#"<ignoredErrors><ignoredError sqref="A1"/></ignoredErrors>"#,
            None,
            None,
        )
        .unwrap()
        .nodes;
        assert!(read(&nodes, &mut 1024).is_err());
        assert!(read(&nodes, &mut 2048).is_ok());
    }
}
