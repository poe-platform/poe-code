//! ICU 74 (Unicode-3.0, LICENSE.UNICODE) original formatting expectations
//! from NumberFormatTestCases.txt and numfmtst.cpp. Parsing API cases are not
//! QUERY operations; these exercise patterns on typed numeric results.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn large_currency_results_share_excel_formats() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            r#"=QUERY(SEQUENCE(10000),"select Col1 label Col1 '' format Col1 '$0'",0)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 9999, 0, LIMIT).unwrap(), "$10000");
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let fs = safe_bash_rust::MemoryVfs::new();
    use safe_bash_rust::SafeBashFs;
    fs.write_file("/query.xlsx", &bytes).unwrap();
    let mut shell = safe_bash_rust::Shell::new(
        std::sync::Arc::new(fs),
        safe_bash_rust::ShellOptions::default(),
    );
    let xml = shell.exec("unzip -p /query.xlsx xl/styles.xml").unwrap();
    assert_eq!(xml.exit_code, 0, "{}", xml.stderr);
    assert!(
        xml.stdout.matches("<numFmt ").count() < 10,
        "{} formats",
        xml.stdout.matches("<numFmt ").count()
    );
}

fn check(cases: &[(f64, &str, &str)]) {
    let mut book = Spreadsheet::new();
    for (row, (value, pattern, _)) in cases.iter().enumerate() {
        let query = format!("select A label A '' format A \"{pattern}\"");
        let formula = format!("=QUERY(A{},\"{}\",0)", row + 1, query.replace('"', "\"\""));
        book.edit(
            &[(0, row, 0, &value.to_string()), (0, row, 1, &formula)],
            LIMIT,
        )
        .unwrap();
    }
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, (value, pattern, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 1, LIMIT).unwrap(),
                *expected,
                "{value}: {pattern}"
            );
            assert!(
                matches!(book.cell(0, row, 1).unwrap().value, Some(Value::Number(n)) if n == *value)
            );
        }
    }
}

#[test]
fn icu_original_number_format_test_cases() {
    check(&[
        (1.0, "0.###", "1"),
        (0.10005, "0.####", "0.1"),
        (0.10006, "0.####", "0.1001"),
        (0.10005, "#.####", "0.1"),
        (1234., "0", "1234"),
        (1.234567, "@@@", "1.23"),
        (1234567., "@@@", "1230000"),
        (0.012345, "@@@", "0.0123"),
        (1234567., "#,@@@", "1,230,000"),
        (0.0012, "@@@@", "0.001200"),
        (0.99999, "@@@@", "1.000"),
        (0.00123, "@###", "0.00123"),
        (123000., "@###", "123000"),
        (123456., "@###", "123500"),
        (12.3456, "@###", "12.35"),
        (0.0123456, "@###", "0.01235"),
        (27182., "@,###", "27,180"),
        (123000., "@,###", "123,000"),
        (0.99999, "@,###", "1"),
        (0.9999, "@,###", "0.9999"),
        (20000., "@##E0", "2E4"),
        (27000., "@##E0", "2.7E4"),
        (27100., "@##E0", "2.71E4"),
        (27182., "@##E0", "2.72E4"),
        (20000., "@@@E0", "2.00E4"),
        (27000., "@@@E0", "2.70E4"),
        (27100., "@@@E0", "2.71E4"),
        (27182., "@@@E0", "2.72E4"),
        (314156., "#,@@##", "31,4200"),
        (3., "#,@@##", "3.0"),
        (5000., "#,@@##", "5000"),
        (0.005, "#,@@##", "0.0050"),
        (123456.7, "@@@@@@", "123457"),
        (123.456, "", "123.456"),
        (-123.456, "", "-123.456"),
    ]);
}

#[test]
fn icu_original_secondary_grouping_and_per_mille() {
    check(&[
        (123456789., "#,##,###", "12,34,56,789"),
        (123456789., "#,####,##0", "12,3456,789"),
        (0.4857, "###.###‰", "485.7‰"),
    ]);
}

#[test]
fn icu_original_rounding_487() {
    // TestRounding487's maximum fraction settings expressed as patterns.
    check(&[
        (0.00159999, "0.####", "0.0016"),
        (0.00995, "0.####", "0.01"),
        (12.3995, "0.###", "12.4"),
        (12.4999, "0", "12"),
        (-19.5, "0", "-20"),
    ]);
}

#[test]
fn empty_pattern_uses_icu_default_precision() {
    check(&[
        (0.00050558158, "", "0.000506"),
        (-0.002717345, "", "-0.002717"),
        (1e-30, "", "0"),
        (-1e-30, "", "-0"),
    ]);
}

#[test]
fn fraction_only_pattern_keeps_one_required_decimal() {
    check(&[
        (0., ".##", ".0"),
        (1., ".##", "1.0"),
        (-0.005, ".##", "-.0"),
        (0.125, ".##", ".12"),
    ]);
}

#[test]
fn icu_original_significant_digits_table() {
    // TestSignificantDigits: min=3, max=5, grouping disabled is @@@##.
    check(&[
        (0., "@@@##", "0.00"),
        (0., "@@@##", "0.00"),
        (0.1, "@@@##", "0.100"),
        (-0.1, "@@@##", "-0.100"),
        (123., "@@@##", "123"),
        (-123., "@@@##", "-123"),
        (12345., "@@@##", "12345"),
        (-12345., "@@@##", "-12345"),
        (123.45, "@@@##", "123.45"),
        (-123.45, "@@@##", "-123.45"),
        (123.44501, "@@@##", "123.45"),
        (-123.44501, "@@@##", "-123.45"),
        (0.001234, "@@@##", "0.001234"),
        (-0.001234, "@@@##", "-0.001234"),
        (0.00000000123, "@@@##", "0.00000000123"),
        (-0.00000000123, "@@@##", "-0.00000000123"),
        (
            0.0000000000000000000123,
            "@@@##",
            "0.0000000000000000000123",
        ),
        (
            -0.0000000000000000000123,
            "@@@##",
            "-0.0000000000000000000123",
        ),
        (1.2, "@@@##", "1.20"),
        (-1.2, "@@@##", "-1.20"),
        (0.0000000012344501, "@@@##", "0.0000000012345"),
        (-0.0000000012344501, "@@@##", "-0.0000000012345"),
        (123445.01, "@@@##", "123450"),
        (-123445.01, "@@@##", "-123450"),
        (
            12344501000000000000000000000000000.0,
            "@@@##",
            "12345000000000000000000000000000000",
        ),
        (
            -12344501000000000000000000000000000.0,
            "@@@##",
            "-12345000000000000000000000000000000",
        ),
    ]);
}
