// Fractional rank cases adapted from Univer a7479314 (Apache-2.0;
// LICENSE.Univer), extended for tiny values, integer exclusions and work limits.
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn check(b: &mut Spreadsheet, formula: &str, expected: &str) {
    b.edit(&[(0, 0, 4, formula)], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), expected, "{formula}");
}
#[test]
fn computed_roundoff_matches_for_all_rank_names_and_orders() {
    let mut b = Spreadsheet::new();
    for name in ["RANK", "RANK.EQ", "RANK.AVG"] {
        check(
            &mut b,
            &format!(
                "={name}(79.83520122378431,{{79.8352012237843,81.08962868646151,80.56857259319648}},0)"
            ),
            "3",
        );
        check(
            &mut b,
            &format!(
                "={name}(79.83520122378431,{{79.8352012237843,81.08962868646151,80.56857259319648}},1)"
            ),
            "1",
        );
        check(&mut b, &format!("={name}(0.1+0.2,{{0.1,0.2,0.3}})"), "1");
        check(
            &mut b,
            &format!("={name}(-0.1-0.2,{{-0.1,-0.2,-0.3}},1)"),
            "1",
        );
    }
}
#[test]
fn near_ties_include_duplicates_and_skip_intervening_integers() {
    let mut b = Spreadsheet::new();
    // Stored numbers retain the precision that Excel formula literals truncate.
    let data = [
        "41",
        "60",
        "55.00000000000001",
        "43",
        "55.99999999999999",
        "43.00000000000001",
        "76",
        "63.000000000000014",
    ];
    b.edit(
        &data
            .iter()
            .enumerate()
            .map(|(r, s)| (0, r, 0, *s))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for (f, e) in [
        ("=RANK.AVG(0.3,HSTACK(0.1+0.2,0.3,0.4))", "2.5"),
        ("=RANK.AVG(0.3,HSTACK(0.1+0.2,0.3,0.4),1)", "1.5"),
        ("=RANK.EQ(0.3,HSTACK(0.1+0.2,0.3,0.4))", "2"),
        (
            "=RANK.AVG(1+2^-52,HSTACK(1-2^-52,1,1,1,1+2^-52,1+2^-52))",
            "3",
        ),
        (
            "=RANK.AVG(1+2^-52,HSTACK(1-2^-52,1,1,1,1+2^-52,1+2^-52),1)",
            "4",
        ),
        ("=RANK.EQ(1+2^-52,HSTACK(1,1,1+2^-52),1)", "3"),
        ("=RANK.EQ(1-2^-52,HSTACK(1-2^-52,1,1))", "3"),
        ("=RANK(43,A1:A8,0)", "7"),
    ] {
        check(&mut b, f, e);
    }
}
#[test]
fn distinct_small_numbers_integers_and_absent_values_stay_distinct() {
    let mut b = Spreadsheet::new();
    for name in ["RANK", "RANK.EQ", "RANK.AVG"] {
        for (number, array, expected) in [
            ("1E-20", "{1E-20,2E-20,3E-20}", "3"),
            ("1E-300", "{1E-300,2E-300,3E-300}", "3"),
            ("-3E-300", "{-1E-300,-2E-300,-3E-300}", "3"),
            ("0", "{-1E-20,0,1E-20}", "2"),
            ("1", "HSTACK(1-2^-52,1,1+2^-52)", "2"),
            ("1+2^-52", "{1}", "#N/A"),
            ("0.3000000001", "{0.3}", "#N/A"),
            ("0.3+2^-53", "{0.3}", "1"),
            ("0.3-2^-53", "{0.3}", "1"),
            ("0.3+2^-52", "{0.3}", "#N/A"),
            ("1E300", "{1E300,2E300,3E300}", "3"),
            (
                "1E-300/1E23",
                "HSTACK(1E-300/1E23,2E-300/1E23,3E-300/1E23)",
                "3",
            ),
        ] {
            check(&mut b, &format!("={name}({number},{array})"), expected);
        }
    }
}
#[test]
fn rounding_matches_scale_with_fractional_data() {
    let mut b = Spreadsheet::new();
    for scale in ["1E-250", "1E-100", "1E-20", "1E-3", "1", "7", "1024"] {
        for name in ["RANK", "RANK.EQ", "RANK.AVG"] {
            check(
                &mut b,
                &format!("={name}((0.1+0.2)*{scale},HSTACK(0.1*{scale},0.2*{scale},0.3*{scale}))"),
                "1",
            );
        }
    }
}
#[test]
fn sparse_dependencies_spills_errors_and_input_rules() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[(0, 0, 0, "0.3"), (0, 1, 0, "0.4"), (0, 0, 1, "=0.1+0.2")],
        LIMIT,
    )
    .unwrap();
    check(&mut b, "=RANK.EQ(B1,A:A)", "2");
    b.edit(&[(0, 999999, 0, "0.5")], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "3");
    b.edit(&[(0, 999999, 0, "")], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "2");
    b.edit(&[(0, 1, 0, ""), (0, 0, 0, "=SEQUENCE(4,1,0.1,0.1)")], LIMIT)
        .unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "2");
    b.edit(&[(0, 0, 0, "=SEQUENCE(3,1,0.1,0.1)")], LIMIT)
        .unwrap();
    assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), "1");
    for (f, e) in [
        ("=RANK.EQ(0.1+0.2,{0.3,#REF!})", "#REF!"),
        ("=RANK.AVG(#N/A,{0.3})", "#N/A"),
        ("=RANK.EQ(0.1+0.2,{0.3,\"0.4\",TRUE})", "1"),
        ("=RANK.EQ(\"0.3\",{0.3,0.4})", "2"),
    ] {
        check(&mut b, f, e);
    }
    check(&mut b, "=RANK.EQ(HSTACK(0.1+0.2,0.4),{0.3,0.4})", "2");
    assert_eq!(b.display(0, 0, 5, LIMIT).unwrap(), "1");
}
#[test]
fn repeated_data_broadcasts_with_bounded_work() {
    let mut b = Spreadsheet::new();
    check(
        &mut b,
        "=SUM(RANK.EQ(SEQUENCE(1000,1,0.3,0),IF(SEQUENCE(10000),0.1+0.2)))",
        "1000",
    );
    check(
        &mut b,
        "=SUM(RANK.AVG(SEQUENCE(1000,1,0.3,0),IF(SEQUENCE(10000),0.1+0.2)))",
        "5000500",
    );
    let before = b.to_json();
    assert!(
        b.edit(
            &[(0, 0, 4, "=RANK.AVG(SEQUENCE(1000000),SEQUENCE(1000000))")],
            100_000
        )
        .is_err()
    );
    assert_eq!(b.to_json(), before);
}
#[test]
fn formulas_and_near_ties_survive_json_and_excel() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "0.3"),
            (0, 1, 0, "=0.1+0.2"),
            (0, 2, 0, "0.4"),
            (0, 0, 4, "=RANK.AVG(0.3,A1:A3)"),
        ],
        LIMIT,
    )
    .unwrap();
    for reopened in [
        Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(reopened.input(0, 0, 4), "=RANK.AVG(0.3,A1:A3)");
        assert_eq!(reopened.display(0, 0, 4, LIMIT).unwrap(), "2.5");
    }
}
