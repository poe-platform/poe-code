// Calendar autofill adapted from LibreOffice ScTable::FillAnalyse/IncDate,
// sc/source/core/data/table4.cxx at 4b55e43cb191244a7d5ef5863ff8024c73804b40.
// Copyright the LibreOffice contributors; MPL-2.0 (LICENSE.LibreOffice).
// Use the workbook's existing Excel calendars and preserve time fractions.
use super::formulas::date_difference::{calendar, days_in_month, shifted};

/// A monthly, quarterly or yearly progression of authored calendar dates.
/// Detect only same-day or month-end seeds; other patterns remain day series.
pub struct DateSeries {
    month: i64,
    step: i64,
    day: u32,
    time: f64,
    end_of_month: bool,
    date1904: bool,
}

impl DateSeries {
    pub fn detect(
        values: &[f64],
        date1904: bool,
        work: &mut usize,
    ) -> Result<Option<Self>, String> {
        *work = work
            .checked_sub(values.len().saturating_mul(128))
            .ok_or("Date series exceeds its work limit")?;
        let maximum = if date1904 { 2_957_004. } else { 2_958_466. };
        if values.len() < 2
            || values
                .iter()
                .any(|v| !v.is_finite() || !(0. ..maximum).contains(v))
        {
            return Ok(None);
        }
        let (y, m, day) = calendar(values[0].floor() as i64, date1904);
        let (y2, m2, d2) = calendar(values[1].floor() as i64, date1904);
        let month = y * 12 + i64::from(m) - 1;
        let step = (y2 - y) * 12 + i64::from(m2) - i64::from(m);
        // Equal month/day seeds are anniversaries, even when both happen to be
        // month ends. February 28 in two ordinary years must stay February 28.
        let end_of_month = (m != m2 || day != d2)
            && day == days_in_month(y, m, date1904)
            && d2 == days_in_month(y2, m2, date1904);
        if step == 0 || day == 0 || day != d2 && !end_of_month {
            return Ok(None);
        }
        let time = values[0].fract();
        for (i, value) in values.iter().enumerate() {
            let (y, m, d) = calendar(value.floor() as i64, date1904);
            let length = days_in_month(y, m, date1904);
            if y * 12 + i64::from(m) - 1 != month + step * i as i64
                || d != if end_of_month {
                    length
                } else {
                    day.min(length)
                }
                || (value.fract() - time).abs() > 1e-9
            {
                return Ok(None);
            }
        }
        Ok(Some(Self {
            month,
            step,
            day,
            time,
            end_of_month,
            date1904,
        }))
    }

