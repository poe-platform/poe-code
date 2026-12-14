use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 32 * 1024 * 1024;

// Google Sheets' documented signatures: support.google.com/docs/answer/
// 3093335 (DATA), 3093337 (FEED), 3093339 (HTML), 3093340 (RANGE), 3093342 (XML).
// These providers are unavailable in the local engine. Their formulas must
// remain editable and IFNA/IFERROR must be able to handle that condition.
#[test]
fn unavailable_imports_preserve_formulas_and_catchable_errors() {
    for formula in [
        r#"IMPORTDATA("https://example.com/data.csv")"#,
        r#"IMPORTFEED("https://example.com/feed")"#,
        r#"IMPORTFEED("https://example.com/feed","items title",TRUE,10)"#,
        r#"IMPORTHTML("https://example.com/","table",1)"#,
        r#"IMPORTRANGE("https://docs.google.com/spreadsheets/d/example","Sheet1!A1:B2")"#,
        r#"IMPORTXML("https://example.com/","//title")"#,
        r#"IMPORTXML("https://example.com/","//title","en_US")"#,
    ] {
        let input = format!("={formula}");
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, &input),
                (0, 1, 0, &format!("=IFNA({formula},\"Unavailable\")")),
                (0, 2, 0, "=IFERROR(A1,42)"),
                (0, 3, 0, "=ERROR.TYPE(A1)"),
                (0, 4, 0, "=ISTEXT(A1)"),
                (0, 5, 0, "=IF(FALSE,A1,42)"),
                (0, 6, 0, "=6*7"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            for (row, expected) in ["#N/A", "Unavailable", "42", "7", "FALSE", "42", "42"]
                .into_iter()
                .enumerate()
            {
                assert_eq!(
                    book.display(0, row, 0, LIMIT).unwrap(),
                    expected,
                    "{stage}: {formula}"
                );
            }
            assert_eq!(book.input(0, 0, 0), input);
            if stage == 0 {
                book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            } else if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
        book.edit(&[(0, 0, 0, "=40+2")], LIMIT).unwrap();
        assert_eq!(book.display(0, 2, 0, LIMIT).unwrap(), "42");
        assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "#N/A");
    }
}

#[test]
fn unavailable_imports_validate_counts_and_propagate_argument_errors() {
    let mut book = Spreadsheet::new();
    for (name, min, max) in [
        ("IMPORTDATA", 1, 1),
        ("IMPORTFEED", 1, 4),
        ("IMPORTHTML", 3, 3),
        ("IMPORTRANGE", 2, 2),
        ("IMPORTXML", 2, 3),
    ] {
        for count in 0..=max + 1 {
            let args = vec!["\"source\""; count].join(",");
            book.edit(&[(0, 0, 0, &format!("={name}({args})"))], LIMIT)
                .unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                if (min..=max).contains(&count) {
                    "#N/A"
                } else {
                    "#ERROR!"
                },
                "{name}: {count}"
            );
        }
        for index in 0..max {
            let mut args = vec!["\"source\""; max];
            args[index] = "1/0";
            book.edit(
                &[(
                    0,
                    0,
                    0,
                    &format!("={}({})", name.to_ascii_lowercase(), args.join(",")),
                )],
                LIMIT,
            )
            .unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                "#DIV/0!",
                "{name}: {index}"
            );
        }
        let mut args = vec!["\"source\""; min];
        args[0] = "B1";
        book.edit(
            &[
                (0, 0, 1, "#REF!"),
                (0, 0, 0, &format!("={name}({})", args.join(","))),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#REF!", "{name}");
        book.edit(&[(0, 0, 1, "source")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#N/A", "{name}");
    }
}
