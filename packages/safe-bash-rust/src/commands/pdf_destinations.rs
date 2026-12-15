use super::{PageSource, Value};
use std::collections::BTreeMap;

impl PageSource<'_> {
    pub(in crate::commands::archive) fn destination_report(
        &mut self,
        first: usize,
        last: usize,
        limit: usize,
    ) -> Option<String> {
        self.objects.tokens.reserve(128usize.saturating_add(self.pages.len().saturating_mul(64)))?;
        let mut out = String::from("Page  Destination                 Name\n");
        let mut remaining = limit.checked_sub(out.len())?;
        let pages: BTreeMap<_, _> = self
            .pages
            .iter()
            .enumerate()
            .map(|(i, id)| (*id, i + 1))
            .collect();
        let mut rows = Vec::new();
        for (name, value) in self.objects.named_destinations(&self.catalog)? {
            let mut value = self.objects.resolve(&value)?;
            if matches!(value, Value::Dict(_)) {
                value = self.objects.resolve(value.get(b"D")?)?;
            }
            let Value::Array(items) = value else {
                return None;
            };
            let target = items.first()?;
            let page = if let Some(id) = target.reference() {
                *pages.get(&id)?
            } else {
                let index = target.number()?;
                if index < 0. || index.fract() != 0. || index >= self.pages.len() as f64 {
                    return None;
                }
                index as usize + 1
            };
            let kind = self.objects.resolve(items.get(1)?)?;
            let kind = super::super::pdf_string::name(kind.word()?.strip_prefix(b"/")?);
            let count = match kind.as_str() {
                "XYZ" => 3,
                "Fit" | "FitB" => 0,
                "FitH" | "FitV" | "FitBH" | "FitBV" => 1,
                "FitR" => 4,
                _ => return None,
            };
            let mut operands = [None; 4];
            for (i, operand) in operands.iter_mut().enumerate().take(count) {
                let value = self.objects.resolve(items.get(i + 2)?)?;
                if value.word() != Some(b"null") {
                    *operand = Some(value.number().filter(|n| n.is_finite())?);
                }
            }
            if page < first || page > last {
                continue;
            }
            let coordinate = |i: usize| {
                operands[i].map_or_else(|| "null".into(), |n| format!("{:4.0}", n.round()))
            };
            let cell = match kind.as_str() {
                "XYZ" => {
                    let zoom = operands[2]
                        .filter(|n| *n != 0.)
                        .map_or_else(|| "null".into(), |n| format!("{n:4.2}"));
                    format!(" XYZ {} {} {zoom}      ", coordinate(0), coordinate(1))
                }
                "FitR" => format!(
                    " FitR {} {} {} {}",
                    coordinate(0),
                    coordinate(1),
                    coordinate(2),
                    coordinate(3)
                ),
                "Fit" | "FitB" => format!(" {:24}", kind),
                _ => format!(" {kind} {}{}", coordinate(0), " ".repeat(19 - kind.len())),
            };
            // Account for the complete row before retaining it for sorting.
            self.objects.tokens.reserve(name.len().saturating_add(cell.len()).saturating_add(64).saturating_mul(4))?;
            let row = format!("{page:4} [{cell}] \"{name}\"\n");
            remaining = remaining.checked_sub(row.len())?;
            rows.push((page, name, row));
        }
        rows.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        for (_, _, row) in rows {
            out.push_str(&row);
        }
        if self.objects.resource_error().is_some() { return None; }
        Some(out)
    }
}
