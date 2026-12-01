//! Pivot date conditions use workbook serials and the same UTC clock as formulas.
use super::{formulas, number_format};

#[derive(Clone, Debug, PartialEq)]
pub struct PivotDateFilter {
    pub operator: String,
    pub value: Option<f64>,
    pub second: Option<f64>,
}

impl PivotDateFilter {
    pub(super) fn comparison(&self) -> &str {
        match self.operator.as_str() {
            "olderThan" => "lessThan",
            "olderThanOrEqual" => "lessThanOrEqual",
            "newerThan" => "greaterThan",
            "newerThanOrEqual" => "greaterThanOrEqual",
            op => op,
        }
    }
    pub(super) fn fixed(&self) -> bool {
        matches!(
            self.operator.as_str(),
            "equal"
                | "notEqual"
                | "olderThan"
                | "olderThanOrEqual"
                | "newerThan"
                | "newerThanOrEqual"
                | "between"
                | "notBetween"
        )
    }

    pub(super) fn validate(&self, work: &mut usize) -> Result<(), String> {
        *work = work
            .checked_sub(self.operator.len().saturating_add(128))
            .ok_or("Pivot date filter exceeds limit")?;
        let fixed = self.fixed();
        let relative = matches!(
            self.operator.as_str(),
            "yesterday"
                | "today"
                | "tomorrow"
                | "lastWeek"
                | "thisWeek"
                | "nextWeek"
                | "lastMonth"
                | "thisMonth"
                | "nextMonth"
                | "lastQuarter"
                | "thisQuarter"
                | "nextQuarter"
                | "lastYear"
                | "thisYear"
                | "nextYear"
                | "yearToDate"
                | "Q1"
                | "Q2"
                | "Q3"
                | "Q4"
                | "M1"
                | "M2"
                | "M3"
                | "M4"
                | "M5"
                | "M6"
                | "M7"
                | "M8"
                | "M9"
                | "M10"
                | "M11"
                | "M12"
        );
        if !(fixed || relative)
            || fixed != self.value.is_some()
            || matches!(self.operator.as_str(), "between" | "notBetween") != self.second.is_some()
            || self
                .value
                .into_iter()
                .chain(self.second)
                .any(|n| !n.is_finite() || !(-1460. ..2_958_466.).contains(&n))
        {
            return Err("Invalid pivot date filter".into());
        }
        Ok(())
    }

    /// ISO date, optionally followed by a time. Parsing and Excel's fictitious
    /// leap day reuse the native DATEVALUE/TIMEVALUE parser.
    pub fn parse_input(text: &str, date1904: bool, limit: usize) -> Result<f64, String> {
        if text.len().saturating_mul(2) > limit {
            return Err("Pivot date input exceeds limit".into());
        }
        let text = text.trim();
        let bytes = text.as_bytes();
        if bytes.len() < 10
            || bytes[4] != b'-'
            || bytes[7] != b'-'
            || !bytes[..4]
                .iter()
                .chain(&bytes[5..7])
                .chain(&bytes[8..10])
                .all(u8::is_ascii_digit)
        {
            return Err("Enter a date as YYYY-MM-DD, optionally followed by a time".into());
        }
        formulas::date_text::parse(text, date1904)
            .map(|(day, time)| day as f64 + time)
            .ok_or_else(|| "Invalid pivot date".into())
    }

    /// Display text is separate from the saved serial: callers retain untouched
    /// operands so formatting never rounds an imported comparison threshold.
    pub fn inputs(&self, date1904: bool, limit: usize) -> Result<[Option<String>; 2], String> {
        let mut work = limit;
        self.validate(&mut work)?;
        let mut inputs = [None, None];
        for (input, value) in inputs.iter_mut().zip([self.value, self.second]) {
            if let Some(value) = value {
                let format = if value.fract() == 0. {
                    "yyyy-mm-dd"
                } else {
                    "yyyy-mm-dd hh:mm:ss.000"
                };
                *input = Some(
                    number_format::text(
                        value,
                        format,
                        date1904,
                        number_format::Mode::ExcelDisplay,
                        &mut work,
                    )
                    .ok_or("Pivot date formatting exceeds limit")?,
                );
            }
        }
        Ok(inputs)
    }

