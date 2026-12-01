use super::{Spreadsheet, Value};
use mcp_protocol_rust::json::{self, Value as Json};
const LIMIT: usize = 64 * 1024 * 1024;
fn string(v: &Json) -> String {
    let Json::String(s) = v else { panic!() };
    String::from_utf16(s).unwrap()
}
fn array(v: &Json) -> &[Json] {
    let Json::Array(a) = v else { panic!() };
    a
}
fn number(v: &Json) -> usize {
    let Json::Number(n) = v else { panic!() };
    *n as usize
}
fn check(book: &Spreadsheet, expected: &[Json], origin: (usize, usize), formula: &str) {
    for (r, row) in expected.iter().enumerate() {
        for (c, value) in array(row).iter().enumerate() {
            let (r, c) = (r + origin.0, c + origin.1);
            match value {
                Json::Number(expected) => {
                    let value = book.cell(0, r, c).and_then(|c| c.value.clone());
                    let Some(Value::Number(actual)) = value else {
                        panic!(
                            "{formula} ({r},{c}): {} expected {expected}",
                            book.display(0, r, c, LIMIT).unwrap()
                        );
                    };
                    assert!(
                        (actual - expected).abs() <= expected.abs().max(1.) * 1e-12,
                        "{formula} ({r},{c}): {actual} != {expected}"
                    );
                }
                Json::String(_) => assert_eq!(
                    book.display(0, r, c, LIMIT).unwrap(),
                    string(value),
                    "{formula} ({r},{c})"
                ),
                Json::Null => assert_eq!(
                    book.display(0, r, c, LIMIT).unwrap(),
                    "",
                    "{formula} ({r},{c})"
                ),
                _ => panic!(),
            }
        }
    }
}
#[test]
fn groupby_matches_saved_excel_results_and_reopens() {
    let source = json::parse(
        include_bytes!("fixtures/groupby-cached-values.json"),
        json::Limits::default(),
    )
    .unwrap();
    for case in array(source.get("cases").unwrap()) {
        let mut book = Spreadsheet::new();
        let inputs = array(case.get("inputs").unwrap())
            .iter()
            .map(|v| {
                let v = array(v);
                let text = match &v[2] {
                    Json::String(_) => format!("'{}", string(&v[2])),
                    Json::Number(n) => n.to_string(),
                    _ => panic!(),
                };
                (0, number(&v[0]), number(&v[1]), text)
            })
            .collect::<Vec<_>>();
        book.edit(
            &inputs
                .iter()
                .map(|(s, r, c, v)| (*s, *r, *c, v.as_str()))
                .collect::<Vec<_>>(),
            LIMIT,
        )
        .unwrap();
        let formula = string(case.get("formula").unwrap());
        // Place the result away from the source, independent of the sample's styling.
        book.edit(&[(0, 0, 10, &formula)], LIMIT).unwrap();
        for _ in 0..2 {
            check(
                &book,
                array(case.get("expected").unwrap()),
                (0, 10),
                &formula,
            );
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}
#[test]
fn groupby_options_apply_to_hierarchies_and_table_sorting() {
    let cases = [
        (
            "=GROUPBY({\"B\",\"x\";\"A\",\"y\";\"A\",\"x\";\"B\",\"x\"},{1;2;3;4},SUM,0,2)",
            r#"[["A","x",3],["A","y",2],["A",null,5],["B","x",5],["B",null,5],["Grand Total",null,10]]"#,
        ),
        (
            "=GROUPBY({\"B\",\"x\";\"A\",\"y\";\"A\",\"x\";\"B\",\"x\"},{1;2;3;4},SUM,0,-2)",
            r#"[["Grand Total",null,10],["A",null,5],["A","x",3],["A","y",2],["B",null,5],["B","x",5]]"#,
        ),
        (
            "=GROUPBY({\"B\",\"x\";\"A\",\"y\";\"A\",\"x\";\"B\",\"x\"},{1;2;3;4},SUM,0,0,-2,,1)",
            r#"[["A","y",2],["A","x",3],["B","x",5]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"A\";\"B\"},{1;2;3;4},SUM,0,1,,{TRUE;FALSE;TRUE;FALSE})",
            r#"[["A",3],["B",1],["Total",4]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"A\";\"B\"},{1;2;3;4},LAMBDA(v,MAX(v)-MIN(v)),0,1)",
            r#"[["A",1],["B",3],["Total",3]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"A\";\"B\"},{1;2;3;4},PERCENTOF,0,1)",
            r#"[["A",0.5],["B",0.5],["Total",1]]"#,
        ),
    ];
    for (formula, expected) in cases {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        check(
            &book,
            array(&json::parse(expected.as_bytes(), json::Limits::default()).unwrap()),
            (0, 0),
            formula,
        );
    }
}
#[test]
fn groupby_rejects_invalid_shapes_and_options() {
    for (formula, expected) in [
        ("=GROUPBY({1;2},{3},SUM)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},5)", "#VALUE!"),
        ("=GROUPBY({1;2},{3,5;4,6},HSTACK(SUM,MAX,MIN))", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,0)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,,,2)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,4)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,2)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,3)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,,{TRUE,FALSE})", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,,{FALSE;FALSE})", "#CALC!"),
        ("=GROUPBY({1;2},{3;4},SUM,0,0,,{TRUE;#N/A})", "#N/A"),
        ("=GROUPBY({1,2;3,4},{3;4},SUM,0,2,,,1)", "#VALUE!"),
        ("=GROUPBY({1;2},{3;4},LAMBDA(a,b,c,a))", "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn groupby_headers_function_vectors_and_source_totals() {
    // Additional option cases complement the independently cached Excel fixture.
    for (formula, expected) in [
        (
            "=GROUPBY({1;2},{3;4},LAMBDA(v,HSTACK(1,2)),0,0)",
            r##"[[1,"#CALC!"],[2,"#CALC!"]]"##,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"B\"},{1;4;5},SUM,2,0)",
            r#"[["Row Field 1","Value 1"],["A",4],["B",6]]"#,
        ),
        (
            "=GROUPBY({\"Kind\";\"B\";\"A\"},{\"Amount\";1;4},SUM,1,0)",
            r#"[["A",4],["B",1]]"#,
        ),
        (
            "=GROUPBY({\"Kind\";\"B\";\"A\"},{\"Amount\";1;4},HSTACK(SUM,COUNT),3,0)",
            r#"[[null,"SUM","COUNT"],["Kind","Amount","Amount"],["A",4,1],["B",1,1]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"B\"},{1,10;4,20;5,30},HSTACK(SUM,MAX),0,1)",
            r#"[[null,"SUM","MAX"],["A",4,20],["B",6,30],["Total",10,30]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"B\"},{1,10;4,20;5,30},VSTACK(SUM,MAX),2,0)",
            r#"[["Row Field 1",null,"Value 1","Value 2"],["A","SUM",4,20],["A","MAX",4,20],["B","SUM",6,40],["B","MAX",5,30]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{10;20;60},AVERAGE,0,1)",
            r#"[["A",10],["B",40],["Total",30]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{10;20;60},LAMBDA(part,all,SUM(part)/SUM(all)),0,1,,{TRUE;FALSE;TRUE})",
            r#"[["A",0.14285714285714285],["B",0.85714285714285714285],["Total",1]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{10;20;60},PERCENTOF,0,1,,{TRUE;FALSE;TRUE})",
            r#"[["A",0.14285714285714285],["B",0.85714285714285714285],["Total",1]]"#,
        ),
        (
            "=GROUPBY({\"B\";\"A\";\"B\"},{1;4;5},LET(add,SUM,add),0,0)",
            r#"[["A",4],["B",6]]"#,
        ),
        (
            "=LET(SUM,LAMBDA(v,MAX(v)),GROUPBY({\"B\";\"A\";\"B\"},{1;4;5},SUM,0,0))",
            r#"[["A",4],["B",5]]"#,
        ),
        (
            "=GROUPBY({1;\"1\";\"a\";\"A\";TRUE},{1;2;4;8;16},SUM,0,0)",
            r#"[[1,1],["1",2],["a",12],["TRUE",16]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{#N/A;2;3},SUM,0,0)",
            r##"[["A","#N/A"],["B",5]]"##,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{#N/A;2;3},COUNT,0,0)",
            r#"[["A",0],["B",2]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{\"10\";TRUE;3},SUM,0,0)",
            r#"[["A",0],["B",3]]"#,
        ),
        (
            "=GROUPBY({\"A\";\"B\";\"B\"},{\"10\";TRUE;3},COUNTA,0,0)",
            r#"[["A",1],["B",2]]"#,
        ),
        (
            "=GROUPBY({\"B\",\"y\",2;\"A\",\"x\",1;\"A\",\"x\",2},{4;1;3},SUM,0,3)",
            r#"[["A","x",1,1],["A","x",2,3],["A","x",null,4],["A",null,null,4],["B","y",2,4],["B","y",null,4],["B",null,null,4],["Grand Total",null,null,8]]"#,
        ),
        (
            "=GROUPBY({\"A\",\"x\";\"B\",\"y\";\"A\",\"y\"},{1;5;2},SUM,0,0,-3)",
            r#"[["B","y",5],["A","y",2],["A","x",1]]"#,
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let expected = json::parse(expected.as_bytes(), json::Limits::default()).unwrap();
        check(&book, array(&expected), (0, 0), formula);
        // Catch unwanted cross-products or extra header/total rows as well.
        assert_eq!(
            book.display(0, array(&expected).len(), 0, LIMIT).unwrap(),
            "",
            "{formula}"
        );
        assert_eq!(
            book.display(0, 0, array(&array(&expected)[0]).len(), LIMIT)
                .unwrap(),
            "",
            "{formula}"
        );
    }
}

#[test]
fn groupby_recalculates_dependencies_and_recovers_from_spill_blockers() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "B"),
            (0, 1, 0, "A"),
            (0, 2, 0, "B"),
            (0, 0, 1, "1"),
            (0, 1, 1, "4"),
            (0, 2, 1, "5"),
            (0, 0, 3, "=GROUPBY(A1:A3,B1:B3,SUM,0,0)"),
            (0, 0, 6, "=SUM(CHOOSECOLS(D1#,2))"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 4, LIMIT).unwrap(), "6");
    assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "10");
    book.edit(&[(0, 2, 0, "C"), (0, 2, 1, "7")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "C");
    assert_eq!(book.display(0, 2, 4, LIMIT).unwrap(), "7");
    assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "12");
    book.edit(&[(0, 2, 0, "B")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "");
    book.edit(&[(0, 2, 3, "occupied"), (0, 2, 0, "C")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "occupied");
    book.edit(&[(0, 2, 3, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 4, LIMIT).unwrap(), "7");
    assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "12");
}

#[test]
fn groupby_exhausted_work_is_atomic() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "keep me")], LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        book.edit(
            &[(
                0,
                0,
                0,
                "=GROUPBY(SEQUENCE(10000),SEQUENCE(10000),PERCENTOF,0,0)"
            )],
            64 * 1024
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    // Many distinct groups must not copy the full PERCENTOF denominator per group.
    book.edit(
        &[(
            0,
            0,
            0,
            "=GROUPBY(SEQUENCE(2000),SEQUENCE(2000),PERCENTOF,0,1)",
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 2000, 1, LIMIT).unwrap(), "1");
}
