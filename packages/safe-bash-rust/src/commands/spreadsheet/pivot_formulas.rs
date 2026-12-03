//! Calculated pivot fields share the derived-field IDs used by grouping.
use super::{case_fold::sheet_key, formulas};
use std::collections::BTreeMap;

/// A formula-defined category. References in `formula` are item names within
/// `field`, or bracketed one-based positions / signed sibling offsets. References
/// are independent of the current source header. Order controls precedence
/// where calculated categories on different axes intersect.
#[derive(Clone)]
pub struct PivotCalculatedItem {
    pub field: usize,
    pub item: super::Value<String>,
    pub formula: String,
    /// Intersect selections on other axis fields. An empty selection matches
    /// every item; a missing field retains a deleted binding as a broken scope.
    pub scope: Vec<(Option<usize>, Vec<super::Value<String>>)>,
}

impl PivotCalculatedItem {
    /// Raw item name for a formula token; number formatting is not an identity.
    pub fn reference_name(value: &super::Value<String>) -> String {
        match value {
            super::Value::Number(n) => formulas::pivot_item_number(*n, 20),
            super::Value::Bool(true) => "TRUE".into(),
            super::Value::Bool(false) => "FALSE".into(),
            super::Value::Text(s) | super::Value::Error(s) => s.clone(),
            super::Value::Empty => "(blank)".into(),
            super::Value::Image(image) => image.alt_text.clone(),
        }
    }

    pub fn new(
        field: usize,
        item: super::Value<String>,
        formula: &str,
        field_name: &str,
        work: &mut usize,
    ) -> Result<Self, String> {
        let formula = formulas::unqualify_pivot_item(formula, field_name, work)?;
        let result = Self { field, item, formula, scope: Vec::new() };
        result.validate(work)?;
        Ok(result)
    }

    /// Qualify positional references with the current source header for Excel.
    pub fn exported_formula(&self, field_name: &str, work: &mut usize) -> Option<String> {
        let compiled = formulas::compile_pivot_item(&self.formula, work).ok()?;
        *work = work.checked_sub(self.formula.len().checked_add(field_name.len().checked_mul(4)?)?)?;
        let field = format!("'{}'", field_name.replace('\'', "''"));
        let mut formula = self.formula.clone();
        for (start, _, binding) in compiled.ast.tokens.into_iter().rev() {
            if binding.is_some_and(|i| !matches!(compiled.references[i], formulas::PivotItemReference::Name(_))) {
                *work = work.checked_sub(formula.len().checked_add(field.len())?)?;
                formula.insert_str(start, &field);
            }
        }
        Some(formula.trim_start().strip_prefix('=').unwrap_or(formula.trim_start()).to_owned())
    }

    /// Compare typed identities with the same collation used by pivot groups.
    pub fn matches_item(&self, value: &super::Value<String>, work: &mut usize) -> Result<bool, String> {
        let original = super::pivot::selected_key(&self.item, work).ok_or("Pivot items exceed limit")?;
        let candidate = super::pivot::selected_key(value, work).ok_or("Pivot items exceed limit")?;
        Ok(original == candidate)
    }

    fn validate(&self, work: &mut usize) -> Result<(), String> {
        if matches!(self.item, super::Value::Error(_) | super::Value::Image(_)) { return Err("Invalid calculated pivot item".into()); }
        super::pivot::selected_key(&self.item, work).ok_or("Invalid calculated pivot item or limit exceeded")?;
        if let super::Value::Text(s) = &self.item {
            if s.is_empty() || s.encode_utf16().count() > 32767
                || s.chars().any(|c| c < ' ' && !matches!(c, '\t' | '\n' | '\r') || matches!(c, '\u{fffe}' | '\u{ffff}'))
            { return Err("Invalid calculated pivot item name".into()); }
        }
        formulas::compile_pivot_item(&self.formula, work)?;
        Ok(())
    }