    pub(super) fn matches(&self, value: f64, date1904: bool, now_ms: f64) -> bool {
        let (min, max) = if date1904 {
            (-1460., 2_957_004.)
        } else {
            (1., 2_958_466.)
        };
        if !value.is_finite() || !(min..max).contains(&value) {
            return false;
        }
        if let Some(first) = self.value {
            return match self.operator.as_str() {
                "equal" => value == first,
                "notEqual" => value != first,
                "olderThan" => value < first,
                "olderThanOrEqual" => value <= first,
                "newerThan" => value > first,
                "newerThanOrEqual" => value >= first,
                "between" => value >= first && self.second.is_some_and(|end| value <= end),
                "notBetween" => value < first || self.second.is_some_and(|end| value > end),
                _ => false,
            };
        }
        if self.operator.starts_with(['M', 'Q']) {
            let (_, month, _) = formulas::date_difference::calendar(value.floor() as i64, date1904);
            let period = if self.operator.starts_with('M') {
                month
            } else {
                (month - 1) / 3 + 1
            };
            return self.operator[1..].parse::<u32>() == Ok(period);
        }
        formulas::clock::period_bounds(&self.operator, now_ms, date1904)
            .is_some_and(|(start, end)| value >= start && value < end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::coreutils::days_from_civil;
    use crate::commands::spreadsheet::{
        PivotCaptions, PivotFilter, PivotTable, PivotValue, Spreadsheet,
    };
    const LIMIT: usize = 64 * 1024 * 1024;
    fn pivot(date: PivotDateFilter) -> PivotTable {
        PivotTable {
            calculated_items: Vec::new(),
            calculated_fields: Vec::new(),
            groupings: Vec::new(),
            captions: PivotCaptions::default(),
            collapsed: Vec::new(),
            name: "Dates".into(),
            sheet: 1,
            row: 0,
            column: 0,
            source_sheet: 0,
            source: [0, 0, 4, 1],
            source_binding: None,
            rows: vec![0],
            columns: vec![],
            values: vec![PivotValue {
                field: 1,
                aggregate: "sum".into(),
                name: "Amount".into(),
                calculation: None,
            }],
            data_axis: None,
            subtotals: vec![],
            layout: None,
            filters: vec![PivotFilter {
                field: 0,
                selected: None,
                label: None,
                value: None,
                date: Some(date),
            }],
            row_totals: true,
            column_totals: true,
        }
    }
    fn serial(y: i64, m: i64, d: i64, date1904: bool) -> f64 {
        PivotDateFilter::parse_input(&format!("{y:04}-{m:02}-{d:02}"), date1904, LIMIT).unwrap()
    }
    #[test]
    fn pivot_date_periods_use_exclusive_endpoints_in_both_calendars() {
        // Same PhpSpreadsheet f03bcf6 AutoFilter.php interval contracts as the
        // worksheet tests, applied to real pivot records and both file codecs.
        for date1904 in [false, true] {
            for (kind, start, end) in [
                ("yesterday", (2024, 2, 28), (2024, 2, 29)),
                ("today", (2024, 2, 29), (2024, 3, 1)),
                ("tomorrow", (2024, 3, 1), (2024, 3, 2)),
                ("lastWeek", (2024, 2, 18), (2024, 2, 25)),
                ("thisWeek", (2024, 2, 25), (2024, 3, 3)),
                ("nextWeek", (2024, 3, 3), (2024, 3, 10)),
                ("lastMonth", (2024, 1, 1), (2024, 2, 1)),
                ("thisMonth", (2024, 2, 1), (2024, 3, 1)),
                ("nextMonth", (2024, 3, 1), (2024, 4, 1)),
                ("lastQuarter", (2023, 10, 1), (2024, 1, 1)),
                ("thisQuarter", (2024, 1, 1), (2024, 4, 1)),
                ("nextQuarter", (2024, 4, 1), (2024, 7, 1)),
                ("lastYear", (2023, 1, 1), (2024, 1, 1)),
                ("thisYear", (2024, 1, 1), (2025, 1, 1)),
                ("nextYear", (2025, 1, 1), (2026, 1, 1)),
                ("yearToDate", (2024, 1, 1), (2024, 3, 1)),
            ] {
                formulas::clock::with_time(
                    days_from_civil(2024, 2, 29) as f64 * 86_400_000. + 43_200_000.,
                    || {
                        let start = serial(start.0, start.1, start.2, date1904);
                        let end = serial(end.0, end.1, end.2, date1904);
                        let mut book = Spreadsheet::new();
                        book.options.date1904 = date1904;
                        book.add_sheet("Report").unwrap();
                        let inputs = [start - 0.25, start, end - 0.25, end].map(|n| n.to_string());
                        book.edit(
                            &[
                                (0, 0, 0, "When"),
                                (0, 0, 1, "Amount"),
                                (0, 1, 0, &inputs[0]),
                                (0, 1, 1, "1"),
                                (0, 2, 0, &inputs[1]),
                                (0, 2, 1, "2"),
                                (0, 3, 0, &inputs[2]),
                                (0, 3, 1, "4"),
                                (0, 4, 0, &inputs[3]),
                                (0, 4, 1, "8"),
                            ],
                            LIMIT,
                        )
                        .unwrap();
                        book.set_pivot(
                            "dates",
                            Some(pivot(PivotDateFilter {
                                operator: kind.into(),
                                value: None,
                                second: None,
                            })),
                            LIMIT,
                        )
                        .unwrap();
                        for book in [
                            &book,
                            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT)
                                .unwrap(),
                        ] {
                            assert_eq!(
                                book.display(1, 3, 1, LIMIT).unwrap(),
                                "6",
                                "{kind} {date1904}"
                            );
                            assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "");
                        }
                    },
                );
            }
        }
    }
    #[test]
    fn pivot_date_months_and_quarters_recur_and_reject_invalid_serials() {
        for date1904 in [false, true] {
            for (prefix, count, width) in [("M", 12, 1), ("Q", 4, 3)] {
                for period in 1..=count {
                    let filter = PivotDateFilter {
                        operator: format!("{prefix}{period}"),
                        value: None,
                        second: None,
                    };
                    let mut work = LIMIT;
                    filter.validate(&mut work).unwrap();
                    for year in [1904, 2023, 2024, 9999] {
                        for month in 1..=12 {
                            assert_eq!(
                                filter.matches(
                                    serial(year, month, 15, date1904) + 0.5,
                                    date1904,
                                    0.
                                ),
                                (month - 1) / width + 1 == period
                            );
                        }
                    }
                    for value in [f64::NAN, f64::INFINITY, -1461., 2_958_466.] {
                        assert!(!filter.matches(value, date1904, 0.));
                    }
                }
            }
        }
    }
    #[test]
    fn pivot_date_today_recalculates_with_the_formula_clock() {
        let day = days_from_civil(2024, 2, 29) as f64 * 86_400_000.;
        let mut book = formulas::clock::with_time(day, || {
            let mut book = Spreadsheet::new();
            book.add_sheet("Report").unwrap();
            book.edit(
                &[
                    (0, 0, 0, "When"),
                    (0, 0, 1, "Amount"),
                    (0, 1, 0, "2024-02-29"),
                    (0, 1, 1, "2"),
                    (0, 2, 0, "2024-03-01"),
                    (0, 2, 1, "3"),
                    (0, 4, 0, "=TODAY()"),
                    (0, 4, 1, "10"),
                ],
                LIMIT,
            )
            .unwrap();
            book.set_pivot(
                "dates",
                Some(pivot(PivotDateFilter {
                    operator: "today".into(),
                    value: None,
                    second: None,
                })),
                LIMIT,
            )
            .unwrap();
            book
        });
        assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "12");
        formulas::clock::with_time(day + 86_400_000., || {
            assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "12");
            assert!(book.edit(&[], 1).is_err());
            assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "12");
            book.edit(&[], LIMIT).unwrap();
            assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "13");
        });
    }
}
