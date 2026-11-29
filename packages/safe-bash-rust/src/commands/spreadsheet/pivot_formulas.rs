//! Calculated pivot fields share the derived-field IDs used by grouping.
use super::{case_fold::sheet_key, formulas};
use std::collections::BTreeMap;

#[derive(Clone)]
pub struct PivotCalculatedField {
    pub field: usize,
    pub name: String,
    pub formula: String,
    /// Formula tokens bind to source identities. Deleted fields stay missing.
    pub bindings: BTreeMap<String, Option<usize>>,
}

impl PivotCalculatedField {
    pub fn new(
        field: usize,
        name: String,
        formula: String,
        fields: &[(usize, String)],
        work: &mut usize,
    ) -> Result<Self, String> {
        *work = work
            .checked_sub(name.len().saturating_mul(4).saturating_add(128))
            .ok_or("Pivot formula exceeds limit")?;
        let folded_name = sheet_key(&name);
        let mut bindings = BTreeMap::new();
        for (id, label) in fields {
            *work = work
                .checked_sub(label.len().saturating_mul(4).saturating_add(128))
                .ok_or("Pivot formula exceeds limit")?;
            let key = sheet_key(label);
            if *id != field && folded_name == key {
                return Err("Duplicate pivot field name".into());
            }
            if bindings.insert(key, Some(*id)).is_some() {
                return Err("Duplicate pivot field name".into());
            }
        }
        bindings.insert(folded_name, Some(field));
        let compiled = formulas::compile_pivot_formula(&formula, &bindings, work)?;
        bindings.retain(|_, value| value.is_some_and(|field| compiled.fields.contains(&field)));
        let result = Self {
            field,
            name,
            formula,
            bindings,
        };
        result.validate(work)?;
        Ok(result)
    }

    pub(super) fn validate(&self, work: &mut usize) -> Result<(), String> {
        *work = work
            .checked_sub(self.name.len().saturating_mul(4).saturating_add(256))
            .ok_or("Pivot formula exceeds limit")?;
        if !(16_384..32_768).contains(&self.field)
            || self.name.trim().is_empty()
            || self.name.encode_utf16().count() > 32767
            || self.name.chars().any(|c| {
                c < ' ' && !matches!(c, '\t' | '\n' | '\r') || matches!(c, '\u{fffe}' | '\u{ffff}')
            })
        {
            return Err("Invalid calculated field name or identity".into());
        }
        for (name, field) in &self.bindings {
            *work = work
                .checked_sub(name.len().saturating_mul(4).saturating_add(128))
                .ok_or("Pivot formula exceeds limit")?;
            if name != &sheet_key(name) || field.is_some_and(|f| f >= 32_768) {
                return Err("Invalid calculated field binding".into());
            }
        }
        formulas::compile_pivot_formula(&self.formula, &self.bindings, work)?;
        Ok(())
    }

    /// Render bound references using current field names for Excel or editing.
    /// Strings and function names stay untouched; deleted fields become #REF!.
    pub fn exported_formula(
        &self,
        fields: &BTreeMap<usize, String>,
        work: &mut usize,
    ) -> Option<String> {
        let compiled = formulas::compile_pivot_formula(&self.formula, &self.bindings, work).ok()?;
        *work = work.checked_sub(self.formula.len().checked_mul(2)?)?;
        let mut formula = self.formula.clone();
        for (start, length, field) in compiled.tokens.into_iter().rev() {
            let token = &self.formula[start..start + length];
            let decoded_name = if token.starts_with('\'') {
                token
                    .strip_prefix('\'')?
                    .strip_suffix('\'')?
                    .replace("''", "'")
            } else {
                token.to_owned()
            };
            let replacement = if let Some(name) = field.and_then(|f| fields.get(&f)) {
                if name == &decoded_name {
                    continue;
                }
                *work = work.checked_sub(name.len().checked_mul(4)?.checked_add(4)?)?;
                format!("'{}'", name.replace('\'', "''"))
            } else if self.bindings.contains_key(&sheet_key(&decoded_name)) {
                "#REF!".into()
            } else {
                "#NAME?".into()
            };
            formula.replace_range(start..start + length, &replacement);
        }
        Some(
            formula
                .trim_start()
                .strip_prefix('=')
                .unwrap_or(formula.trim_start())
                .to_owned(),
        )
    }
}
