use super::Spreadsheet;
use crate::commands::structured::{read_office_archive, write_zip_stored};

// Original fixture using the wrapper syntax observed in Google's public SPLIT
// example export (support.google.com/docs/answer/3094136). No remote test input.
const INPUT: &[u8] = include_bytes!("fixtures/google-formula-wrappers.xlsx");
const LIMIT: usize = 10_000_000;

#[test]
fn google_formula_recovery_bounds_large_string_literals() {
    let formula = format!("LEN(\"\"{}\"\")", "x".repeat(10_000));
    let bytes = change_sheet("COUNTUNIQUE({1,1,2})", &formula);
    let book = Spreadsheet::import_xlsx(&bytes, 1_000_000).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "10000");
    assert!(Spreadsheet::import_xlsx(&bytes, 20_000).is_err());
}

#[test]
fn google_nonliteral_fallbacks_survive_bounded_recognition() {
    let arguments = (1..=100)
        .map(|i| i.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let bytes = change_sheet(
        r#"IFERROR(__xludf.DUMMYFUNCTION("COUNTUNIQUE({1,1,2})"),2)"#,
        &format!(r#"IFERROR(__xludf.DUMMYFUNCTION("COUNTUNIQUE({{1,1,2}})"),SUM({arguments}))"#),
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert!(book.input(0, 3, 0).contains("DUMMYFUNCTION"));
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "5050");
}

fn change_sheet(from: &str, to: &str) -> Vec<u8> {
    let mut parts = read_office_archive(INPUT);
    let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
    *sheet = String::from_utf8(sheet.clone())
        .unwrap()
        .replace(from, to)
        .into_bytes();
    write_zip_stored(
        &parts
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    )
}

#[test]
fn google_wrappers_restore_live_formulas_and_generated_spills() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    assert_eq!(book.input(0, 1, 2), "=SPLIT(A2, \":\")");
    assert_eq!(book.input(0, 3, 0), "=COUNTUNIQUE({1,1,2})");
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "London!");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "London");
    assert!(book.sheets[0].cells[&(1, 3)].formula.is_none());
    assert!(book.sheets[0].cells[&(1, 3)].style.is_some());
    assert_eq!(book.display(0, 5, 0, LIMIT).unwrap(), "Retained orphan");
    book.edit(&[(0, 1, 0, "Mina:Tokyo:Japan")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "Tokyo!");
    assert_eq!(book.display(0, 1, 4, LIMIT).unwrap(), "Japan");
    book.edit(&[(0, 1, 0, "Grace")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "Grace");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "");
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "!");
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        reopened.edit(&[(0, 1, 0, "Lin:Paris")], LIMIT).unwrap();
        assert_eq!(reopened.display(0, 1, 1, LIMIT).unwrap(), "Paris!");
        assert_eq!(reopened.display(0, 1, 3, LIMIT).unwrap(), "Paris");
        assert_eq!(reopened.display(0, 5, 0, LIMIT).unwrap(), "Retained orphan");
    }
}

#[test]
fn google_restored_spills_do_not_replace_authored_content() {
    let bytes = change_sheet(
        "IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),\"London\")",
        "\"Keep this formula\"",
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "Keep this formula");
}

#[test]
fn google_wrapper_recognition_preserves_malformed_and_nonliteral_calls() {
    for source in [
        "IFERROR(__xludf.DUMMYFUNCTION(A2),\"Ada\")",
        r#"IFERROR(__xludf.DUMMYFUNCTION("SPLIT(A2, "":"")",1),"Ada")"#,
        r#"IFERROR(__xludf.DUMMYFUNCTION("SPLIT(A2, "":"")"),D2)"#,
    ] {
        let bytes = change_sheet(
            "IFERROR(__xludf.DUMMYFUNCTION(\"SPLIT(A2, \"\":\"\")\"),\"Ada\")",
            source,
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert!(book.input(0, 1, 2).contains("DUMMYFUNCTION"));
        assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "London");
    }
}

