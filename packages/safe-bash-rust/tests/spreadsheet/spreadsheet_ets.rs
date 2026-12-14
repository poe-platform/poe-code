// Forecast, interval and statistic cases adapted from Gridcraft's ets.rs at
// 623061303f437ed91124d44fb1a092b3aeeb18ac (MIT, LICENSE.Gridcraft).
// The independently verified Excel fixture is in spreadsheet_ets_forecast.rs.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

fn array(values: &[f64]) -> String {
    format!(
        "{{{}}}",
        values
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(",")
    )
}
fn value(formula: &str) -> Value<String> {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    book.cell(0, 0, 0).unwrap().value.clone().unwrap()
}
fn number(formula: &str) -> f64 {
    match value(formula) {
        Value::Number(n) => n,
        other => panic!("{formula}: {other:?}"),
    }
}
fn close(formula: &str, expected: f64, tolerance: f64) {
    let actual = number(formula);
    assert!(
        (actual - expected).abs() <= tolerance,
        "{formula}: {actual}, expected {expected}"
    );
}
fn seasonal(n: usize) -> Vec<f64> {
    let pattern = [4., -2., 7., -9.];
    (1..=n)
        .map(|t| 3. + 2. * t as f64 + pattern[(t - 1) % 4])
        .collect()
}

#[test]
fn straight_line_forecasts_intervals_statistics_and_array_targets() {
    let ys = array(&(1..=20).map(|t| 3. + 2. * t as f64).collect::<Vec<_>>());
    let ts = "SEQUENCE(1,20)";
    close(&format!("=FORECAST.ETS(25,{ys},{ts})"), 53., 1e-9);
    close(&format!("=FORECAST.ETS(20.5,{ys},{ts},0)"), 44., 1e-9);
    close(&format!("=FORECAST.ETS.CONFINT(25,{ys},{ts})"), 0., 1e-9);
    close(&format!("=FORECAST.ETS.STAT({ys},{ts},8)"), 1., 0.);
    close(&format!("=FORECAST.ETS.STAT({ys},{ts},6)"), 0., 1e-9);
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, &format!("=FORECAST.ETS({{21,22}},{ys},{ts})"))],
        LIMIT,
    )
    .unwrap();
    for (column, expected) in [(0, 45.), (1, 47.)] {
        assert!(
            matches!(book.cell(0,0,column).unwrap().value, Some(Value::Number(n)) if (n-expected).abs()<1e-9)
        );
    }
}

#[test]
fn seasonal_series_continues_with_sorted_or_reversed_timestamps() {
    let mut ys = seasonal(24);
    let mut ts = (1..=24).map(f64::from).collect::<Vec<_>>();
    close(
        &format!("=FORECAST.ETS(27,{}, {})", array(&ys), array(&ts)),
        64.,
        1e-7,
    );
    close(
        &format!("=FORECAST.ETS(28,{}, {},4)", array(&ys), array(&ts)),
        50.,
        1e-7,
    );
    ys.reverse();
    ts.reverse();
    close(
        &format!("=FORECAST.ETS(27,{}, {})", array(&ys), array(&ts)),
        64.,
        1e-7,
    );
}

#[test]
fn noisy_statistics_and_prediction_intervals_follow_the_fitted_model() {
    let ys = array(
        &seasonal(48)
            .iter()
            .enumerate()
            .map(|(i, v)| v + ((i * 37 % 11) as f64 - 5.) * 0.4)
            .collect::<Vec<_>>(),
    );
    let stat = |kind| number(&format!("=FORECAST.ETS.STAT({ys},SEQUENCE(1,48),{kind})"));
    for kind in 1..=3 {
        assert!((0. ..=1.).contains(&stat(kind)));
    }
    let (mase, smape, mae, rmse) = (stat(4), stat(5), stat(6), stat(7));
    assert!(mae > 0. && rmse >= mae && mase > 0. && smape > 0. && smape < 2.);
    let conf = |target, confidence| {
        number(&format!(
            "=FORECAST.ETS.CONFINT({target},{ys},SEQUENCE(1,48),{confidence})"
        ))
    };
    assert!(conf(49, 0.95) > 0.);
    assert!(conf(60, 0.95) > conf(49, 0.95));
    assert!(conf(49, 0.99) > conf(49, 0.95));
    close(&format!("=FORECAST.ETS(51,{ys},SEQUENCE(1,48))"), 112., 3.);
}