    /// Evaluate an offset from the first seed in constant time and memory.
    /// Negative offsets fill backwards. Out-of-calendar results reject the fill.
    pub fn value(&self, index: i64) -> Result<f64, String> {
        let month = self
            .step
            .checked_mul(index)
            .and_then(|offset| self.month.checked_add(offset))
            .ok_or("Date series exceeds the calendar range")?;
        let year = month.div_euclid(12);
        let month = (month.rem_euclid(12) + 1) as u32;
        if !(if self.date1904 { 1904 } else { 1900 }..=9999).contains(&year) {
            return Err("Date series exceeds the calendar range".into());
        }
        let day = if self.end_of_month {
            days_in_month(year, month, self.date1904)
        } else {
            self.day
        };
        Ok(shifted(year, month, day, self.date1904) as f64 + self.time)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn series(seeds: &[(i64, u32, u32)], date1904: bool) -> DateSeries {
        let values = seeds
            .iter()
            .map(|&(y, m, d)| shifted(y, m, d, date1904) as f64)
            .collect::<Vec<_>>();
        DateSeries::detect(&values, date1904, &mut 100_000)
            .unwrap()
            .unwrap()
    }

    #[test]
    fn libreoffice_tdf58745_month_ends_and_reverse_fill() {
        // Original testAutoFill inputs and forward expectations from ucalc.cxx.
        for epoch in [false, true] {
            let dates = series(&[(2019, 10, 31), (2019, 11, 30), (2019, 12, 31)], epoch);
            for (i, want) in [
                (3, (2020, 1, 31)),
                (4, (2020, 2, 29)),
                (5, (2020, 3, 31)),
                (-1, (2019, 9, 30)),
            ] {
                assert_eq!(calendar(dates.value(i).unwrap() as i64, epoch), want);
            }
        }
    }

    #[test]
    fn month_clamping_recovers_original_day_and_preserves_time() {
        for epoch in [false, true] {
            let mut dates = series(&[(2023, 12, 30), (2024, 1, 30), (2024, 2, 29)], epoch);
            assert_eq!(
                calendar(dates.value(3).unwrap() as i64, epoch),
                (2024, 3, 30)
            );
            assert_eq!(
                calendar(dates.value(-1).unwrap() as i64, epoch),
                (2023, 11, 30)
            );
            let values = [
                shifted(2024, 1, 15, epoch) as f64 + 0.5,
                shifted(2024, 4, 15, epoch) as f64 + 0.5,
            ];
            dates = DateSeries::detect(&values, epoch, &mut 1000)
                .unwrap()
                .unwrap();
            assert_eq!(
                dates.value(2).unwrap(),
                shifted(2024, 7, 15, epoch) as f64 + 0.5
            );
            assert_eq!(
                dates.value(-1).unwrap(),
                shifted(2023, 10, 15, epoch) as f64 + 0.5
            );
            let dates = series(&[(2023, 2, 28), (2024, 2, 29)], epoch);
            assert_eq!(
                calendar(dates.value(5).unwrap() as i64, epoch),
                (2028, 2, 29)
            );
            let dates = series(&[(2022, 2, 28), (2023, 2, 28)], epoch);
            assert_eq!(
                calendar(dates.value(2).unwrap() as i64, epoch),
                (2024, 2, 28)
            );
            assert_eq!(
                calendar(dates.value(-2).unwrap() as i64, epoch),
                (2020, 2, 28)
            );
            let dates = series(&[(2024, 3, 31), (2024, 2, 29)], epoch);
            assert_eq!(
                calendar(dates.value(2).unwrap() as i64, epoch),
                (2024, 1, 31)
            );
        }
    }

    #[test]
    fn fixed_days_duplicates_and_irregular_dates_are_not_month_series() {
        for seeds in [
            &[(2024, 1, 1), (2024, 1, 8)][..],
            &[(2012, 10, 31), (2012, 10, 31)],
            &[(2024, 1, 31), (2024, 2, 20)],
            &[(2024, 1, 15), (2024, 2, 15), (2024, 4, 15)],
        ] {
            let values = seeds
                .iter()
                .map(|&(y, m, d)| shifted(y, m, d, false) as f64)
                .collect::<Vec<_>>();
            assert!(
                DateSeries::detect(&values, false, &mut 1000)
                    .unwrap()
                    .is_none()
            );
        }
        for values in [
            &[f64::NAN, 31.][..],
            &[-1., 30.],
            &[31., 60.5],
            &[2_958_466., 2_958_497.],
            &[0., 31.],
        ] {
            assert!(
                DateSeries::detect(values, false, &mut 1000)
                    .unwrap()
                    .is_none()
            );
        }
    }

    #[test]
    fn excel_leap_day_limits_and_bounded_detection() {
        let dates = DateSeries::detect(&[31., 60.], false, &mut 1000)
            .unwrap()
            .unwrap();
        assert_eq!(dates.value(2).unwrap(), 91.);
        assert!(dates.value(-1).is_err());
        assert!(dates.value(i64::MAX).is_err());
        assert!(dates.value(i64::MIN).is_err());
        let dates = series(&[(9999, 11, 30), (9999, 12, 31)], false);
        assert!(dates.value(2).is_err());
        let dates = series(&[(1904, 1, 1), (1904, 2, 1)], true);
        assert_eq!(dates.value(0).unwrap(), 0.);
        assert!(dates.value(-1).is_err());
        assert!(DateSeries::detect(&[31., 60.], false, &mut 10).is_err());
    }
}