#[test]
fn google_import_restores_quoted_text_and_preserves_error_results() {
    let bytes = change_sheet("COUNTUNIQUE({1,1,2})", "SPLIT(\"\"a,quoted\"\",\"\",\"\")");
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "a");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "quoted");
    let bytes = change_sheet("COUNTUNIQUE({1,1,2})", "GOOGLEFINANCE(\"\"NASDAQ:GOOG\"\")");
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert!(book.input(0, 3, 0).contains("GOOGLEFINANCE"));
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "#N/A");
}

#[test]
fn google_generated_cells_accept_typed_stale_caches_and_schedule_readers() {
    for fallback in ["-5", "TRUE", "FALSE()", "#N/A", "\"Stale cache\""] {
        let bytes = change_sheet(
            r#"IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"London")"#,
            &format!(r#"IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),{fallback})"#),
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(
            book.display(0, 1, 1, LIMIT).unwrap(),
            "London!",
            "{fallback}"
        );
        assert_eq!(
            book.display(0, 1, 3, LIMIT).unwrap(),
            "London",
            "{fallback}"
        );
        assert!(
            book.sheets[0].cells[&(1, 3)].formula.is_none(),
            "{fallback}"
        );
    }
}

#[test]
fn google_orphaned_generated_cells_keep_typed_values() {
    for (fallback, expected) in [
        ("-5", "-5"),
        ("TRUE", "TRUE"),
        ("FALSE()", "FALSE"),
        ("#N/A", "#N/A"),
    ] {
        let bytes = change_sheet(
            r#"IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"Retained orphan")"#,
            &format!(r#"IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),{fallback})"#),
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(
            book.display(0, 5, 0, LIMIT).unwrap(),
            expected,
            "{fallback}"
        );
        let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(
            reopened.display(0, 5, 0, LIMIT).unwrap(),
            expected,
            "{fallback}"
        );
    }
}

#[test]
fn google_blocked_spills_keep_generated_caches_until_obstruction_is_removed() {
    let mut parts = read_office_archive(INPUT);
    let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
    *sheet = String::from_utf8(sheet.clone())
        .unwrap()
        .replace("Ada:London", "Ada:London:UK")
        .replace(
            "<v>London</v></c></row>",
            "<v>London</v></c><c r=\"E2\" t=\"inlineStr\"><is><t>Protected</t></is></c></row>",
        )
        .into_bytes();
    let bytes = write_zip_stored(
        &parts
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "London");
    assert_eq!(book.display(0, 1, 4, LIMIT).unwrap(), "Protected");
    book.edit(&[(0, 1, 4, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 4, LIMIT).unwrap(), "UK");
    assert!(book.sheets[0].cells[&(1, 3)].formula.is_none());
}

#[test]
fn google_wrapped_named_formulas_recalculate() {
    let mut parts = read_office_archive(INPUT);
    let workbook = parts.get_mut("xl/workbook.xml").unwrap();
    *workbook=String::from_utf8(workbook.clone()).unwrap().replace("</workbook>",
        "<definedNames><definedName name=\"LiveCount\">IFERROR(__xludf.DUMMYFUNCTION(\"COUNTUNIQUE(Contacts!$A$2:$A$3)\"),99)</definedName></definedNames></workbook>").into_bytes();
    let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
    *sheet = String::from_utf8(sheet.clone())
        .unwrap()
        .replace(
            "IFERROR(__xludf.DUMMYFUNCTION(\"COUNTUNIQUE({1,1,2})\"),2)",
            "LiveCount",
        )
        .into_bytes();
    let bytes = write_zip_stored(
        &parts
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "1");
    book.edit(&[(0, 2, 0, "Lin:Paris")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "2");
}

#[test]
fn google_wrapper_text_inside_a_literal_is_not_a_generated_cell() {
    let bytes = change_sheet(
        r#"IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),"London")"#,
        r#""IFERROR(__xludf.DUMMYFUNCTION(""""""COMPUTED_VALUE""""""),""London"")""#,
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "#SPILL!");
    assert!(
        book.display(0, 1, 3, LIMIT)
            .unwrap()
            .contains("DUMMYFUNCTION")
    );
}

#[test]
fn google_formula_recovery_handles_shared_reference_offsets() {
    let bytes = change_sheet(
        "<f>IFERROR(__xludf.DUMMYFUNCTION(\"SPLIT(A2, \"\":\"\")\"),\"Ada\")</f>",
        "<f t=\"shared\" si=\"0\" ref=\"C2:C3\">IFERROR(__xludf.DUMMYFUNCTION(\"SPLIT(A2, \"\":\"\")\"),\"Ada\")</f>",
    );
    let mut parts = read_office_archive(&bytes);
    let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
    *sheet=String::from_utf8(sheet.clone()).unwrap().replace("<row r=\"4\">", "<row r=\"3\"><c r=\"A3\" t=\"inlineStr\"><is><t>Lin:Paris</t></is></c><c r=\"C3\" t=\"str\"><f t=\"shared\" si=\"0\"/><v>Lin</v></c></row><row r=\"4\">").into_bytes();
    let bytes = write_zip_stored(
        &parts
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 2, LIMIT).unwrap(), "Lin");
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "Paris");
    assert_eq!(book.input(0, 2, 2), "=SPLIT(A3, \":\")");
}

#[test]
fn google_recovered_sort_normalizes_editor_syntax_before_excel_parsing() {
    let bytes = change_sheet("COUNTUNIQUE({1,1,2})", "SORT({1;2},1,ISBLANK(Z1))");
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "1");
    assert_eq!(book.display(0, 4, 0, LIMIT).unwrap(), "2");
    book.edit(&[(0, 0, 25, "descending")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "2");
    assert_eq!(book.display(0, 4, 0, LIMIT).unwrap(), "1");
    let mut reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    reopened.edit(&[(0, 0, 25, "")], LIMIT).unwrap();
    assert_eq!(reopened.display(0, 3, 0, LIMIT).unwrap(), "1");
    assert_eq!(reopened.display(0, 4, 0, LIMIT).unwrap(), "2");
}

#[test]
fn google_recovered_block_arrays_preserve_input_and_live_references() {
    for formula in [
        r#"SPARKLINE({H1,I1},{"charttype","bar";"max",SUM(H1,I1)})"#,
        r#"SPARKLINE(H1:I1,{H2,I2;H3,I3})"#,
        r#"SPARKLINE(H1:I1,{H2:H3,I2:I3})"#,
    ] {
        let bytes = change_sheet("COUNTUNIQUE({1,1,2})", &formula.replace('"', "\"\""));
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        book.edit(
            &[
                (0, 0, 7, "2"),
                (0, 0, 8, "3"),
                (0, 1, 7, "charttype"),
                (0, 1, 8, "bar"),
                (0, 2, 7, "max"),
                (0, 2, 8, "=SUM(H1:I1)"),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.input(0, 3, 0), format!("={formula}"));
        let chart = book
            .formula_sparkline(0, 3, 0)
            .unwrap_or_else(|| panic!("{formula}: {}", book.display(0, 3, 0, LIMIT).unwrap()));
        assert_eq!(chart.kind, super::SparklineKind::Bar);
        assert_eq!(chart.points, [[0., 2.], [1., 3.]]);
        assert_eq!(
            chart.options.get("max"),
            Some(&super::SparklineOption::Number(5.))
        );
        for mut reopened in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            reopened.edit(&[(0, 0, 7, "7")], LIMIT).unwrap();
            let chart = reopened.formula_sparkline(0, 3, 0).unwrap();
            assert_eq!(chart.points, [[0., 7.], [1., 3.]]);
            assert_eq!(
                chart.options.get("max"),
                Some(&super::SparklineOption::Number(10.))
            );
        }
    }
}

#[test]
fn google_recovered_block_arrays_apply_shared_reference_offsets() {
    let bytes = change_sheet(
        "<f>IFERROR(__xludf.DUMMYFUNCTION(\"SPLIT(A2, \"\":\"\")\"),\"Ada\")</f>",
        "<f t=\"shared\" si=\"0\" ref=\"C2:C3\">IFERROR(__xludf.DUMMYFUNCTION(\"SUM({LEN(A2),1})\"),0)</f>",
    );
    let mut parts = read_office_archive(&bytes);
    let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
    *sheet=String::from_utf8(sheet.clone()).unwrap().replace("<row r=\"4\">","<row r=\"3\"><c r=\"A3\" t=\"inlineStr\"><is><t>Lin:Paris</t></is></c><c r=\"C3\"><f t=\"shared\" si=\"0\"/><v>0</v></c></row><row r=\"4\">").into_bytes();
    let bytes = write_zip_stored(
        &parts
            .iter()
            .map(|(n, b)| (n.as_str(), b.as_slice()))
            .collect::<Vec<_>>(),
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "11");
    assert_eq!(book.display(0, 2, 2, LIMIT).unwrap(), "10");
    assert_eq!(book.input(0, 1, 2), "=SUM({LEN(A2),1})");
    assert_eq!(book.input(0, 2, 2), "=SUM({LEN(A3),1})");
}

#[test]
fn ordinary_excel_arrays_are_not_reinterpreted_as_google_blocks() {
    let bytes = change_sheet(
        r#"IFERROR(__xludf.DUMMYFUNCTION("COUNTUNIQUE({1,1,2})"),2)"#,
        "SUM({LEN(A2),1})",
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    // Native error tokens and the editor-facing mapping both reject the array.
    assert!(matches!(
        book.display(0, 3, 0, LIMIT).unwrap().as_str(),
        "Err:539" | "#VALUE!"
    ));
}

#[test]
fn google_recovered_block_arrays_in_names_and_fixed_arrays_recalculate() {
    let bytes = change_sheet(
        r#"<f>IFERROR(__xludf.DUMMYFUNCTION("COUNTUNIQUE({1,1,2})"),2)</f>"#,
        r#"<f t="array" ref="A4:B4">IFERROR(__xludf.DUMMYFUNCTION("{LEN(A2),LEN(A3)}"),0)</f>"#,
    );
    let mut parts = read_office_archive(&bytes);
    let workbook = parts.get_mut("xl/workbook.xml").unwrap();
    *workbook = String::from_utf8(workbook.clone()).unwrap().replace("</workbook>",
        r#"<definedNames><definedName name="LiveLength">IFERROR(__xludf.DUMMYFUNCTION("SUM({LEN(Contacts!$A$2),1})"),0)</definedName></definedNames></workbook>"#).into_bytes();
    let bytes = write_zip_stored(
        &parts
            .iter()
            .map(|(n, b)| (n.as_str(), b.as_slice()))
            .collect::<Vec<_>>(),
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.input(0, 3, 0), "={LEN(A2),LEN(A3)}");
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "10");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "0");
    book.edit(&[(0, 0, 7, "=LiveLength"), (0, 2, 0, "Lin:Paris")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 7, LIMIT).unwrap(), "11");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "9");
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        reopened.edit(&[(0, 1, 0, "Mina")], LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 7, LIMIT).unwrap(), "5");
        assert_eq!(reopened.display(0, 3, 0, LIMIT).unwrap(), "4");
    }
}

#[test]
fn google_recovered_block_arrays_in_calculated_columns_stay_live() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Input"),
            (0, 0, 1, "Output"),
            (0, 1, 0, "7"),
            (0, 2, 0, "9"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Orders", [0, 0, 2, 1], LIMIT).unwrap();
    book.set_calculated_column(
        0,
        1,
        r#"IFERROR(__xludf.DUMMYFUNCTION("SUM({[@Input],1})"),0)"#,
        false,
        LIMIT,
    )
    .unwrap();
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "8");
    assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "10");
    book.edit(&[(0, 1, 0, "14")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "15");
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 1, 1, LIMIT).unwrap(), "15");
    assert!(
        !reopened.options.tables[0].calculated_columns[&1]
            .formula
            .contains("DUMMYFUNCTION")
    );
}