    /// Rewrite named AST references, preserving strings and function tokens.
    /// Deleted items become explicit errors so a new item cannot capture them.
    pub fn rename_reference(&mut self, previous: &str, replacement: Option<&str>, work: &mut usize) -> Result<(), String> {
        let compiled = formulas::compile_pivot_item(&self.formula, work)?;
        let previous = super::collation::key(previous, false, work).ok_or("Pivot formula exceeds limit")?;
        let mut matching = std::collections::BTreeSet::new();
        for (index, reference) in compiled.references.iter().enumerate() {
            let formulas::PivotItemReference::Name(name) = reference else { continue };
            if super::collation::key(name, false, work).ok_or("Pivot formula exceeds limit")? == previous {
                matching.insert(index);
            }
        }
        *work = work.checked_sub(self.formula.len().saturating_mul(2)
            .saturating_add(replacement.map_or(0, |s| s.len().saturating_mul(4))))
            .ok_or("Pivot formula exceeds limit")?;
        let replacement = replacement.map_or_else(|| "#REF!".to_owned(), |name| format!("'{}'", name.replace('\'', "''")));
        let mut formula = self.formula.clone();
        for (start, length, binding) in compiled.ast.tokens.into_iter().rev() {
            if binding.is_some_and(|index| matching.contains(&index)) {
                *work = work.checked_sub(replacement.len().saturating_add(formula.len()))
                    .ok_or("Pivot formula exceeds limit")?;
                formula.replace_range(start..start + length, &replacement);
            }
        }
        self.formula = formula;
        Ok(())
    }
}

impl super::PivotTable {
    pub(super) fn validate_calculated_items(&self, work: &mut usize) -> Result<(), String> {
        if self.calculated_items.is_empty() { return Ok(()); }
        // These combinations need different total/filter semantics. The XLSX
        // importer keeps their saved report until those semantics are supported.
        let aggregate = |name: &str| matches!(name, "sum" | "count" | "countNums" | "min" | "max" | "product");
        if self.values.iter().any(|v| !aggregate(&v.aggregate))
            || self.subtotals.iter().flat_map(|s| &s.aggregates).any(|a| a != "automatic" && !aggregate(a))
        {
            return Err("This combination of calculated pivot items is not supported yet".into());
        }
        let mut identities = std::collections::BTreeSet::new();
        for item in &self.calculated_items {
            // Formulon calculated_edit.cpp: only the target field must be
            // ungrouped; grouping independent source fields is allowed.
            if self.groupings.iter().any(|g| g.field == item.field || g.base == item.field) {
                return Err("Calculated pivot items require an ungrouped source field".into());
            }
            if !self.rows.contains(&item.field) && !self.columns.contains(&item.field) {
                return Err("Calculated pivot items require a row or column field".into());
            }
            item.validate(work)?;
            let mut fields = std::collections::BTreeSet::new();
            for (field, values) in &item.scope {
                *work = work.checked_sub(128).ok_or("Pivot scope exceeds limit")?;
                if field.is_some_and(|f| f == item.field || f >= 32_768 || !fields.insert(f)) {
                    return Err("Invalid calculated pivot item scope".into());
                }
                for value in values {
                    super::pivot::selected_key(value, work).ok_or("Invalid pivot scope or limit exceeded")?;
                }
            }
            let key = super::pivot::selected_key(&item.item, work).ok_or("Pivot items exceed limit")?;
            if item.scope.is_empty() && !identities.insert((item.field, key)) { return Err("Duplicate calculated pivot item".into()); }
        }
        Ok(())
    }
}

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
        let compiled = formulas::compile_pivot_formula(&formula, &bindings, None, work)?;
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
        formulas::compile_pivot_formula(&self.formula, &self.bindings, None, work)?;
        Ok(())
    }

    /// Render bound references using current field names for Excel or editing.
    /// Strings and function names stay untouched; deleted fields become #REF!.
    pub fn exported_formula(
        &self,
        fields: &BTreeMap<usize, String>,
        work: &mut usize,
    ) -> Option<String> {
        let compiled = formulas::compile_pivot_formula(&self.formula, &self.bindings, None, work).ok()?;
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
