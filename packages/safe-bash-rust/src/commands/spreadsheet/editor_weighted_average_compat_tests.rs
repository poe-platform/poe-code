// Application compatibility cases; expected display strings use the library's
// full General precision instead of the application's ten-digit display.
use super::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn check(b: &mut Spreadsheet, formula: &str, expected: &str) {
    b.edit(&[(0, 0, 4, formula)], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), expected, "{formula}");
}
#[test]
fn values_weights_ranges_arrays_and_multiple_pairs() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "2"),
            (0, 1, 0, "4"),
            (0, 0, 1, "1"),
            (0, 1, 1, "3"),
        ],
        LIMIT,
    )
    .unwrap();
    for (f, e) in [
        ("=AVERAGE.WEIGHTED(1,3,2,4)", "1.57142857142857"),
        ("=AVERAGE.WEIGHTED({2,4},{1,3})", "3.5"),
        ("=AVERAGE.WEIGHTED(A1:A2,B1:B2)", "3.5"),
        (
            "=AVERAGE.WEIGHTED(TRANSPOSE(A1:A2),TRANSPOSE(B1:B2))",
            "3.5",
        ),
        ("=AVERAGE.WEIGHTED(A1,B1,A2,B2)", "3.5"),
        ("=AVERAGE.WEIGHTED({2,4},{1,3},,)", "3.5"),
        ("=AVERAGE.WEIGHTED({2,4},{1,3},6,4)", "4.75"),
        ("=AVERAGE.WEIGHTED({2,4},{0,3})", "4"),
    ] {
        check(&mut b, f, e);
    }
}
#[test]
fn types_shapes_and_zero_or_negative_weights() {
    let mut b = Spreadsheet::new();
    for (f, e) in [
        ("=AVERAGE.WEIGHTED(90,0)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(,)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(TRUE,FALSE)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(\"2\",\"1\")", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(\"2\",1)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(2,TRUE)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(2,B1)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED({2,\"text\",TRUE},{1,FALSE,\"x\"})", "2"),
        ("=AVERAGE.WEIGHTED({2,4},{1,-3})", "#VALUE!"),
        ("=AVERAGE.WEIGHTED({1,2},{1;2})", "#VALUE!"),
        ("=AVERAGE.WEIGHTED({1,2},1)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(1,2,3)", "#N/A"),
        ("=AVERAGE.WEIGHTED()", "#ERROR!"),
    ] {
        check(&mut b, f, e);
    }
}
#[test]
fn input_errors_precede_structural_and_weight_errors() {
    let mut b = Spreadsheet::new();
    for (f, e) in [
        ("=AVERAGE.WEIGHTED({1,#REF!},1)", "#REF!"),
        ("=AVERAGE.WEIGHTED({1,2},{1,#N/A})", "#N/A"),
        ("=AVERAGE.WEIGHTED(1,-1,#DIV/0!,1)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(1,1,#REF!)", "#REF!"),
        ("=AVERAGE.WEIGHTED({1,#REF!},{#N/A,1})", "#REF!"),
        ("=AVERAGE.WEIGHTED({1,2},1,#N/A,1)", "#N/A"),
        ("=AVERAGE.WEIGHTED({1,2},1,3)", "#VALUE!"),
    ] {
        check(&mut b, f, e);
    }
}
#[test]
fn finite_means_survive_large_weights_cancellation_and_subnormal_values() {
    let mut b = Spreadsheet::new();
    for f in [
        "=AVERAGE.WEIGHTED({1,3},{1E308,1E308})=2",
        "=AVERAGE.WEIGHTED(1E308,1E308)/1E308=1",
        "=AVERAGE.WEIGHTED({1E308,1E308},{1E308,1E308})/1E308=1",
        "=ABS(AVERAGE.WEIGHTED({-1E308,1,1E308},{1,1,1})-1/3)<1E-14",
        "=ABS(AVERAGE.WEIGHTED({1E308,0},HSTACK(1E-300/1E8,1E308))/(1E-300/1E8)-1)<1E-14",
        "=AVERAGE.WEIGHTED({1E-300,1E-300},{1E-300,1E-300})/1E-300=1",
        "=AVERAGE.WEIGHTED({1.7976931348623157E308,1.7976931348623157E308,1.7976931348623157E308},{1,1,1})/1.7976931348623157E308=1",
        "=AVERAGE.WEIGHTED(HSTACK(1E-300/1E23,1E-300/1E23),{1,1})/(1E-300/1E23)=1",
    ] {
        check(&mut b, f, "TRUE");
    }
}
#[test]
fn sparse_ranges_track_new_values_weights_and_spills() {
    let mut b = Spreadsheet::new();
    b.edit(&[(0, 0, 0, "2"), (0, 0, 1, "1")], LIMIT).unwrap();
    check(&mut b, "=AVERAGE.WEIGHTED(A:A,B:B)", "2");
    b.edit(&[(0, 999999, 0, "4"), (0, 999999, 1, "3")], LIMIT)
        .unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "3.5");
    b.edit(&[(0, 999999, 1, "")], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "#VALUE!");
    b.edit(&[(0, 999999, 0, "")], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "2");
    b.edit(
        &[(0, 0, 0, "=SEQUENCE(3)"), (0, 0, 1, "=SEQUENCE(3)")],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "2.33333333333333");
    b.edit(
        &[(0, 0, 0, "=SEQUENCE(2)"), (0, 0, 1, "=SEQUENCE(2)")],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "1.66666666666667");
}
#[test]
fn formula_and_results_reopen_in_json_and_excel() {
    let mut b = Spreadsheet::new();
    check(&mut b, "=AVERAGE.WEIGHTED({2,4},{1,3})", "3.5");
    let reopened = Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 4, LIMIT).unwrap(), "3.5");
    let bytes = b.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 4, LIMIT).unwrap(), "3.5");
    assert_eq!(reopened.input(0, 0, 4), "=AVERAGE.WEIGHTED({2,4},{1,3})");
}
#[test]
fn integer_weighted_means_match_exact_rational_results() {
    let mut b = Spreadsheet::new();
    for a in -2..=2 {
        for c in -2..=2 {
            for wa in 0..=3 {
                for wc in 0..=3 {
                    if wa + wc == 0 {
                        continue;
                    }
                    let (n, d) = (a * wa + c * wc, wa + wc);
                    check(
                        &mut b,
                        &format!("=ABS(AVERAGE.WEIGHTED({{{a},{c}}},{{{wa},{wc}}})-{n}/{d})<1E-14"),
                        "TRUE",
                    );
                }
            }
        }
    }
    check(
        &mut b,
        "=ABS(AVERAGE.WEIGHTED({1E308,1E308,-1E308},{1,1,1})/1E308-1/3)<1E-14",
        "TRUE",
    );
    check(
        &mut b,
        "=AVERAGE.WEIGHTED(HSTACK(1E-300/1E23,2E-300/1E23),{1,3})/(1E-300/1E23)=2",
        "TRUE",
    );
}
#[test]
fn maximum_pairs_and_budget_failure_are_bounded() {
    let mut b = Spreadsheet::new();
    check(
        &mut b,
        &format!("=AVERAGE.WEIGHTED({})", vec!["1,1"; 127].join(",")),
        "1",
    );
    check(
        &mut b,
        &format!("=AVERAGE.WEIGHTED({},1)", vec!["1,1"; 127].join(",")),
        "#ERROR!",
    );
    check(
        &mut b,
        &format!("=AVERAGE.WEIGHTED({})", vec!["1,1"; 128].join(",")),
        "#ERROR!",
    );
    let before = b.to_json();
    assert!(
        b.edit(
            &[(
                0,
                0,
                4,
                "=AVERAGE.WEIGHTED(SEQUENCE(1000000),SEQUENCE(1000000))"
            )],
            100_000
        )
        .is_err()
    );
    assert_eq!(b.to_json(), before);
}
