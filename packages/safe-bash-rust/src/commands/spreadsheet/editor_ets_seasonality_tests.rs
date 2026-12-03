use super::Spreadsheet;
const LIMIT: usize = 20_000_000;
fn check(formula: &str, expected: &str) {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
}
#[test]
fn ets_seasonality_repeating_trending_and_constant_series() {
    for (formula, expected) in [
        (
            "=FORECAST.ETS.SEASONALITY({1,1.1,1.2,1.3,1.4,1.5,1.6,1.7,1.8},{1,2,3,4,5,6,7,8,9})",
            "1",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1},{1,2,3,4,5,6,7,8,9,10})",
            "1",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({1,1.000000000004,1.000000000002,1,1.000000000004,1.000000000002},{1,2,3,4,5,6})",
            "3",
        ),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,3})", "1"),
        (
            "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2,1,4,2},{1,2,3,4,5,6,7,8,9})",
            "3",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({1,5,4,4,8,7,7,11,10},{1,2,3,4,5,6,7,8,9})",
            "3",
        ),
        ("=FORECAST.ETS.SEASONALITY({0,0,0,0},{1,2,3,4})", "1"),
        ("=FORECAST.ETS.SEASONALITY({1,2},{1,2})", "1"),
        (
            "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},{0.1,0.2,0.3,0.4,0.5,0.6})",
            "3",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},{6,5,4,3,2,1})",
            "3",
        ),
        (
            "=FORECAST.ETS.SEASONALITY(TRANSPOSE({1,4,2,1,4,2}),{1;2;3;4;5;6},,)",
            "3",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({-1E308,1E308,-1E308,1E308,-1E308,1E308},{1,2,3,4,5,6})",
            "2",
        ),
        (
            "=FORECAST.ETS.SEASONALITY({1E-300,4E-300,2E-300,1E-300,4E-300,2E-300},{1,2,3,4,5,6})",
            "3",
        ),
    ] {
        check(formula, expected);
    }
}
#[test]
fn ets_seasonality_reference_data_round_trips() {
    // LibreOffice's original forecast.ets.add.fods S1:T39, with repeated timestamps;
    // Microsoft Forecast_ets_example.xlsx A4:B60, cached I75 = 12. See ETS-NOTICE.md.
    for (source, expected) in [
        (
            include_str!("../../../tests/fixtures/libreoffice-ets-seasonality.tsv"),
            "9",
        ),
        (
            include_str!("../../../tests/fixtures/excel-ets-seasonality.tsv"),
            "12",
        ),
    ] {
        let mut book = Spreadsheet::new();
        let data: Vec<_> = source
            .lines()
            .enumerate()
            .flat_map(|(r, line)| {
                line.split('\t')
                    .enumerate()
                    .map(move |(c, value)| (0, r, c, value))
            })
            .collect();
        book.edit(&data, LIMIT).unwrap();
        let formula = format!(
            "=FORECAST.ETS.SEASONALITY(B1:B{},A1:A{})",
            source.lines().count(),
            source.lines().count()
        );
        book.edit(&[(0, 0, 3, &formula)], LIMIT).unwrap();
        for _ in 0..2 {
            assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), expected);
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
        book.edit(&[(0, 0, 1, "=1/0")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "#DIV/0!");
    }
}
#[test]
fn ets_seasonality_dates_and_missing_samples() {
    for formula in [
        "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},DATE(2024,{1,2,3,4,5,6},1))",
        "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},EOMONTH(DATE(2024,1,1),{0,1,2,3,4,5}))",
    ] {
        check(formula, "3");
    }
    check("=FORECAST.ETS.SEASONALITY({1,3,4,5},{1,3,4,5})", "1");
    check("=FORECAST.ETS.SEASONALITY({1,0,1,0,1},{1,2,3,4,5})", "2");
    check("=FORECAST.ETS.SEASONALITY({1,0,1,1},{1,2,3,5},0)", "2");
}
#[test]
fn ets_seasonality_rejects_bad_input_and_propagates_errors() {
    for (formula, expected) in [
        ("=FORECAST.ETS.SEASONALITY()", "#ERROR!"),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2})", "#N/A"),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,4.5})", "#NUM!"),
        (
            "=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,1000000000000})",
            "#NUM!",
        ),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,1,1})", "#NUM!"),
        ("=FORECAST.ETS.SEASONALITY({1},{1})", "#NUM!"),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,3},2)", "#NUM!"),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,3},1,8)", "#NUM!"),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,3},1,-1)", "#NUM!"),
        (
            "=FORECAST.ETS.SEASONALITY({1,#DIV/0!,3},{1,2,3})",
            "#DIV/0!",
        ),
        ("=FORECAST.ETS.SEASONALITY({1,2,3},{1,#REF!,3})", "#REF!"),
        (
            "=FORECAST.ETS.SEASONALITY({1,2,3},{1,2,3},\"bad\")",
            "#VALUE!",
        ),
    ] {
        check(formula, expected);
    }
}
#[test]
fn ets_seasonality_budget_failure_leaves_workbook_intact() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "keep")], LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        book.edit(
            &[(
                0,
                0,
                0,
                "=FORECAST.ETS.SEASONALITY(SEQUENCE(10000),SEQUENCE(10000))"
            )],
            100_000
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn ets_seasonality_aggregates_every_timestamp_including_singletons() {
    for aggregation in 0..=7 {
        let mut xs = Vec::new();
        let mut ys = Vec::new();
        for (i, value) in [1, 4, 2, 1, 4, 2, 1, 4, 2].into_iter().enumerate() {
            let offset = (i * i + 3) as i32;
            let group = match aggregation {
                0 | 1 | 5 | 7 => vec![value - offset, value + offset],
                2 | 3 => vec![17; value as usize],
                4 => vec![value - offset, value],
                6 => vec![value + offset, value],
                _ => unreachable!(),
            };
            for y in group {
                xs.push((i + 1).to_string());
                ys.push(y.to_string());
            }
        }
        let formula = format!(
            "=FORECAST.ETS.SEASONALITY({{{}}},{{{}}},1,{aggregation})",
            ys.join(","),
            xs.join(",")
        );
        check(&formula, "3");
    }
}

#[test]
fn ets_seasonality_calendar_gaps_and_epoch() {
    for date1904 in [false, true] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        for (formula, expected) in [
            (
                "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},DATE(2024,{1,2,3,4,5,6},1))",
                "3",
            ),
            (
                "=FORECAST.ETS.SEASONALITY({1,4,2,1,4,2},EOMONTH(DATE(2024,1,1),{0,1,2,3,4,5}))",
                "3",
            ),
            (
                "=FORECAST.ETS.SEASONALITY({1,3,4,5},DATE(2024,{1,3,4,5},1))",
                "1",
            ),
            (
                "=FORECAST.ETS.SEASONALITY({1,2,3,4,5},{1,2,3,5,7.5})",
                "#NUM!",
            ),
        ] {
            book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{formula}, 1904={date1904}"
            );
        }
    }
}

