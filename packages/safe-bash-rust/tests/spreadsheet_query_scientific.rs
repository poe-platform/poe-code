//! ICU release-74-2, icu4c/source/test/intltest/numfmtst.cpp (Unicode-3.0,
//! LICENSE.UNICODE): original TestExponential, TestScientific, and default
//! half-even cases from TestRoundingScientific10542. QUERY uses ICU patterns.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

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
fn icu_exponential_original_double_and_integer_cases() {
    let patterns = [
        "0.####E0",
        "00.000E00",
        "##0.######E000",
        "0.###E0;[0.###E0]",
    ];
    let values = [
        0.01234,
        123456789.,
        1.23e300,
        -3.141592653e-271,
        0.,
        -1.,
        1.,
        123456789.,
    ];
    let expected = [
        [
            "1.234E-2",
            "1.2346E8",
            "1.23E300",
            "-3.1416E-271",
            "0E0",
            "-1E0",
            "1E0",
            "1.2346E8",
        ],
        [
            "12.340E-03",
            "12.346E07",
            "12.300E299",
            "-31.416E-272",
            "00.000E00",
            "-10.000E-01",
            "10.000E-01",
            "12.346E07",
        ],
        [
            "12.34E-003",
            "123.4568E006",
            "1.23E300",
            "-314.1593E-273",
            "0E000",
            "-1E000",
            "1E000",
            "123.4568E006",
        ],
        [
            "1.234E-2",
            "1.235E8",
            "1.23E300",
            "[3.142E-271]",
            "0E0",
            "[1E0]",
            "1E0",
            "1.235E8",
        ],
    ];
    for (pattern, expected) in patterns.into_iter().zip(expected) {
        check(
            &values
                .into_iter()
                .zip(expected)
                .map(|(n, text)| (n, pattern, text))
                .collect::<Vec<_>>(),
        );
    }
}

#[test]
fn icu_scientific_original_precision_and_engineering_cases() {
    check(&[
        (12345., "#E0", "1.2345E4"),
        (12345., "0E0", "1E4"),
        (12345., "##0.###E0", "12.34E3"),
        (12345.00001, "##0.###E0", "12.35E3"),
        (12345., "##0.####E0", "12.345E3"),
        (789.12345e-9, "##0.####E0", "789.12E-9"),
        (780.0e-9, "##0.####E0", "780E-9"),
        (45678., ".###E0", ".457E5"),
        (0., ".###E0", ".0E0"),
        (45678000., "#E0", "4.5678E7"),
        (45678000., "##E0", "45.678E6"),
        (45678000., "####E0", "4567.8E4"),
        (45678000., "0E0", "5E7"),
        (45678000., "00E0", "46E6"),
        (45678000., "000E0", "457E5"),
        (0.0000123, "###E0", "12.3E-6"),
        (0.000123, "###E0", "123E-6"),
        (0.00123, "###E0", "1.23E-3"),
        (0.0123, "###E0", "12.3E-3"),
        (0.123, "###E0", "123E-3"),
        (1.23, "###E0", "1.23E0"),
        (12.3, "###E0", "12.3E0"),
        (123., "###E0", "123E0"),
        (1230., "###E0", "1.23E3"),
        (0.00012, "0.#E+00", "1.2E-04"),
        (12000., "0.#E+00", "1.2E+04"),
    ]);
}

#[test]
fn icu_scientific_original_default_half_even_rounding() {
    for values in [
        [
            -0.003006_f64,
            -0.003005,
            -0.003004,
            0.003014,
            0.003015,
            0.003016,
        ],
        [-3006., -3005., -3004., 3014., 3015., 3016.],
    ] {
        let expected = if values[0].abs() < 1. {
            [
                "-3.01E-3", "-3.00E-3", "-3.00E-3", "3.01E-3", "3.02E-3", "3.02E-3",
            ]
        } else {
            [
                "-3.01E3", "-3.00E3", "-3.00E3", "3.01E3", "3.02E3", "3.02E3",
            ]
        };
        check(
            &values
                .into_iter()
                .zip(expected)
                .map(|(n, text)| (n, "0.00E0", text))
                .collect::<Vec<_>>(),
        );
    }
}

#[test]
fn query_scientific_extremes_carries_affixes_and_explicit_signs() {
    // Independently checked with ICU 74 unum_formatDouble, en_US.
    check(&[
        (5e-324, "0.00E0", "5.00E-324"),
        (12345., "##00.00E0", "1.234E4"),
        (999.5, "##00.00E0", "999.5E0"),
        (0., ".00E0", ".00E0"),
        (5e-324, "00.000E00", "50.000E-325"),
        (f64::MAX, "0.00E0", "1.80E308"),
        (9.995, "0.00E0", "1.00E1"),
        (999.95, "##0.###E0", "1E3"),
        (999.95, "00.00E0", "10.00E2"),
        (12345., "'Size: '0.00E+00' m'", "Size: 1.23E+04 m"),
        (0.003005, "0.00E0%", "3.00E-1%"),
        (0.003005, "0.00E0‰", "3.00E0‰"),
        (-12345., "0.00E0;'loss '0.0E0", "loss 1.23E4"),
        (12345., "0.00'E0'", "12345.00E0"),
        (12345., "'E'0.00", "E12345.00"),
    ]);
}

#[test]
fn query_scientific_formats_recalculate_and_keep_numeric_array_metadata() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "12345"),
            (0, 1, 0, "-3005"),
            (
                0,
                0,
                1,
                "=QUERY(A1:A2,\"select A label A '' format A '0.00E0'\",0)",
            ),
            (0, 0, 2, "=SUM(B1:B2)"),
            (0, 0, 3, "=ISNUMBER(B1)"),
            (
                0,
                0,
                4,
                r#"=TRANSPOSE(QUERY(A1:A2,"select A label A '' format A '0.00E0'",0))"#,
            ),
            (
                0,
                3,
                1,
                "=QUERY(A1,\"select A label A '' format A '0.00E0' options no_values\",0)",
            ),
            (0, 3, 2, "=ISNUMBER(B4)"),
            (
                0,
                4,
                1,
                "=QUERY(A1,\"select A label A '' format A '0.00E0' options no_format\",0)",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "1.23E4");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "9340");
    assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "TRUE");
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "1.23E4");
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "-3.00E3");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "1.23E4");
    assert_eq!(book.display(0, 3, 2, LIMIT).unwrap(), "FALSE");
    assert_eq!(book.display(0, 4, 1, LIMIT).unwrap(), "12345");
    book.edit(&[(0, 0, 0, "999.5")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "1.00E3");
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "1.00E3");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "1.00E3");
    book.edit(
        &[(
            0,
            0,
            1,
            "=QUERY(A1:A2,\"select A label A '' format A '0.00'\",0)",
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "999.50");
}
