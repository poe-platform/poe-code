// TEXT cases adapted from IronCalc test_format_case.rs, test_arrays_and_errors.rs
// (MIT, f93662006b8fb1c401dc870bbda26c5d60ac6037), and Univer text/text tests
// (Apache-2.0, 4767b3b309467c283bbd52b725536ca73861e0fc). See LICENSE files.
use super::{Spreadsheet, Value};
const LIMIT: usize = 10_000_000;

#[test]
fn text_formats_numbers_sections_and_typed_values() {
    let mut book = Spreadsheet::new();
    let mut failures = Vec::new();
    for (formula, want) in [
        (r##"=TEXT(111,"$#,##0.00")"##, "$111.00"),
        (r##"=TEXT(12345.678,"#,##0.00")"##, "12,345.68"),
        (r##"=TEXT(0.125,"0.0%")"##, "12.5%"),
        (r##"=TEXT(12345,"0.00E+00")"##, "1.23E+04"),
        (r##"=TEXT(2.675,"0.00")"##, "2.68"),
        (r##"=TEXT(-12.3,"0.00;(0.00);""zero""")"##, "(12.30)"),
        (r##"=TEXT(0,"0.00;(0.00);""zero""")"##, "zero"),
        (r##"=TEXT("007","0000")"##, "0007"),
        (r##"=TEXT("a","0;;;\0")"##, "0"),
        (r##"=TEXT("","0;;;\0")"##, "0"),
        (r##"=TEXT("hello","0")"##, "hello"),
        (r##"=TEXT(TRUE,"0")"##, "TRUE"),
        (r##"=TYPE(TEXT(TRUE,"0"))"##, "4"),
        (r##"=TYPE(TEXT(7,"0"))"##, "2"),
        (r##"=TEXT(B1,"0.00")"##, "0.00"),
        (r##"=TEXT(5,"[>10]0.0;0")"##, "5"),
        (r##"=TEXT(1,TRUE)"##, "#VALUE!"),
        (r##"=TEXT(1,"[bogus]0")"##, "#VALUE!"),
        (r##"=TEXT(1,"[>1e400]0")"##, "#VALUE!"),
        (r##"=TEXT("x",NA())"##, "#N/A"),
        (r##"=TEXT(TRUE,1/0)"##, "#DIV/0!"),
        (r##"=TEXT(NA(),1/0)"##, "#N/A"),
        (r##"=TEXT(5,)"##, ""),
        (r##"=TEXT(5,"")"##, ""),
        (r##"=TEXT(5,"general")"##, "5"),
        (r##"=TEXT("TRUE ","0")"##, "TRUE "),
        (r##"=TEXT("1900-01-01","yyyy-mm-dd")"##, "1900-01-01"),
        (r##"=TEXT("2/28/1900","yyyy-mm-dd")"##, "1900-02-28"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let actual = book.display(0, 0, 0, LIMIT).unwrap();
        if actual != want {
            failures.push(format!("{formula}: {actual:?} != {want:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn text_formats_excel_calendar_tokens_and_both_date_systems() {
    let mut book = Spreadsheet::new();
    for (formula, want) in [
        (r##"=TEXT(45000,"M/D/YYYY")"##, "3/15/2023"),
        (r##"=TEXT(45000,"MMM-YY")"##, "Mar-23"),
        (
            r##"=TEXT(45000.526,"MM/DD/YYYY hh:MM:SS")"##,
            "03/15/2023 12:37:26",
        ),
        (r##"=TEXT(45000.526,"h:mm AM/PM")"##, "12:37 PM"),
        (r##"=TEXT(1.5,"[h]:mm")"##, "36:00"),
        (r##"=TEXT(0,"yyyy-mm-dd")"##, "1900-01-00"),
        (r##"=TEXT(1,"yyyy-mm-dd")"##, "1900-01-01"),
        (r##"=TEXT(60,"mmmm d, dddd")"##, "February 29, Wednesday"),
        (r##"=TEXT(61,"yyyy-mm-dd")"##, "1900-03-01"),
        (r##"=TEXT(-3,"yyyy-mm-dd")"##, "######"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
    }
    book.options.date1904 = true;
    for (formula, want) in [
        (r##"=TEXT(0,"yyyy-mm-dd")"##, "1904-01-01"),
        (r##"=TEXT("1904-1-1","yyyy-mm-dd")"##, "1904-01-01"),
        (r##"=TEXT(-2,"yyyy-mm-dd")"##, "1903-12-30"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
    }
}

#[test]
fn text_broadcasts_formats_and_preserves_per_element_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1.25"),
            (0, 1, 0, "2.5"),
            (0, 0, 2, r##"=TEXT(A1:A2,{"0","0.00"})"##),
            (0, 3, 2, r##"=TEXT({1,#DIV/0!,"x",TRUE},NA())"##),
            (0, 5, 2, r##"=TEXT({"x",TRUE,1},{"0";TRUE})"##),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 2, "1"),
        (0, 3, "1.25"),
        (1, 2, "3"),
        (1, 3, "2.50"),
        (3, 2, "#N/A"),
        (3, 3, "#DIV/0!"),
        (3, 4, "#N/A"),
        (3, 5, "#N/A"),
        (5, 2, "x"),
        (5, 3, "TRUE"),
        (5, 4, "1"),
        (6, 2, "#VALUE!"),
        (6, 3, "#VALUE!"),
        (6, 4, "#VALUE!"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    for restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.display(0, 1, 3, LIMIT).unwrap(), "2.50");
        assert_eq!(restored.display(0, 3, 3, LIMIT).unwrap(), "#DIV/0!");
    }
}

#[test]
fn text_format_work_is_bounded_and_failed_edits_are_atomic() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "kept")], LIMIT).unwrap();
    let original = book.to_json();
    for formula in [
        r##"=TEXT(SEQUENCE(10000),"0.00")"##.to_owned(),
        format!("=TEXT(1,\"{}\")", "0".repeat(40000)),
    ] {
        assert!(book.edit(&[(0, 0, 0, &formula)], 50_000).is_err());
        assert_eq!(book.to_json(), original);
    }
}

#[test]
fn text_preserves_embedded_literals_and_normalizes_weekdays() {
    let mut book = Spreadsheet::new();
    for (formula, want) in [
        (r##"=TEXT("12345","0000年00月00日")"##, "0001年23月45日"),
        (r##"=TEXT(44926,"ÅÅÅÅ-MM-DD")"##, "Saturday-12-31"),
        (r##"=TEXT(44926,"""ÅÅÅÅ""-MM-DD")"##, "ÅÅÅÅ-12-31"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
    }
}

#[test]
fn text_matches_univer_typed_value_and_format_cross_product() {
    let mut book = Spreadsheet::new();
    let values = [
        "1", "' ", "1.23", "TRUE", "FALSE", "", "0", "'100", "'2.34", "test", "-3", "=#NAME?",
    ];
    let formats = [
        "1",
        "YYYY-MM-DD",
        "TRUE",
        "FALSE",
        "",
        "0",
        "'100",
        "test",
        "-3",
        "=#NAME?",
    ];
    let mut edits = Vec::new();
    for (c, text) in values.iter().enumerate() {
        edits.push((0, 0, c, *text));
    }
    for (r, text) in formats.iter().enumerate() {
        edits.push((0, r, 13, *text));
    }
    edits.push((0, 14, 0, "=TEXT(A1:L1,N1:N10)"));
    book.edit(&edits, LIMIT).unwrap();
    let expected = [
        [
            "1", " ", "1", "TRUE", "FALSE", "1", "1", "1", "1", "test", "-1", "#NAME?",
        ],
        [
            "1900-01-01",
            " ",
            "1900-01-01",
            "TRUE",
            "FALSE",
            "1900-01-00",
            "1900-01-00",
            "1900-04-09",
            "1900-01-02",
            "test",
            "######",
            "#NAME?",
        ],
        [
            "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
            "#VALUE!", "#VALUE!", "#VALUE!", "#NAME?",
        ],
        [
            "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
            "#VALUE!", "#VALUE!", "#VALUE!", "#NAME?",
        ],
        [
            "", "", "", "TRUE", "FALSE", "", "", "", "", "test", "-", "#NAME?",
        ],
        [
            "1", " ", "1", "TRUE", "FALSE", "0", "0", "100", "2", "test", "-3", "#NAME?",
        ],
        [
            "101", " ", "101", "TRUE", "FALSE", "100", "100", "1100", "102", "test", "-103",
            "#NAME?",
        ],
        [
            "t19000t", " ", "t190012t", "TRUE", "FALSE", "t19000t", "t19000t", "t19000t",
            "t190036t", "test", "######", "#NAME?",
        ],
        [
            "-3", " ", "-3", "TRUE", "FALSE", "-3", "-3", "-3", "-3", "test", "--3", "#NAME?",
        ],
        [
            "#NAME?", "#NAME?", "#NAME?", "#NAME?", "#NAME?", "#NAME?", "#NAME?", "#NAME?",
            "#NAME?", "#NAME?", "#NAME?", "#NAME?",
        ],
    ];
    let mut failures = Vec::new();
    for (r, row) in expected.iter().enumerate() {
        for (c, want) in row.iter().enumerate() {
            let actual = book.display(0, 14 + r, c, LIMIT).unwrap();
            if actual != *want {
                failures.push(format!(
                    "value {:?}, format {:?}: {actual:?} != {want:?}",
                    values[c], formats[r]
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn text_section_expansion_respects_excel_text_limits_and_work_limits() {
    let mut book = Spreadsheet::new();
    let text = "😀".repeat(1000);
    book.edit(&[(0, 0, 0, &text)], LIMIT).unwrap();
    let formula = format!("=TEXT(A1,\"0;;;{}\")", "@".repeat(17));
    book.edit(&[(0, 0, 1, &formula)], LIMIT).unwrap();
    let result = book.display(0, 0, 1, LIMIT).unwrap();
    assert!(
        result == "#VALUE!",
        "expected text length error, got {} UTF-16 units",
        result.encode_utf16().count()
    );
    let formula = format!("=TEXT(A1,\"0;;;{}\")", "@".repeat(16));
    book.edit(&[(0, 0, 1, &formula)], LIMIT).unwrap();
    assert_eq!(
        book.display(0, 0, 1, LIMIT).unwrap().encode_utf16().count(),
        32000
    );
    let saved = book.to_json();
    assert!(book.edit(&[(0, 1, 1, &formula)], 20_000).is_err());
    assert_eq!(book.to_json(), saved);
}

#[test]
fn text_imports_plain_excel_formulas_and_preserves_result_types() {
    let input=crate::commands::structured::write_zip_stored(&[
        ("xl/workbook.xml",br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels",br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("_rels/.rels",include_bytes!("fixtures/workbook-root.rels")),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
        ("xl/worksheets/sheet1.xml",br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>12.5</v></c><c r="B1"><f>TEXT(A1,&quot;0000.00&quot;)</f></c><c r="C1"><f>ISTEXT(B1)</f></c></row><row r="2"><c r="A2" t="b"><v>1</v></c><c r="B2"><f>TEXT(A2,&quot;0&quot;)</f></c><c r="C2"><f>TYPE(B2)</f></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>FALSE</t></is></c><c r="B3"><f>TEXT(A3,&quot;0&quot;)</f></c><c r="C3"><f>ISTEXT(B3)</f></c></row></sheetData></worksheet>"#),
    ]);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    for (r, c, want) in [
        (0, 1, "0012.50"),
        (0, 2, "TRUE"),
        (1, 1, "TRUE"),
        (1, 2, "4"),
        (2, 1, "FALSE"),
        (2, 2, "TRUE"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    book.edit(&[(0, 0, 0, "123")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "0123.00");
}

#[test]
fn text_grouping_handles_unicode_masks_and_large_zero_padding() {
    let mut book = Spreadsheet::new();
    for pattern in ["0年0,0", "0😀0,0", "000年0,00"] {
        let formula = format!("=TEXT(12345,\"{pattern}\")");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        let result = book.display(0, 0, 0, LIMIT).unwrap();
        assert!(
            result.contains(if pattern.contains('年') {
                "年"
            } else {
                "😀"
            }),
            "{pattern}: {result}"
        );
    }
    let formula = format!("=TEXT(1,\"#,{}\")", "0".repeat(12000));
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    let result = book.display(0, 0, 0, LIMIT).unwrap();
    assert_eq!(result.len(), 15999);
    assert_eq!(result.chars().filter(|c| *c == ',').count(), 3999);
    assert!(result.ends_with(",001"));
}

#[test]
fn scientific_format_preserves_subnormal_mantissas_and_decimal_rounding() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "=1E-300/2E23"),
            (0, 1, 0, "=(1E-300/2E23)*3"),
            (0, 0, 1, "=TEXT(A1,\"0.00E+00\")"),
            (0, 1, 1, "=TEXT(A2,\"0.00E+00\")"),
            (0, 2, 1, "=TEXT(-A2,\"0.00E+00\")"),
            (0, 3, 1, "=TEXT(A1,\"0.0000E+00\")"),
            (0, 4, 1, "=TEXT(A1,\"0E+00\")"),
            (0, 5, 1, "=TEXT(1.005,\"0.00E+00\")"),
            (0, 6, 1, "=TEXT(2.675,\"0.00E+00\")"),
            (0, 7, 1, "=TEXT(9.995,\"0.00E+00\")"),
        ],
        LIMIT,
    )
    .unwrap();
    for r in 0..2 {
        b.sheets[0].cells.get_mut(&(r, 0)).unwrap().format = Some("0.00E+00".into());
    }
    let json = Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for restored in [&b, &json, &excel] {
        assert_eq!(restored.display(0, 0, 0, LIMIT).unwrap(), "4.94E-324");
        assert_eq!(restored.display(0, 1, 0, LIMIT).unwrap(), "1.48E-323");
        for (r, want) in [
            "4.94E-324",
            "1.48E-323",
            "-1.48E-323",
            "4.9407E-324",
            "5E-324",
            "1.01E+00",
            "2.68E+00",
            "1.00E+01",
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(restored.display(0, r, 1, LIMIT).unwrap(), want);
        }
    }
}

// The original IronCalc TEXT/TEXT.xlsx caches reject mixed date/number masks.
#[test]
fn text_rejects_mixed_date_number_masks_with_catchable_errors() {
    let mut book = Spreadsheet::new();
    for pattern in [
        "mm###", "0dd", "yyyy0", "hh#", "[h]0", "mm:ss?", "0AM/PM", "0.00dd",
    ] {
        let formula = format!("=TEXT(41181,\"{pattern}\")");
        book.edit(
            &[
                (0, 0, 0, &formula),
                (0, 0, 1, "=IFERROR(A1,\"Invalid format\")"),
                (0, 0, 2, "=ERROR.TYPE(A1)"),
            ],
            LIMIT,
        )
        .unwrap();
        assert!(
            matches!(book.cell(0, 0, 0).unwrap().value.as_ref(), Some(Value::Error(e)) if e == "#VALUE!"),
            "{formula}: {}",
            book.display(0, 0, 0, LIMIT).unwrap()
        );
        assert_eq!(
            book.display(0, 0, 1, LIMIT).unwrap(),
            "Invalid format",
            "{formula}"
        );
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "3", "{formula}");
    }
    for (formula, expected) in [
        (r##"=TEXT(41181,"""mm""00000")"##, "mm41181"),
        (r##"=TEXT(41181,"\m\m00000")"##, "mm41181"),
        (r##"=TEXT(1.5,"hh:mm:ss.000")"##, "12:00:00.000"),
        (r##"=TEXT(1.5,"[h]:mm:ss.000")"##, "36:00:00.000"),
        (
            r##"=TEXT(1.5,"yyyy-mm-dd hh:mm:ss.000")"##,
            "1900-01-01 12:00:00.000",
        ),
        (r##"=TEXT(41181,"[>0]yyyy-mm-dd;0.00")"##, "2012-09-29"),
        (r##"=TEXT(0,"[>0]yyyy-mm-dd;0.00")"##, "0.00"),
        (r##"=TEXT("hello","mm###")"##, "hello"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

// IronCalc f936620 formatter/test/test_time_rounding.rs (LICENSE.IronCalc).
// All seven groups retain their original values and assertions; this adapter
// exercises the formatter through TEXT, preserving typed formula errors.
fn format_time(value: f64, format: &str) -> String {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, &format!("=TEXT({value},\"{format}\")"))], LIMIT)
        .unwrap();
    book.display(0, 0, 0, LIMIT).unwrap()
}

// Excel rounds a date-time to the nearest second and then shows the units the
// format asks for. SheetJS's table of Excel's output for the time formats
// (test/times.tsv in SheetJS/ssf, 1,048,575 values in h, hh:mm, ss, [h], [m],
// [s] and more) follows this rule in every cell, and Excel's SECOND function
// rounds the same way.
//
// 18:58, as Ctrl+Shift+; stores it, is 0.7902777777777777: 68279.99999999999
// seconds, so cutting off the fraction showed 18:57 and 18:57:60.
#[test]
fn rounds_to_the_nearest_second() {
    let value = 0.790_277_777_777_777_7;
    assert_eq!(format_time(value, "h:mm"), "18:58");
    assert_eq!(format_time(value, "h:mm AM/PM"), "6:58 PM");
    assert_eq!(format_time(value, "h:mm:ss"), "18:58:00");
    assert_eq!(format_time(value, "hh:mm:ss AM/PM"), "06:58:00 PM");
}

// The seconds round, the minutes do not: 12:00:36 is 12:00 in h:mm. A time
// 0.4 seconds before a minute rounds up to it whether or not the format shows
// seconds: 12:00:59.6 is 12:01:00, and 12:00:59.4 stays 12:00:59.
#[test]
fn seconds_round_minutes_do_not() {
    assert_eq!(format_time(43_236.0 / 86_400.0, "h:mm"), "12:00");
    assert_eq!(format_time(43_259.6 / 86_400.0, "h:mm"), "12:01");
    assert_eq!(format_time(43_259.6 / 86_400.0, "h:mm:ss"), "12:01:00");
    assert_eq!(format_time(43_259.4 / 86_400.0, "h:mm"), "12:00");
    assert_eq!(format_time(43_259.4 / 86_400.0, "h:mm:ss"), "12:00:59");
}

// Elapsed time counts the rounded seconds: 25:59:59.6 is 26:00:00.
#[test]
fn elapsed_time() {
    let value = 93_599.6 / 86_400.0;
    assert_eq!(format_time(value, "[h]:mm"), "26:00");
    assert_eq!(format_time(value, "[h]:mm:ss"), "26:00:00");
    assert_eq!(format_time(59.6 / 86_400.0, "[mm]:ss"), "01:00");
    assert_eq!(format_time(59.6 / 86_400.0, "[ss]"), "60");
    assert_eq!(format_time(0.790_277_777_777_777_7, "[h]:mm"), "18:58");
}

// A time that rounds up to midnight is the next day: 2024-01-01 23:59:59.9996
// is 2024-01-02 00:00:00.
#[test]
fn rounding_carries_into_the_next_day() {
    let value = 45_292.999_999_995_37;
    assert_eq!(
        format_time(value, "yyyy-mm-dd hh:mm:ss"),
        "2024-01-02 00:00:00"
    );
    assert_eq!(format_time(value, "m/d/yyyy h:mm"), "1/2/2024 0:00");
    assert_eq!(format_time(value, "h:mm"), "0:00");
    assert_eq!(format_time(value, "[h]:mm"), "1087032:00");
}

// `m` and `mm` just before the seconds are minutes, not months: 00:59:59.6
// rounds to 01:00:00, which is 00:00 in mm:ss.
#[test]
fn minutes_before_seconds() {
    assert_eq!(format_time(3_599.6 / 86_400.0, "mm:ss"), "00:00");
    assert_eq!(format_time(754.0 / 86_400.0, "mm:ss"), "12:34");
    assert_eq!(format_time(754.0 / 86_400.0, "m:ss"), "12:34");
    // A month is still a month
    assert_eq!(format_time(45_292.0, "mm/dd/yyyy"), "01/01/2024");
}

// The fraction of a second the format shows is rounded, not the second:
// 12:00:59.6 is 12:00:59.6 in h:mm:ss.0
#[test]
fn fractions_of_a_second() {
    let value = 43_259.6 / 86_400.0;
    assert_eq!(format_time(value, "h:mm:ss.0"), "12:00:59.6");
    assert_eq!(format_time(value, "h:mm:ss.00"), "12:00:59.60");
    assert_eq!(
        format_time(43_259.96 / 86_400.0, "h:mm:ss.00"),
        "12:00:59.96"
    );
    assert_eq!(format_time(43_259.96 / 86_400.0, "h:mm:ss.0"), "12:01:00.0");
    assert_eq!(format_time(1.234 / 86_400.0, "[ss].000"), "01.234");
    assert_eq!(format_time(1.234 / 86_400.0, "mm:ss.00"), "00:01.23");
}

// A time on 9999-12-31 that rounds up to midnight is past the last date, even
// when the format only shows the time.
#[test]
fn rounding_past_the_last_date() {
    let value = 2_958_465.0 + 86_399.6 / 86_400.0;
    assert_eq!(format_time(value, "h:mm:ss"), "#VALUE!");
    assert_eq!(
        format_time(2_958_465.0 + 86_399.4 / 86_400.0, "h:mm:ss"),
        "23:59:59"
    );
}

#[test]
fn time_rounding_calendar_limit_preserves_precision_error_types_and_both_epochs() {
    for (date1904, last_day) in [(false, 2_958_465), (true, 2_957_003)] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        let high = format!("={last_day}+86399.6/86400");
        let low = format!("={last_day}+86399.4/86400");
        let milli_high = format!("={last_day}+86399.9996/86400");
        let milli_low = format!("={last_day}+86399.9994/86400");
        book.edit(
            &[
                (0, 0, 0, &high),
                (0, 1, 0, &low),
                (0, 3, 0, &milli_high),
                (0, 4, 0, &milli_low),
                (0, 0, 1, "=TEXT(A1,\"h:mm:ss\")"),
                (0, 1, 1, "=TEXT(A2,\"h:mm:ss\")"),
                (0, 2, 1, "=TEXT(A1,\"h:mm:ss.0\")"),
                (0, 3, 1, "=TEXT(A4,\"h:mm:ss.000\")"),
                (0, 4, 1, "=TEXT(A5,\"h:mm:ss.000\")"),
                (0, 0, 2, "=IFERROR(B1,\"Outside calendar\")"),
                (0, 0, 3, "=ERROR.TYPE(B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        for book in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            for row in [0, 3] {
                assert!(
                    matches!(book.cell(0,row,1).unwrap().value.as_ref(), Some(Value::Error(e)) if e == "#VALUE!")
                );
            }
            for (row, column, expected) in [
                (1, 1, "23:59:59"),
                (2, 1, "23:59:59.6"),
                (4, 1, "23:59:59.999"),
                (0, 2, "Outside calendar"),
                (0, 3, "3"),
            ] {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    expected,
                    "1904={date1904} {row},{column}"
                );
            }
        }
    }
}

// Original non-ignored IronCalc f936620 formatter/test/{test_en_examples,
// test_scientific}.rs cases (LICENSE.IronCalc). Locale construction is replaced
// by the C-locale Rust formatter; input values and expectations are unchanged.
fn format_mask(value: f64, format: &str) -> String {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, &value.to_string())], LIMIT).unwrap();
    book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some(format.into());
    book.display(0, 0, 0, LIMIT).unwrap()
}

#[test]
fn format_0() {
    let r1 = format_mask(5.6, "0");
    let r2 = format_mask(0.2, "0");
    let r3 = format_mask(123.0, "0");

    assert_eq!(r1, "6");
    assert_eq!(r2, "0");
    assert_eq!(r3, "123");
}

#[test]
fn format_0_00() {
    let r1 = format_mask(5.6, "0.00");
    let r2 = format_mask(0.2, "0.00");
    let r3 = format_mask(123.456, "0.00");

    assert_eq!(r1, "5.60");
    assert_eq!(r2, "0.20");
    assert_eq!(r3, "123.46");
}

#[test]
fn format_hash_group_0() {
    let r1 = format_mask(1234.0, "#,##0");
    let r2 = format_mask(12.0, "#,##0");
    let r3 = format_mask(0.4, "#,##0");

    assert_eq!(r1, "1,234");
    assert_eq!(r2, "12");
    assert_eq!(r3, "0");
}

#[test]
fn format_hash_group_0_00() {
    let r1 = format_mask(1234.5, "#,##0.00");
    let r2 = format_mask(12.0, "#,##0.00");
    let r3 = format_mask(0.456, "#,##0.00");

    assert_eq!(r1, "1,234.50");
    assert_eq!(r2, "12.00");
    assert_eq!(r3, "0.46");
}

#[test]
fn format_hash_group_0_hashhashhash() {
    let r1 = format_mask(1234.5678, "#,##0.###");
    let r2 = format_mask(12.3, "#,##0.###");
    let r3 = format_mask(0.5, "#,##0.###");

    assert_eq!(r1, "1,234.568");
    assert_eq!(r2, "12.3");
    assert_eq!(r3, "0.5");
}

#[test]
fn format_0_percent() {
    let r1 = format_mask(0.256, "0%");
    let r2 = format_mask(1.0, "0%");
    let r3 = format_mask(0.004, "0%");

    assert_eq!(r1, "26%");
    assert_eq!(r2, "100%");
    assert_eq!(r3, "0%");
}

#[test]
fn format_0_00_percent() {
    let r1 = format_mask(0.256, "0.00%");
    let r2 = format_mask(1.0, "0.00%");
    let r3 = format_mask(0.004, "0.00%");

    assert_eq!(r1, "25.60%");
    assert_eq!(r2, "100.00%");
    assert_eq!(r3, "0.40%");
}

#[test]
fn format_thousands_scale() {
    let r1 = format_mask(1_234_567.0, "#,##0,");
    let r2 = format_mask(1_500.0, "#,##0,");
    let r3 = format_mask(999.0, "#,##0,");

    assert_eq!(r1, "1,235");
    assert_eq!(r2, "2");
    assert_eq!(r3, "1");
}

#[test]
fn format_millions_scale_integer() {
    let r1 = format_mask(1_234_567.0, "#,##0,,");
    let r2 = format_mask(2_510_000.0, "#,##0,,");
    let r3 = format_mask(12_345_678.0, "#,##0,,");

    assert_eq!(r1, "1");
    assert_eq!(r2, "3");
    assert_eq!(r3, "12");
}

#[test]
fn format_hash_only() {
    let r1 = format_mask(0.0, "#");
    let r2 = format_mask(12.0, "#");
    let r3 = format_mask(0.6, "#");

    assert_eq!(r1, ""); // blank for zero
    assert_eq!(r2, "12");
    assert_eq!(r3, "1");
}

#[test]
fn format_aaa0() {
    let r1 = format_mask(7.0, "###0");
    let r2 = format_mask(0.4, "###0");
    let r3 = format_mask(1234.0, "###0");

    assert_eq!(r1, "7");
    assert_eq!(r2, "0");
    assert_eq!(r3, "1234");
}

#[test]
fn format_0_hashhashhash() {
    let r1 = format_mask(1.2346, "0.###");
    let r2 = format_mask(1.2, "0.###");
    let r3 = format_mask(0.05, "0.###");

    assert_eq!(r1, "1.235");
    assert_eq!(r2, "1.2");
    assert_eq!(r3, "0.05");
}

#[test]
fn format_hash_group_0_0hash() {
    let r1 = format_mask(1234.567, "#,##0.0#");
    let r2 = format_mask(1234.5, "#,##0.0#");
    let r3 = format_mask(12.0, "#,##0.0#");

    assert_eq!(r1, "1,234.57");
    assert_eq!(r2, "1,234.5");
    assert_eq!(r3, "12.0");
}

#[test]
fn format_scientific() {
    let r1 = format_mask(12_345.1, "0.###E+00");
    let r2 = format_mask(0.0123, "0.###E+00");
    let r3 = format_mask(1_000.0, "0.###E+00");

    assert_eq!(r1, "1.235E+04");
    assert_eq!(r2, "1.23E-02");
    assert_eq!(r3, "1.E+03");
}

#[test]
fn format_0_hashhash_percent() {
    let r1 = format_mask(0.256, "0.##%");
    let r2 = format_mask(1.0, "0.##%");
    let r3 = format_mask(0.0043, "0.##%");

    assert_eq!(r1, "25.6%");
    assert_eq!(r2, "100.%");
    assert_eq!(r3, "0.43%");
}

#[test]
fn format_millions_scale_decimal() {
    let r1 = format_mask(1_234_567.0, "#,##0,,.0#");
    let r2 = format_mask(12_000_000.0, "#,##0,,.0#");
    let r3 = format_mask(987_654_321.0, "#,##0,,.0#");

    assert_eq!(r1, "1.23");
    assert_eq!(r2, "12.0");
    assert_eq!(r3, "987.65");
}

#[test]
fn scientific_minus_negative() {
    let b = format_mask(0.000002, "0.00E-00");
    assert_eq!(b, "2.00E-06");
}

#[test]
fn scientific_minus_positive() {
    let b = format_mask(2_000_000.0, "0.00E-00");
    assert_eq!(b, "2.00E06");
}

#[test]
fn scientific_positive() {
    let b = format_mask(2_000_000.0, "0.00E+00");
    assert_eq!(b, "2.00E+06");
}

#[test]
fn scientific_negative() {
    let b = format_mask(0.000002, "0.00E+00");
    assert_eq!(b, "2.00E-06");
}

#[test]
fn inferred_percent_masks_keep_input_precision_without_stray_decimal_points() {
    let mut book = Spreadsheet::new();
    let inputs = ["25%", "-25%", "12.5%", "1.005%", "0.00000000001%", "0%"];
    for (row, input) in inputs.iter().enumerate() {
        book.edit(&[(0, row, 0, input)], LIMIT).unwrap();
    }
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, expected) in inputs.iter().enumerate() {
            assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), *expected);
        }
    }
}

#[test]
fn general_tokens_respect_literals_sections_conditions_and_signs() {
    check_number_masks(&[
        ("General;[Red]-General", -5., "-5"),
        ("General;General", -5., "5"),
        ("General\" units\"", 5., "5 units"),
        ("General\" units\"", -5., "-5 units"),
        ("\"€\"General", -5., "-€5"),
        ("[<0](General);General", -5., "(5)"),
        ("\"General\"0", 5., "General5"),
        ("\\G\\e\\n\\e\\r\\a\\l", 5., "General"),
        ("General;[Red](General);\"zero\"", -5., "(5)"),
        ("General;[Red](General);\"zero\"", 0., "zero"),
    ]);
}

#[test]
fn trailing_commas_scale_numbers_but_keep_grouping_and_escaped_commas() {
    check_number_masks(&[
        ("#,##0,", 1234567., "1,235"),
        ("#,##0,", -1234567., "-1,235"),
        ("0.0,,\"M\"", 1234567., "1.2M"),
        ("0.00,,\" million\"", 1234567., "1.23 million"),
        ("0.0,", 999950., "1000.0"),
        ("0.0,%", 1234., "123.4%"),
        ("0\\,", 1234., "1234,"),
        ("0\",\"", 1234., "1234,"),
        ("0\"x\",", 1234., "1234x,"),
        ("0,;[Red](0,);\"zero\"", -1234., "(1)"),
        ("0,;[Red](0,);\"zero\"", 0., "zero"),
    ]);
}

#[test]
fn scientific_formats_use_integer_placeholder_count_and_exponent_sign_mask() {
    check_number_masks(&[
        ("##0.0E+0", 12345.67, "12.3E+3"),
        ("000E+00", 12345.67, "012E+03"),
        ("00.0E-00", 0.123, "12.3E-02"),
        ("##0.0E-0", 12345.67, "12.3E3"),
        ("0.00E-00", 12.34, "1.23E01"),
        ("0.00E-00", 1.234, "1.23E00"),
        ("0.00E-00", 0.1234, "1.23E-01"),
        ("##0.0E+0", 999999.9, "1000.0E+3"),
        ("0.00E+00", 9.995, "1.00E+01"),
        ("0.00E+00", -2.155, "-2.16E+00"),
        ("0.000E+000", 2.33e-321, "2.332E-321"),
        ("0.0000E+00", 5e-324, "4.9407E-324"),
        ("00.0E+00", 0., "00.0E+00"),
        ("##0.0E+0", 1e-258, "1.0E-258"),
        ("00.000E-00", 1e-272, "01.000E-272"),
    ]);
}

#[test]
fn optional_digits_preserve_padding_literals_and_placeholder_positions() {
    check_number_masks(&[
        ("0?", 0., "0 "),
        ("0?", 1., "01"),
        ("0??", 1., "0 1"),
        ("0#0#", 0., "00"),
        ("0#0#", 1., "001"),
        ("0###", 1., "01"),
        ("0.0?", 1.5, "1.5 "),
        ("#.?00", 1., "1. 00"),
        ("#.????0", -10.29, "-10.29  0"),
        ("#.????0", 0.01, ".01  0"),
        ("#.##0", 0., ".0"),
        ("#.##0", 0.01, ".010"),
        ("#.##0", 0.3, ".30"),
        ("#.#x#0", 1., "1.x0"),
        ("#.??x?0", 0.01, ".01x 0"),
        ("#.#", 0., "."),
        (".0", 1234., "1234.0"),
        ("\" \".0", 1234., " 1234.0"),
        ("???,???", 1234., "  1,234"),
        ("000-00-0000", 123456789., "123-45-6789"),
        ("0.00", 1.005, "1.01"),
        ("0.00", -2.675, "-2.68"),
        ("0.00", -0.001, "0.00"),
        ("0.??", 1.999, "2.  "),
        ("0\\/0", 12., "1/2"),
        ("0,##0", 1., "0,1"),
        ("0.00E+0#", 12., "1.20E+01"),
        ("0.0E+??#", 10., "1.0E+  1"),
        ("0.0E+0??", 10., "1.0E+0 1"),
    ]);
}

#[test]
fn fraction_masks_support_mixed_improper_fixed_and_hidden_fractions() {
    check_number_masks(&[
        ("# ?/?", 2.5, "2 1/2"),
        ("/", 1., "/"),
        ("0/", 1., "1/"),
        ("/0", 1., "/1"),
        ("# ?/?", 1., "1    "),
        ("# ?/?", 0., "0    "),
        ("# ?/?", 0.01, "0    "),
        ("# ?/?", -0.01, "-0    "),
        // GOffice 0.10.62 uses bounded convergents and omits a zero whole part.
        ("# ?/?", 0.3, "1/3"),
        ("# ?/?", 1.3, "1 1/3"),
        ("# ?/?", 2.3, "2 1/3"),
        ("# ?/?", 12.3, "12 1/3"),
        ("# ??/??", -1.2, "-1  1/5 "),
        ("# ??/??", 12.3, "12  3/10"),
        ("# ???/???", 123.45, "123   9/20 "),
        ("??/??", 2.5, " 5/2 "),
        ("??/??", 0., " 0/1 "),
        ("0/0", 1., "1/1"),
        ("0/0", 0.01, "0/1"),
        ("# 0/0", 1., "1 0/1"),
        ("# 0/0", 0., "0/1"),
        ("# ?/10", 12.3, "12 3/10"),
        ("# ??/16", 1.25, "1  4/16"),
        ("# ?/2", 1.9, "2    "),
        ("# ?/?\" kg\"", 1., "1     kg"),
        ("# #/#", 1., "1"),
        ("# ?? / ?????????", 0.123251512342345, "101580978 / 824176321"),
        ("# ?/?;[Red](# ?/?)", -2.5, "(2 1/2)"),
        ("# ?/?,", 2500., "2 1/2"),
        ("# ?/?%", 0.025, "2 1/2%"),
        // Tiny values round within the denominator mask instead of becoming 1/1.
        ("# ?/?", 1e-20, "0    "),
        ("?/16", 0., "0/16"),
        ("?/16", 0.01, "0/16"),
        ("0/000", 1., "1/001"),
        ("?/?0", 2.5, "5/2 "),
        ("# 0/??", 1., "1 0/1 "),
        ("# #/?", 1., "1   "),
        ("# ?/#", 1., "1   "),
        ("?/?", 1e-20, "0/1"),
        ("# ?/?", 5e-324, "0    "),
        ("?/?", 1e20, "100000000000000000000/1"),
    ]);
}

// Regression cases carried with the Rust Univer/numfmt formatter port. Keep
// display, TEXT, editing precision, and Excel serialization on the same path.
fn check_number_masks(cases: &[(&str, f64, &str)]) {
    let mut book = Spreadsheet::new();
    for (row, &(mask, value, _)) in cases.iter().enumerate() {
        book.edit(&[(0, row, 0, &value.to_string())], LIMIT)
            .unwrap();
        book.sheets[0].cells.get_mut(&(row, 0)).unwrap().format = Some(mask.into());
        let formula = format!("=TEXT(A{},\"{}\")", row + 1, mask.replace('"', "\"\""));
        book.edit(&[(0, row, 1, &formula)], LIMIT).unwrap();
    }
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for book in [&book, &restored] {
        for (row, &(mask, value, expected)) in cases.iter().enumerate() {
            for column in 0..2 {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    expected,
                    "{mask}: {value}, column {column}"
                );
            }
            assert!(
                matches!(book.cell(0, row, 0).unwrap().value, Some(Value::Number(n)) if n == value)
            );
            assert_eq!(book.input(0, row, 0).parse::<f64>().unwrap(), value);
        }
    }
}

#[test]
fn xlsx_builtin_currency_fraction_and_accounting_formats_round_trip() {
    use crate::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let cases = [
        (5, "$1,235 ", "($1,235)", "$0 "),
        (6, "$1,235 ", "($1,235)", "$0 "),
        (7, "$1,234.50 ", "($1,234.50)", "$0.00 "),
        (8, "$1,234.50 ", "($1,234.50)", "$0.00 "),
        (12, "1234 1/2", "-1234 1/2", "0    "),
        (13, "1234  1/2 ", "-1234  1/2 ", "0      "),
        (37, "1,235 ", "(1,235)", "0 "),
        (38, "1,235 ", "(1,235)", "0 "),
        (39, "1,234.50", "(1,234.50)", "0.00"),
        (40, "1,234.50", "(1,234.50)", "0.00"),
        (41, " 1,235 ", " (1,235)", " - "),
        (42, " $1,235 ", " $(1,235)", " $- "),
        (43, " 1,234.50 ", " (1,234.50)", " -   "),
        (44, " $1,234.50 ", " $(1,234.50)", " $-   "),
    ];
    let mut book = Spreadsheet::new();
    for (row, _) in cases.iter().enumerate() {
        for (col, n) in [1234.5, -1234.5, 0.].into_iter().enumerate() {
            book.edit(&[(0, row, col, &n.to_string())], LIMIT).unwrap();
            book.sheets[0].cells.get_mut(&(row, col)).unwrap().format =
                Some(format!("0.00\"builtin{row}\""));
        }
    }
    let mut entries = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let styles = entries
        .iter_mut()
        .find(|e| e.name == "xl/styles.xml")
        .unwrap();
    let mut xml = String::from_utf8(styles.content.clone()).unwrap();
    for (row, &(id, ..)) in cases.iter().enumerate() {
        let marker = format!("formatCode=\"0.00&quot;builtin{row}&quot;\"");
        let marker_start = xml.find(&marker).unwrap();
        let tag_start = xml[..marker_start].rfind("<numFmt ").unwrap();
        let tag_end = marker_start + xml[marker_start..].find("/>").unwrap() + 2;
        let old = xml[tag_start..tag_end]
            .split("numFmtId=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .to_owned();
        xml.replace_range(tag_start..tag_end, "");
        xml = xml.replace(
            &format!("numFmtId=\"{old}\""),
            &format!("numFmtId=\"{id}\""),
        );
    }
    // No custom number formats are needed to interpret built-in IDs.
    let start = xml.find("<numFmts").unwrap();
    let end = xml.find("</numFmts>").unwrap() + "</numFmts>".len();
    xml.replace_range(start..end, "");
    styles.content = xml.into_bytes();
    let imported = Spreadsheet::import_xlsx(&serialize_zip_archive(&entries), LIMIT).unwrap();
    let exported = imported.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
    for (row, &(_, positive, negative, zero)) in cases.iter().enumerate() {
        for (column, expected) in [positive, negative, zero].into_iter().enumerate() {
            for book in [&imported, &reopened] {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    expected,
                    "builtin {} column {column}",
                    cases[row].0
                );
            }
        }
    }
    let xml = parse_zip_archive(&exported)
        .unwrap()
        .into_iter()
        .find(|e| e.name == "xl/styles.xml")
        .unwrap();
    let xml = String::from_utf8(xml.content).unwrap();
    for (id, ..) in cases {
        assert!(xml.contains(&format!("numFmtId=\"{id}\"")));
    }
}