// Adapted from Gridcraft's series_completes_a_long_gap_at_the_missing_point_limit,
// crates/functions/src/ets.rs at 623061303f437ed91124d44fb1a092b3aeeb18ac.
// MIT; see LICENSE.Gridcraft. Constant values isolate the timeline acceptance
// rule from differences between forecasting and interpolation implementations.
#[test]
fn ets_seasonality_missing_fraction_uses_the_completed_timeline() {
    for len in [10, 20, 200] {
        let gap = len * 35 / 100..len * 65 / 100;
        let mut times: Vec<_> = (0..len)
            .filter(|i| !gap.contains(i))
            .map(|i| (i + 1).to_string())
            .collect();
        for completion in [0, 1] {
            let values = vec![completion.to_string(); times.len()].join(",");
            check(
                &format!(
                    "=FORECAST.ETS.SEASONALITY({{{values}}},{{{}}},{completion})",
                    times.join(",")
                ),
                "1",
            );
        }
        // Keep the endpoints and time step, then remove one additional point.
        // Duplicates must not enlarge the number of available time slots.
        times.remove(gap.start);
        for _ in 0..len {
            times.push(times[0].clone());
        }
        let values = vec!["1"; times.len()].join(",");
        check(
            &format!(
                "=FORECAST.ETS.SEASONALITY({{{values}}},{{{}}})",
                times.join(",")
            ),
            "#NUM!",
        );
    }
    check(
        "=FORECAST.ETS.SEASONALITY({1,1,1,1,1,1,1},DATE(2024,{1,2,3,7,8,9,10},1))",
        "1",
    );
}
