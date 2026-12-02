use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;

// Sheets documents row-major range concatenation explicitly:
// https://support.google.com/docs/answer/3094123
#[test]
fn sheets_concatenate_joins_ranges_arrays_and_scalar_arguments_in_row_order() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "a"),
            (0, 0, 1, "1"),
            (0, 1, 0, "b"),
            (0, 1, 1, "2"),
        ],
        LIMIT,
    )
    .unwrap();
    for (formula, expected) in [
        ("=CONCATENATE(A1:B2,\"!\")", "a1b2!"),
        ("=CONCATENATE({\"a\",1;\"b\",2},\"!\")", "a1b2!"),
        ("=CONCATENATE(A1:A2,B1:B2)", "ab12"),
        ("=CONCATENATE(A:A,\"!\")", "ab!"),
        ("=ARRAYFORMULA(CONCATENATE(A1:B2))", "a1b2"),
        (
            "=INDEX(BYROW(A1:B2,LAMBDA(item,CONCATENATE(item))),2)",
            "b2",
        ),
        ("=CONCATENATE(CHAR({65;66}),TRUE,0.1+0.2)", "ABTRUE0.3"),
        ("=CONCATENATE(\"x\",Z1:Z3,\"y\")", "xy"),
        ("=CONCATENATE({#DIV/0!,\"a\"},NA())", "#DIV/0!"),
    ] {
        book.edit(&[(0, 0, 3, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), expected, "{formula}");
        assert_eq!(
            book.display(0, 1, 3, LIMIT).unwrap(),
            "",
            "must not spill: {formula}"
        );
        assert_eq!(book.input(0, 0, 3), formula);
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(json.input(0, 0, 3), formula);
        for reopened in [&json, &excel] {
            assert_eq!(
                reopened.display(0, 0, 3, LIMIT).unwrap(),
                expected,
                "reopened {formula}"
            );
        }
    }
}

#[test]
fn previously_saved_editor_formulas_are_not_reinterpreted_on_json_reload() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "a"),
            (0, 1, 0, "b"),
            (0, 0, 2, "=CONCATENATE(A1:A2,\"!\")"),
        ],
        LIMIT,
    )
    .unwrap();
    // These are the fields saved by the editor before Sheets normalization.
    let cell = book.sheets[0].cells.get_mut(&(0, 2)).unwrap();
    cell.formula = Some("CONCATENATE(A1:A2,\"!\")".into());
    cell.openformula = Some("msoxl:=CONCATENATE(A1:A2,\"!\")".into());
    cell.formula_display = None;
    let mut reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 2, LIMIT).unwrap(), "a!");
    assert_eq!(reopened.display(0, 1, 2, LIMIT).unwrap(), "b!");
    reopened.edit(&[(0, 1, 0, "c")], LIMIT).unwrap();
    assert_eq!(reopened.display(0, 1, 2, LIMIT).unwrap(), "c!");
}

#[test]
fn concatenation_keeps_local_bindings_and_exports_a_standard_excel_formula() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=LET(CONCATENATE,LAMBDA(x,y,x-y),CONCATENATE(5,2))", "3"),
        (
            "=LET(_xlfn.CONCAT,LAMBDA(x,y,\"captured\"),CONCATENATE({\"a\";\"b\"},\"!\"))",
            "ab!",
        ),
        (
            "=LAMBDA(CONCATENATE,CONCATENATE(5,2))(LAMBDA(x,y,x-y))",
            "3",
        ),
        ("=CONCATENATE(CONCATENATE({\"a\";\"b\"}),\"!\")", "ab!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
    let parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = &parts
        .iter()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap()
        .content;
    assert!(String::from_utf8_lossy(sheet).contains("_xlfn.CONCAT(_xlfn.CONCAT("));
}

#[test]
fn imported_excel_concatenate_and_legacy_json_keep_their_array_behavior() {
    let mut parts = parse_zip_archive(&Spreadsheet::new().export_xlsx(LIMIT).unwrap()).unwrap();
    parts.iter_mut().find(|p| p.name == "xl/worksheets/sheet1.xml").unwrap().content = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="str"><f t="array" ref="A1:B2">CONCATENATE({"a",TRUE;2,#N/A},"!")</f><v>a!</v></c><c r="B1" t="str"><v>TRUE!</v></c></row>
<row r="2"><c r="A2" t="str"><v>2!</v></c><c r="B2" t="e"><v>#N/A</v></c></row>
</sheetData></worksheet>"#.to_vec();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    for _ in 0..2 {
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 9, 0, "unrelated edit")], LIMIT).unwrap();
        for (row, column, expected) in [(0, 0, "a!"), (0, 1, "TRUE!"), (1, 0, "2!"), (1, 1, "#N/A")]
        {
            assert_eq!(book.display(0, row, column, LIMIT).unwrap(), expected);
        }
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}
