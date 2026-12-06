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
    /// Inclusive zero-based rectangles, preserving independent source rules.
    pub ranges: Vec<[usize; 4]>,
    pub flags: BTreeMap<String, bool>,
}
impl IgnoredError {
    pub(super) fn valid(&self) -> bool {
        !self.ranges.is_empty()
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
        let rule = IgnoredError { ranges, flags };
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
impl Spreadsheet {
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
