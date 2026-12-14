use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 32 * 1024 * 1024;

// IronCalc f93662006b8fb1c401dc870bbda26c5d60ac6037, argument-count
// cases in test_fn_{sum,average,product,count,averageifs,minifs,maxifs}.rs.
// MIT; see src/commands/spreadsheet/LICENSE.IronCalc.
#[test]
fn aggregate_argument_errors_survive_reopening_and_remain_catchable() {
    let mut formulas: Vec<String> = [
        "SUM", "AVERAGE", "MIN", "MAX", "PRODUCT", "COUNT", "COUNTA", "SUMSQ", "AVERAGEA", "MINA",
        "MAXA", "STDEV", "STDEV.S", "STDEV.P", "STDEVA", "STDEVPA", "VAR", "VAR.S", "VAR.P",
        "VARA", "VARPA", "DEVSQ", "AVEDEV",
    ]
    .into_iter()
    .map(|name| format!("{name}()"))
    .collect();
    formulas.extend(["COUNTBLANK()".into(), "COUNTBLANK(A1,A2)".into()]);
    for name in [
        "SUMIF",
        "COUNTIF",
        "AVERAGEIF",
        "SUMIFS",
        "COUNTIFS",
        "AVERAGEIFS",
        "MINIFS",
        "MAXIFS",
    ] {
        formulas.push(format!("{name}()"));
        formulas.push(format!("{name}(1/0)"));
        if name.ends_with("IFS") {
            let args = if name == "COUNTIFS" {
                "A1,1,A1"
            } else {
                "A1,A1,1,A1"
            };
            formulas.push(format!("{name}({args})"));
        } else {
            formulas.push(format!("{name}(A1,1,A1,A1)"));
        }
    }
    let excess = vec!["1"; 256].join(",");
    for name in [
        "SUM",
        "COUNT",
        "COUNTA",
        "COUNTBLANK",
        "STDEV.S",
        "MULTINOMIAL",
    ] {
        formulas.push(format!("{name}({excess})"));
    }
    formulas.push(format!("SUMIFS(A1,{})", vec!["A1,1"; 128].join(",")));
    formulas.push(format!("COUNTIFS({})", vec!["A1,1"; 128].join(",")));
    let cells: Vec<_> = formulas
        .iter()
        .map(|f| {
            [
                format!("={f}"),
                format!("=IFERROR({f},42)"),
                format!("=IFNA({f},42)"),
            ]
        })
        .collect();
    let edits: Vec<_> = cells
        .iter()
        .enumerate()
        .flat_map(|(r, cells)| {
            cells
                .iter()
                .enumerate()
                .map(move |(c, text)| (0, r, c + 2, text.as_str()))
        })
        .collect();
    let mut book = Spreadsheet::new();
    book.edit(&edits, LIMIT).unwrap();
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        reopened.edit(&[(0, 0, 0, "5")], LIMIT).unwrap();
        for (r, formula) in formulas.iter().enumerate() {
            for (c, expected) in ["#ERROR!", "42", "#ERROR!"].iter().enumerate() {
                assert_eq!(
                    reopened.display(0, r, c + 2, LIMIT).unwrap(),
                    *expected,
                    "{formula}, column {c}"
                );
            }
        }
        reopened.edit(&[(0, 0, 2, "=SUM(A1,2)")], LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 2, LIMIT).unwrap(), "7");
    }
}

#[test]
fn aggregate_argument_limits_distinguish_empty_arguments_from_no_arguments() {
    let mut book = Spreadsheet::new();
    for name in [
        "SUM", "AVERAGE", "MIN", "MAX", "PRODUCT", "COUNT", "COUNTA", "SUMSQ",
    ] {
        for count in [255, 256] {
            let arguments = vec!["1"; count].join(",");
            let formula = format!("={name}({arguments})");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            let expected = if count == 256 {
                "#ERROR!"
            } else if matches!(name, "SUM" | "COUNT" | "COUNTA" | "SUMSQ") {
                "255"
            } else {
                "1"
            };
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{name}, {count} arguments"
            );
            if count == 256 {
                for (formula, expected) in [
                    (format!("=IFERROR({name}({arguments}),42)"), "42"),
                    (format!("=IF(FALSE,{name}({arguments}),7)"), "7"),
                ] {
                    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
                    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{name}");
                }
            }
        }
    }
    for (formula, expected) in [
        ("=SUM(1,,3)", "4"),
        ("=SUM(B1:B3)", "0"),
        ("=AVERAGE(B1:B3)", "#DIV/0!"),
        ("=SUM(\"bad\")", "#VALUE!"),
        ("=SUMIF(1,2)", "#VALUE!"),
        ("=SUMIFS(C1:C2,B1:B3,1)", "#VALUE!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}
