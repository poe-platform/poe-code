#[path = "support/spreadsheet_formula.rs"]
mod spreadsheet_formula;
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn native_sheets_captures_keep_re2_priorities_through_storage() {
    let mut book = Spreadsheet::new();
    for (row, formula) in [
        r#"=REGEXEXTRACT("aaabbb","(a*?)*?b+")"#,
        r#"=REGEXEXTRACT("aaabbb","(?U:(a*)*)b+")"#,
        r#"=REGEXREPLACE("aaabbb","(a*?)*?b+","[$1]")"#,
        r#"=REGEXEXTRACT("abb","((a)?b)+")"#,
        r#"=TYPE(REGEXEXTRACT("b","(a)"))"#,
        r#"=TYPE(REGEXEXTRACT(1,"(a)"))"#,
        r#"=TYPE(REGEXEXTRACT("a","("))"#,
        r#"=TYPE(REGEXEXTRACT("a","(a)"))"#,
        r#"=TYPE(REGEXEXTRACT("a","a"))"#,
        r#"=LET(x,"aaabbb",REGEXEXTRACT(x,"(a*?)*?b+"))"#,
        r#"=MAP({"aaabbb";"abbb"},LAMBDA(x,REGEXEXTRACT(x,"(a*?)*?b+")))"#,
    ]
    .into_iter()
    .enumerate()
    {
        book.edit(&[(0, row, 0, formula)], LIMIT).unwrap();
    }
    for stage in 0..4 {
        for (row, column, expected) in [
            (0, 0, "aaa"),
            (1, 0, "aaa"),
            (2, 0, "[aaa]"),
            (3, 0, "b"),
            (3, 1, "a"),
            (4, 0, "16"),
            (5, 0, "16"),
            (6, 0, "16"),
            (7, 0, "64"),
            (8, 0, "2"),
            (9, 0, "aaa"),
            (10, 0, "aaa"),
            (11, 0, "a"),
        ] {
            assert_eq!(
                book.display(0, row, column, LIMIT).unwrap(),
                expected,
                "stage {stage}, {row},{column}"
            );
        }
        book = match stage {
            0 => Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            1 => Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            2 => {
                let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
                for part in &mut parts {
                    if part.name.ends_with(".xml") {
                        part.content = String::from_utf8(part.content.clone())
                            .unwrap()
                            .replace("ssc:openformula=", "ssc:ignored=")
                            .into_bytes();
                    }
                }
                Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
            }
            _ => break,
        };
    }
}

#[test]
fn generated_helpers_keep_excel_calls_and_authored_lambda_bodies_distinct() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=REGEXEXTRACT("aaabbb","(a*?)*?b+")"#, "aaa"),
        (r#"=REGEXEXTRACT("aaabbb","(a*?)*?b+",2)"#, "a"),
        (r#"=REGEXEXTRACT("a","(?=a)a")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT("a","(?=a)a",0)"#, "a"),
        (
            r#"=REGEXEXTRACT("a","(?=a)a",0)&IFERROR(REGEXEXTRACT("a","(?=a)a"),"invalid")"#,
            "ainvalid",
        ),
        (
            r#"=LET(REGEXEXTRACT,LAMBDA(a,b,"bound"),REGEXEXTRACT("aaabbb","(a*?)*?b+"))"#,
            "bound",
        ),
        (
            r#"=LET(x,"aaabbb",f,LAMBDA(t,REGEXEXTRACT(t,"(a*?)*?b+")),f(x))"#,
            "aaa",
        ),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT)
            .unwrap_or_else(|error| panic!("{formula}: {error}"));
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
    book.edit(&[(0, 0, 0, r#"=REGEXEXTRACT(1,"(.)")"#)], LIMIT)
        .unwrap();
    let formula = spreadsheet_formula::exported_formula(&book, LIMIT);
    let cell = book.sheets[0].cells.get_mut(&(0, 0)).unwrap();
    // An authored change to this helper's type check must execute as written.
    let formula = formula.replace("ISNUMBER(_xlpm._a)", "ISLOGICAL(_xlpm._a)");
    cell.formula = Some(formula.clone());
    cell.openformula = Some(format!("msoxl:={formula}"));
    cell.formula_display = None;
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1");
    let mut imported = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let input = imported.input(0, 0, 0);
    assert!(input.contains("LAMBDA("));
    imported.edit(&[(0, 0, 0, &input)], LIMIT).unwrap();
    assert_eq!(imported.display(0, 0, 0, LIMIT).unwrap(), "1");
}

#[test]
fn excel_reopening_keeps_generated_regex_calls_editable() {
    for formula in [
        r#"=REGEXMATCH("aaabbb","(a*?)*?b+")"#,
        r#"=REGEXEXTRACT("aaabbb","(a*?)*?b+")"#,
        r#"=REGEXREPLACE("aaabbb","(a*?)*?b+","[$1]")"#,
        r#"="["&REGEXEXTRACT("aaabbb","(a*?)*?b+")&"]""#,
        r#"=LET(subject,"aaabbb",REGEXEXTRACT(subject,"(a*?)*?b+"))"#,
        r#"=REGEXEXTRACT("aaabbb","(a*?)*?b+",2)"#,
        r#"=_xlfn.REGEXEXTRACT("aaabbb","(a*?)*?b+")"#,
        r#"=_xlfn.REGEXREPLACE("a","(?=a)a","x")"#,
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT)
            .unwrap_or_else(|error| panic!("{formula}: {error}"));
        let expected = book.display(0, 0, 0, LIMIT).unwrap();
        for stage in 0..3 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            let input = book.input(0, 0, 0);
            assert!(
                input == formula,
                "stage {stage}: {formula} became {input:.200}"
            );
            book.edit(&[(0, 0, 0, &input)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "stage {stage}: {formula}"
            );
        }
    }
}

#[test]
fn restored_regex_names_cannot_change_bindings_or_lambda_arity() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, r#"=REGEXEXTRACT("a","(a)")"#)], LIMIT)
        .unwrap();
    let helper = book.sheets[0].cells[&(0, 0)].formula.clone().unwrap();
    let invocation = helper.rfind(")(").unwrap() + 1;
    for formula in [
        format!(r#"=LET(REGEXEXTRACT,LAMBDA(a,b,"bound"),{helper})"#),
        format!(r#"={}("a","(a)",0)"#, &helper[..invocation]),
        format!(r#"="REGEXEXTRACT("&{helper}"#),
    ] {
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        let expected = book.display(0, 0, 0, LIMIT).unwrap();
        let mut imported =
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        let input = imported.input(0, 0, 0);
        imported.edit(&[(0, 0, 0, &input)], LIMIT).unwrap();
        assert_eq!(imported.display(0, 0, 0, LIMIT).unwrap(), expected);
    }
}
