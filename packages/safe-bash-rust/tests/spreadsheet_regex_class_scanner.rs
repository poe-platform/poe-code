#[path = "support/spreadsheet_formula.rs"]
mod spreadsheet_formula;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn exported_class_translation_does_not_introduce_nested_brackets() {
    // Excel PCRE2 interprets a nested '[' as a literal, unlike the generic
    // Rust matcher. Inspect the emitted pattern to detect that export defect.
    let terminal =
        "_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._a)+ISLOGICAL(_xlpm._a),#VALUE!,_xlpm._a),_xlpm._b)";
    for (pattern, expected) in [
        (r"[[:^digit:]\d]", "[[:^digit:]0-9]"),
        (
            r"[[:^space:]\s]",
            r"[[:^space:]\x{9}-\x{a}\x{c}-\x{d}\x{20}]",
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, &format!("=REGEXMATCH(\"a\",\"{pattern}\")"))],
            LIMIT,
        )
        .unwrap();
        let formula = spreadsheet_formula::exported_formula(&book, LIMIT);
        assert_eq!(formula.matches(terminal).count(), 1);
        let inspect = formula.replace(terminal, "_xlpm._b");
        book.edit(&[(0, 0, 1, &format!("={inspect}"))], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected, "{pattern}");
    }
}

#[test]
fn saved_posix_class_helpers_upgrade_before_export() {
    use mcp_protocol_rust::json;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("fixtures/regex-class-scanner-legacy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for case in cases {
        let json::Value::Array(fields) = case else {
            panic!()
        };
        let text = |v: &json::Value| {
            let json::Value::String(s) = v else { panic!() };
            String::from_utf16(s).unwrap()
        };
        let display = text(&fields[1]);
        let code = text(&fields[2]);
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, &format!("={display}"))], LIMIT)
            .unwrap();
        let cell = book.sheets[0].cells.get_mut(&(0, 0)).unwrap();
        cell.formula = Some(code.clone());
        cell.openformula = Some(format!("msoxl:={code}"));
        let migrated = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let current = migrated.sheets[0].cells[&(0, 0)].formula.as_ref().unwrap();
        assert_ne!(current, &code);
        assert_eq!(migrated.display(0, 0, 0, LIMIT).unwrap(), "TRUE");
        let reopened =
            Spreadsheet::import_xlsx(&migrated.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 0, LIMIT).unwrap(), "TRUE");
    }
}