#[test]
fn distant_forecasts_do_not_report_false_zero_uncertainty() {
    let ys = "{1,4,2,5,3,6}";
    let ts = "{0,1,2,3,4,5}";
    let near = number(&format!("=FORECAST.ETS.CONFINT(6,{ys},{ts},0.95,0)"));
    assert!(near > 0.);
    for target in ["1E100", "1E200", "1E308"] {
        let formula = format!("=FORECAST.ETS.CONFINT({target},{ys},{ts},0.95,0)");
        match value(&formula) {
            Value::Number(n) => assert!(n.is_finite() && n >= near, "{formula}: {n}"),
            Value::Error(e) => assert_eq!(e, "#NUM!", "{formula}"),
            other => panic!("{formula}: {other:?}"),
        }
    }
}

#[test]
fn univer_excel_statistics_cover_short_and_partial_seasons() {
    // Univer forecast-ets-stat/__tests__/index.spec.ts at
    // b2d4af1a8284188a542896f4b9371cf13cae6adf (Apache-2.0, LICENSE.Univer).
    for (values, period, expected) in [
        (
            vec![1., 2., 3., 4.],
            2,
            [0.9, 0.001, f64::EPSILON, 0., 0., 0., 0., 1.],
        ),
        (
            vec![8., 14., 11., 20., 14.],
            2,
            [
                0.126,
                0.001,
                0.001,
                0.1917662970357142,
                0.07875267266438521,
                1.1505977822142852,
                1.4238506996915083,
                1.,
            ],
        ),
        (
            vec![8., 14., 11., 20., 14.],
            1,
            [
                0.126,
                0.001,
                0.001,
                0.1917662970357142,
                0.07875267266438521,
                1.1505977822142852,
                1.4238506996915083,
                1.,
            ],
        ),
        (
            vec![7., -3., -4., -4., -10., 5., 1., 8., 19.],
            5,
            [
                0.251,
                0.001,
                0.001,
                0.7465719014713602,
                0.9427699529062844,
                5.039360334931682,
                6.425254519911797,
                1.,
            ],
        ),
    ] {
        for (i, expected) in expected.into_iter().enumerate() {
            let formula = format!(
                "=FORECAST.ETS.STAT({},SEQUENCE(1,{}),{},{period})",
                array(&values),
                values.len(),
                i + 1
            );
            close(
                &formula,
                expected,
                if expected.abs() < 1e-10 { 0. } else { 5e-11 },
            );
        }
    }
    for (period, expected) in [(0, f64::EPSILON), (2, 0.001)] {
        close(
            &format!("=FORECAST.ETS.STAT({{7,2,12,1,17,4,13,8}},SEQUENCE(1,8),3,{period})"),
            expected,
            0.,
        );
    }
}

#[test]
fn calendar_months_gaps_and_duplicates_retain_observation_positions() {
    let ys = array(
        &(0..24)
            .map(|i| 100. + 5. * f64::from(i))
            .collect::<Vec<_>>(),
    );
    close(
        &format!("=FORECAST.ETS(46023,{ys},DATE(2024,SEQUENCE(1,24),1),0)"),
        220.,
        1e-9,
    );
    close(
        &format!("=FORECAST.ETS(46082,{ys},DATE(2024,SEQUENCE(1,24),1),0)"),
        230.,
        1e-9,
    );
    let ts = [1., 2., 4., 5., 6., 8., 9., 10.];
    let ys = array(&ts.iter().map(|t| 10. * t).collect::<Vec<_>>());
    close(
        &format!("=FORECAST.ETS(12,{ys},{},0)", array(&ts)),
        120.,
        1e-9,
    );
    assert_ne!(
        value(&format!("=FORECAST.ETS(12,{ys},{},0,0)", array(&ts))),
        Value::Number(120.)
    );
    close("=FORECAST.ETS(6,{2,3,5,6,8,10},{1,2,2,3,4,5},0)", 12., 1e-9);
    close("=FORECAST.ETS.STAT({2,3,5,6,8,10},{1,2,2,3,4,5},8)", 1., 0.);
    assert_ne!(
        value("=FORECAST.ETS(6,{2,3,5,6,8,10},{1,2,2,3,4,5},0,1,7)"),
        Value::Number(12.)
    );
}

