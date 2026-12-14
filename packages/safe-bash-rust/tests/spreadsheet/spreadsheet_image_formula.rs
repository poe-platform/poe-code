use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
const URL: &str = "https://example.org/photo.png";
fn book(formula: &str) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    book
}
#[test]
fn image_metadata_defaults_and_custom_dimensions() {
    for (tail, sizing, height, width) in [
        ("", 0, None, None),
        (",\"Photo\",1", 1, None, None),
        (",\"Photo\",2", 2, None, None),
        (",\"Photo\",3,20,30", 3, Some(20.), Some(30.)),
        (",\"Photo\",3,20", 3, Some(20.), None),
        (",\"Photo\",3,,30", 3, None, Some(30.)),
        (",\"Photo\",3,20.5,\"30\"", 3, Some(21.), Some(30.)),
    ] {
        let book = book(&format!("=IMAGE(\"{URL}\"{tail})"));
        let image = book.formula_image(0, 0, 0).unwrap();
        assert_eq!(image.source, URL);
        assert_eq!(
            (image.sizing, image.height, image.width),
            (sizing, height, width)
        );
        assert_eq!(image.alt_text, if tail.is_empty() { "" } else { "Photo" });
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "");
    }
}
#[test]
fn image_validation_and_error_order() {
    for (formula, expected) in [
        ("=IMAGE()", "#ERROR!"),
        ("=IMAGE(1)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",1)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,4)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,-1)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,0,10)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,3)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,3,0,10)", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a\",,3,10,-1)", "#VALUE!"),
        ("=IMAGE(\"https://user:secret@example.org/a\")", "#VALUE!"),
        ("=IMAGE(\"http://example.org/a\")", "#VALUE!"),
        ("=IMAGE(\"data:image/png;base64,AAAA\")", "#VALUE!"),
        ("=IMAGE(\"/photo.png\")", "#VALUE!"),
        ("=IMAGE(\"https:///a\")", "#VALUE!"),
        ("=IMAGE(\"https://example.org/a b\")", "#VALUE!"),
        ("=IMAGE(1,#REF!)", "#REF!"),
        ("=IMAGE(#N/A,#REF!)", "#N/A"),
        ("=IFERROR(IMAGE(42),\"fallback\")", "fallback"),
    ] {
        let book = book(formula);
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        assert!(book.formula_image(0, 0, 0).is_none(), "{formula}");
    }
}
#[test]
fn image_arrays_references_and_value_preserving_functions() {
    let mut book =
        book("=IMAGE({\"https://example.org/a\";\"https://example.org/b\"},{\"A\",\"B\"})");
    for row in 0..2 {
        for col in 0..2 {
            let image = book.formula_image(0, row, col).unwrap();
            assert_eq!(image.alt_text, if col == 0 { "A" } else { "B" });
            assert_eq!(
                image.source,
                if row == 0 {
                    "https://example.org/a"
                } else {
                    "https://example.org/b"
                }
            );
        }
    }
    for (row, formula) in [
        "=A1",
        "=IF(TRUE,A1,42)",
        "=IFERROR(A1,42)",
        "=INDEX(A1:B2,2,2)",
        "=XLOOKUP(1,{1,2},A1:B1)",
        "=LET(photo,A1,photo)",
    ]
    .iter()
    .enumerate()
    {
        book.edit(&[(0, row, 4, formula)], LIMIT).unwrap();
        assert!(book.formula_image(0, row, 4).is_some(), "{formula}");
    }
    book.edit(
        &[
            (0, 0, 6, "=FILTER(A1:B2,{TRUE;FALSE})"),
            (0, 3, 6, "=TRANSPOSE(A1:B2)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.formula_image(0, 0, 7).unwrap().alt_text, "B");
    assert_eq!(book.formula_image(0, 4, 6).unwrap().alt_text, "B");
    book.edit(
        &[
            (0, 0, 9, "=TYPE(A1)"),
            (0, 1, 9, "=ISERROR(A1)"),
            (0, 2, 9, "=A1+1"),
            (0, 3, 9, "=A1=A1"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, text) in ["128", "FALSE", "#VALUE!", "#VALUE!"].iter().enumerate() {
        assert_eq!(book.display(0, row, 9, LIMIT).unwrap(), *text);
    }
}
#[test]
fn image_spill_errors_edits_and_reopening() {
    let mut book = book("=IMAGE({\"https://example.org/a\";42;\"https://example.org/b\"})");
    assert!(book.formula_image(0, 0, 0).is_some());
    assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "#VALUE!");
    assert!(book.formula_image(0, 2, 0).is_some());
    book.edit(&[(0, 0, 3, "=A3"), (0, 0, 5, "=A1")], LIMIT)
        .unwrap();
    for cycle in 0..3 {
        assert_eq!(
            book.formula_image(0, 0, 3).unwrap().source,
            "https://example.org/b"
        );
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    book.edit(&[(0, 5, 8, "unrelated")], LIMIT).unwrap();
    assert!(book.formula_image(0, 0, 5).is_some());
    book.edit(
        &[(0, 0, 0, "=IMAGE(\"https://example.org/changed\")")],
        LIMIT,
    )
    .unwrap();
    assert!(book.formula_image(0, 2, 0).is_none());
    assert!(book.formula_image(0, 0, 3).is_none());
    assert_eq!(
        book.formula_image(0, 0, 5).unwrap().source,
        "https://example.org/changed"
    );
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    assert!(book.formula_image(0, 0, 0).is_none());
    assert!(book.formula_image(0, 0, 5).is_none());
    book.edit(
        &[
            (0, 1, 0, "occupied"),
            (
                0,
                0,
                0,
                "=IMAGE({\"https://example.org/a\";\"https://example.org/b\"})",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#SPILL!");
    assert!(book.formula_image(0, 0, 0).is_none());
}
#[test]
fn image_work_limits_are_atomic() {
    let mut book = book("=IMAGE(\"https://example.org/a\")");
    let before = book.to_json();
    assert!(
        book.edit(
            &[(0, 0, 0, "=IMAGE(\"https://example.org/\"&SEQUENCE(50000))")],
            10_000
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    assert_eq!(
        book.formula_image(0, 0, 0).unwrap().source,
        "https://example.org/a"
    );
}
#[test]
fn image_consumers_do_not_abort_calculation() {
    let mut book = book("=IMAGE(\"https://example.org/a\")");
    for formula in [
        "=SUM(A1)",
        "=AVERAGE(A1)",
        "=COUNT(A1)",
        "=COUNTA(A1)",
        "=LEN(A1)",
        "=VALUE(A1)",
        "=UPPER(A1)",
        "=N(A1)",
        "=T(A1)",
        "=IF(A1,1,2)",
        "=NOT(A1)",
        "=AND(A1)",
        "=OR(A1)",
        "=MATCH(A1,A1:A2,0)",
        "=XLOOKUP(A1,A1:A2,A1:A2)",
        "=SUMIF(A1:A2,A1)",
        "=A1&\"x\"",
        "=A1*2",
        "=A1+#N/A",
        "=A1>#N/A",
    ] {
        book.edit(&[(0, 0, 3, formula)], LIMIT)
            .unwrap_or_else(|e| panic!("{formula}: {e}"));
    }
    book.edit(
        &[
            (
                0,
                0,
                3,
                "=UNIQUE(VSTACK(A1,A1,IMAGE(\"https://example.org/b\")))",
            ),
            (
                0,
                0,
                6,
                "=SORTBY(VSTACK(A1,IMAGE(\"https://example.org/b\")),{2;1})",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        book.formula_image(0, 0, 3).unwrap().source,
        "https://example.org/a"
    );
    assert_eq!(
        book.formula_image(0, 1, 3).unwrap().source,
        "https://example.org/b"
    );
    assert!(book.formula_image(0, 2, 3).is_none());
    assert_eq!(
        book.formula_image(0, 0, 6).unwrap().source,
        "https://example.org/b"
    );
}
