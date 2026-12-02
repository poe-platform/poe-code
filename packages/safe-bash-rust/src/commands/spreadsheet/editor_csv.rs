use super::Spreadsheet;
use crate::commands::archive::office::csv::Csv;
use std::collections::BTreeMap;

impl Spreadsheet {
    /// Export one complete worksheet as UTF-8 CSV or TSV, including hidden cells
    /// and calculated spills. Formatting does not truncate values to cell widths.
    pub fn export_csv(
        &self,
        sheet: usize,
        separator: char,
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        let filter = match separator {
            ',' => "csv:44,34,76",
            '\t' => "csv:9,34,76",
            _ => return Err("Expected a comma or tab separator".into()),
        };
        let source = self.sheets.get(sheet).ok_or("Unknown sheet")?;
        let error = "Delimited export exceeds its limit";
        let mut work = limit;
        let (mut height, mut width) = (1, 1);
        let coordinates = source
            .cells
            .iter()
            .filter(|(_, cell)| cell.value.is_some() || cell.formula.is_some())
            .map(|(&coordinate, _)| coordinate)
            .chain(
                self.spills
                    .values
                    .range((sheet, 0, 0)..=(sheet, usize::MAX, usize::MAX))
                    .map(|(&(.., row, column), _)| (row, column)),
            );
        for (row, column) in coordinates {
            work = work.checked_sub(1).ok_or(error)?;
            height = height.max(row.checked_add(1).ok_or(error)?);
            width = width.max(column.checked_add(1).ok_or(error)?);
        }
        work = work
            .checked_sub(height.checked_mul(width).ok_or(error)?)
            .ok_or(error)?;
        // Use the office converter's existing separator, quote and UTF-8 encoding
        // options; retain its escaping and output-limit checks for every field.
        let mut csv = Csv::new(Some(filter), limit)?;
        let conditional = self
            .options
            .conditional_formats
            .iter()
            .any(|rule| rule.sheet == sheet && rule.format.is_some());
        for row in 0..height {
            let appearances = if conditional {
                let positions: Vec<_> = (0..width).map(|column| (row, column)).collect();
                self.conditional_styles(sheet, &positions, work)?
            } else {
                BTreeMap::new()
            };
            for column in 0..width {
                let text = match appearances.get(&(row, column)) {
                    Some(appearance) => {
                        self.conditional_display(sheet, row, column, appearance, work)?
                    }
                    None => self.display(sheet, row, column, work)?,
                };
                if text.is_empty() {
                    csv.empty_fields(1, column == 0).ok_or(error)?;
                } else {
                    csv.field(text.encode_utf16(), true, column == 0)
                        .ok_or(error)?;
                }
            }
            csv.row().ok_or(error)?;
        }
        Ok(csv.output)
    }
}