#[test]
fn consecutive_missing_observations_preserve_a_linear_trend() {
    // Gridcraft's series_completes_a_long_gap_at_the_missing_point_limit
    // retains every interpolated value, rather than testing only acceptance.
    for n in [10, 2000, 4000] {
        let gap = n * 35 / 100..n * 65 / 100;
        let times: Vec<_> = (0..n)
            .filter(|i| !gap.contains(i))
            .map(|i| (i + 1) as f64)
            .collect();
        let values: Vec<_> = times.iter().map(|t| 3. * t + 2.).collect();
        close(
            &format!(
                "=FORECAST.ETS({},{},{},0)",
                n + 1,
                array(&values),
                array(&times)
            ),
            (3 * n + 5) as f64,
            1e-8,
        );
    }
}

#[test]
fn month_end_forecasts_and_fractional_targets_respect_both_date_systems() {
    for date1904 in [false, true] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        for (target, expected) in [("DATE(2024,4,30)", 40.), ("DATE(2024,4,15)", 35.)] {
            let formula =
                format!("=FORECAST.ETS({target},{{10,20,30}},EOMONTH(DATE(2024,1,1),{{0,1,2}}),0)");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert!(
                matches!(book.cell(0,0,0).unwrap().value, Some(Value::Number(n)) if (n-expected).abs()<1e-9),
                "{formula}, 1904={date1904}"
            );
        }
    }
}

#[test]
fn invalid_arguments_and_errors_remain_typed() {
    for (formula, error) in [
        ("=FORECAST.ETS(1,{1,2,3},{1,2,3})", "#NUM!"),
        ("=FORECAST.ETS(4,{1,2,3},{1,2})", "#N/A"),
        ("=FORECAST.ETS(5,{1,2,3},{1,2,4.5})", "#NUM!"),
        ("=FORECAST.ETS(4,{1,2,3},{1,2,3},8761)", "#NUM!"),
        ("=FORECAST.ETS(4,{1,2,3},{1,2,3},-1)", "#NUM!"),
        ("=FORECAST.ETS(4,{1,2,3},{1,2,3},1,2)", "#NUM!"),
        ("=FORECAST.ETS(4,{1,2,3},{1,2,3},1,1,8)", "#NUM!"),
        ("=FORECAST.ETS(30,{1,2,3},{1,2,20})", "#NUM!"),
        ("=FORECAST.ETS(3,{1,2},{1,\"x\"})", "#VALUE!"),
        ("=FORECAST.ETS(3,{1,#DIV/0!},{1,2})", "#DIV/0!"),
        ("=FORECAST.ETS.CONFINT(4,{1,2,3},{1,2,3},1)", "#NUM!"),
        ("=FORECAST.ETS.CONFINT(4,{1,2,3},{1,2,3},0)", "#NUM!"),
        ("=FORECAST.ETS.STAT({1,2,3},{1,2,3},9)", "#NUM!"),
        ("=FORECAST.ETS.STAT({1,2,3},{1,2,3},0)", "#NUM!"),
        ("=FORECAST.ETS(1E15,{1,2,3},{0,1,1E12})", "#NUM!"),
        ("=FORECAST.ETS(1E308,{2,4,6},{1,2,3},0)", "#NUM!"),
    ] {
        assert_eq!(value(formula), Value::Error(error.into()), "{formula}");
    }
}

#[test]
fn recalculation_arrays_reopening_and_work_limit_rollback() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 2, 0, "3"),
            (0, 0, 2, "=FORECAST.ETS({4,#N/A;5,6},A1:A3,{1,2,3},0)"),
        ],
        LIMIT,
    )
    .unwrap();
    for stage in 0..3 {
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "4");
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "#N/A");
        assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "5");
        assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "6");
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    let before = book.to_json();
    assert!(
        book.edit(
            &[(
                0,
                5,
                0,
                "=FORECAST.ETS(10001,SEQUENCE(10000),SEQUENCE(10000))"
            )],
            1000
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    book.edit(&[(0, 1, 0, "#REF!")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "#REF!");
}
