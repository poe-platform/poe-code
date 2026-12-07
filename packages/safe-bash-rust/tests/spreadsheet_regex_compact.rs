#[path = "support/spreadsheet_formula.rs"]
mod spreadsheet_formula;
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn compact_helper_bodies_use_existing_native_regex_calls() {
    for (formula, expected) in [
        (
            r#"=LAMBDA(_a,_b,REGEXMATCH.SHEETS(_a,_b))("a","a")"#,
            "TRUE",
        ),
        (
            r#"=LAMBDA(_a,_b,REGEXEXTRACT.SHEETS(_a,_b))("aaabbb","(a*?)*?b+")"#,
            "aaa",
        ),
        (
            r#"=LAMBDA(_a,_b,_c,REGEXREPLACE.SHEETS(_a,_b,_c))("aaabbb","(a*?)*?b+","[$1]")"#,
            "[aaa]",
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn repeated_regex_formulas_keep_small_live_documents_and_export_within_budget() {
    let mut book = Spreadsheet::new();
    let inputs: Vec<_> = (0..100)
        .map(|row| format!("=REGEXMATCH(A{},B{})", row + 1, row + 1))
        .collect();
    let edits: Vec<_> = inputs
        .iter()
        .enumerate()
        .flat_map(|(row, formula)| {
            [
                (0, row, 0, "a"),
                (0, row, 1, "a"),
                (0, row, 2, formula.as_str()),
            ]
        })
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    let source = mcp_protocol_rust::json::stringify(&book.to_json());
    let xlsx = book.export_xlsx(LIMIT);
    assert!(
        source.len() < 128 * 1024,
        "{} bytes for 100 short regex formulas",
        source.len()
    );
    let xlsx = xlsx.unwrap();
    let mut parts = parse_zip_archive(&xlsx).unwrap();
    for part in &mut parts {
        if part.name.ends_with(".xml") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("ssc:openformula=", "ssc:ignored=")
                .into_bytes();
        }
    }
    for reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap(),
    ] {
        for row in [0, 49, 99] {
            assert_eq!(reopened.display(0, row, 2, LIMIT).unwrap(), "TRUE");
            assert_eq!(reopened.input(0, row, 2), inputs[row]);
        }
    }
    let imported = Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap();
    assert_eq!(imported.export_xlsx(LIMIT).unwrap(), xlsx);
    let saved = Spreadsheet::from_json(&imported.to_json(), LIMIT).unwrap();
    assert_eq!(saved.export_xlsx(LIMIT).unwrap(), xlsx);
}

#[test]
fn compact_regex_export_keeps_local_bindings_and_all_three_families() {
    for (formula, expected) in [
        (r#"=REGEXMATCH("a","a")"#, "TRUE"),
        (r#"=REGEXEXTRACT("ab","(a)(b)")"#, "a"),
        (r#"=REGEXREPLACE("ab","(a)","[$1]")"#, "[a]b"),
        (r#"=REGEXEXTRACT("a","(")"#, "#VALUE!"),
        (
            r#"=LET(ISNUMBER,LAMBDA(x,FALSE),REGEXMATCH(1,"1"))"#,
            "#VALUE!",
        ),
        (
            r#"=LET(IF,LAMBDA(a,b,c,"captured"),REGEXREPLACE("ab","a","c"))"#,
            "cb",
        ),
        (
            r#"=LET(REGEXMATCH,LAMBDA(a,b,"bound"),REGEXMATCH("a","a"))"#,
            "bound",
        ),
        (
            r#"=LET(REGEXMATCH.SHEETS,LAMBDA(a,b,"bound"),_xlfn.LAMBDA(_a,_b,REGEXMATCH.SHEETS(_a,_b))("a","a"))"#,
            "bound",
        ),
        (
            r#"=LET(LAMBDA,_xlfn.LAMBDA(a,b,c,"bound"),LAMBDA(_a,_b,REGEXMATCH.SHEETS(_a,_b))("a","a"))"#,
            "#VALUE!",
        ),
        (
            r#"="LAMBDA(_a,_b,REGEXMATCH.SHEETS(_a,_b))""#,
            "LAMBDA(_a,_b,REGEXMATCH.SHEETS(_a,_b))",
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        let exported = spreadsheet_formula::exported_formula(&book, LIMIT);
        if !formula.contains(".SHEETS") {
            assert!(!exported.contains(".SHEETS"), "{exported}");
        }
        let xlsx = book.export_xlsx(LIMIT).unwrap();
        let imported = Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap();
        assert_eq!(
            imported.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{formula}"
        );
        let mut restored = Spreadsheet::from_json(&imported.to_json(), LIMIT).unwrap();
        let input = restored.input(0, 0, 0);
        restored.edit(&[(0, 0, 0, &input)], LIMIT).unwrap();
        assert_eq!(
            restored.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{formula}: {input}"
        );
    }
}

#[test]
fn compact_regex_references_survive_structural_edits() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Results").unwrap();
    book.edit(
        &[
            (0, 0, 0, "ab"),
            (0, 0, 1, "(a)(b)"),
            (1, 0, 0, "=REGEXEXTRACT(Sheet1!A1,Sheet1!B1)"),
        ],
        LIMIT,
    )
    .unwrap();
    book.rename_sheet(0, "Input data", LIMIT).unwrap();
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    for current in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            current.input(1, 0, 0),
            "=REGEXEXTRACT('Input data'!B3,'Input data'!C3)"
        );
        assert_eq!(current.display(1, 0, 0, LIMIT).unwrap(), "a");
        assert_eq!(current.display(1, 0, 1, LIMIT).unwrap(), "b");
    }
}

#[test]
fn names_tables_and_conditional_rules_export_standard_excel_formulas() {
    use office_package_rust::xml::{self, Node};
    use safe_bash_rust::commands::spreadsheet::{
        ConditionalFormat, ConditionalRule, NamedExpression, Style,
    };
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Text"),
            (0, 0, 1, "Match"),
            (0, 1, 0, "a"),
            (0, 2, 0, "b"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Data", [0, 0, 2, 1], LIMIT).unwrap();
    book.set_calculated_column(0, 1, r#"=REGEXMATCH([@Text],"a")"#, false, LIMIT)
        .unwrap();
    book.set_named_expression(
        None,
        NamedExpression {
            name: "Found".into(),
            expression: r#"REGEXMATCH("a","a")"#.into(),
            sheet: None,
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 0, 3, "=Found")], LIMIT).unwrap();
    let mut condition = Spreadsheet::new();
    condition
        .edit(&[(0, 0, 0, r#"=REGEXMATCH(A2,"a")"#)], LIMIT)
        .unwrap();
    let condition = condition.sheets[0].cells[&(0, 0)].formula.clone().unwrap();
    book.set_conditional_formats(
        vec![ConditionalFormat {
            sheet: 0,
            ranges: vec![[1, 0, 2, 0]],
            priority: 1,
            stop_if_true: false,
            rule: ConditionalRule::Formula(condition),
            style: Style::default(),
            format: Some("0.0".into()),
        }],
        LIMIT,
    )
    .unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let mut count = 0;
    fn check(nodes: &[Node], count: &mut usize) {
        for node in nodes {
            if let Node::Element(element) = node {
                if matches!(
                    element.tag.as_str(),
                    "f" | "definedName" | "calculatedColumnFormula" | "formula"
                ) {
                    for node in &element.children {
                        if let Node::Text(text, _) | Node::Cdata(text) = node {
                            assert!(!text.to_ascii_uppercase().contains(".SHEETS"), "{text}");
                            if text.contains("_xlfn.REGEXTEST") {
                                *count += 1;
                            }
                        }
                    }
                }
                check(&element.children, count);
            }
        }
    }
    for part in parse_zip_archive(&bytes).unwrap() {
        if part.name.ends_with(".xml") {
            let source = String::from_utf8(part.content).unwrap();
            check(&xml::parse(&source, None, None).unwrap().nodes, &mut count);
        }
    }
    assert_eq!(
        count, 5,
        "two cells, named expression, table column and conditional rule"
    );
    for current in [&book, &Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap()] {
        assert_eq!(current.display(0, 1, 1, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.display(0, 2, 1, LIMIT).unwrap(), "FALSE");
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.options.conditional_formats.len(), 1);
    }
}
