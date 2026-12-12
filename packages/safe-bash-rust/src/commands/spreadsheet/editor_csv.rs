use super::Spreadsheet;
use crate::commands::archive::office::csv::Csv;
use std::collections::BTreeMap;

impl Spreadsheet {
    /// Import delimited text into a new workbook. A character selects the
    /// separator; None detects common separators. Conversion uses the editor's
    /// typed entry rules; disabling it preserves every nonempty field as text.
    pub fn import_csv(
        bytes: &[u8],
        separator: impl Into<Option<char>>,
        convert: bool,
        limit: usize,
    ) -> Result<Self, String> {
        use std::borrow::Cow;
        let separator = separator.into();
        if separator.is_some_and(|c| matches!(c, '"' | '\r' | '\n' | '\0')) {
            return Err("Choose a separator other than quotes, line breaks or NUL".into());
        }
        if bytes.len() > limit {
            return Err("Delimited import exceeds its limit".into());
        }
        let source = if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
            if bytes.len() % 2 != 0 {
                return Err("Invalid UTF-16 delimited text".into());
            }
            let little = bytes[0] == 0xff;
            // The delimited reader removes one BOM. Keep this encoding marker
            // until then so a following literal U+FEFF is not also removed.
            let units: Vec<_> = bytes
                .as_chunks::<2>().0.iter()
                .map(|pair| {
                    if little {
                        u16::from_le_bytes([pair[0], pair[1]])
                    } else {
                        u16::from_be_bytes([pair[0], pair[1]])
                    }
                })
                .collect();
            Cow::Owned(String::from_utf16(&units).map_err(|_| "Invalid UTF-16 delimited text")?)
        } else {
            Cow::Borrowed(
                std::str::from_utf8(bytes)
                    .map_err(|_| "Expected UTF-8 or BOM-marked UTF-16 delimited text")?,
            )
        };
        let separator = match separator {
            Some(separator) => separator,
            None => super::delimited::detect(&source, limit)?,
        };
        let rows = super::delimited::limited(&source, separator, limit, usize::MAX)?;
        if rows.len() > 1_048_576 || rows.iter().any(|row| row.len() > 16_384) {
            return Err("Delimited data is outside the worksheet".into());
        }
        let edits: Vec<_> = rows
            .into_iter()
            .enumerate()
            .flat_map(|(row, fields)| {
                fields
                    .into_iter()
                    .enumerate()
                    .filter_map(move |(column, value)| {
                        (!value.is_empty()).then(|| {
                            (
                                row,
                                column,
                                if convert { value } else { format!("'{value}") },
                            )
                        })
                    })
            })
            .collect();
        let inputs: Vec<_> = edits
            .iter()
            .map(|(row, column, text)| (0, *row, *column, text.as_str()))
            .collect();
        let mut book = Self::new();
        book.edit(&inputs, limit)?;
        Ok(book)
    }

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
