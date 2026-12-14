use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn excel_mod_preserves_remainders_domain_and_argument_error_order() {
    // Small-quotient results and domain boundaries checked in Microsoft Excel's
    // evaluator. Large-quotient remainders use exact binary rational arithmetic;
    // its public JS mathpack loses the high word of a u64 return in that path.
    let cases = [
        ("=MOD(5,2)", "1"),
        ("=MOD(-5,2)", "1"),
        ("=MOD(5,-2)", "-1"),
        ("=MOD(-5,-2)", "-1"),
        ("=MOD(0.3,0.1)", "0.09999999999999998"),
        ("=MOD(-0.3,0.1)", "2.7755575615628914e-17"),
        ("=MOD(0.3,-0.1)", "-2.7755575615628914e-17"),
        ("=MOD(-0.3,-0.1)", "-0.09999999999999998"),
        ("=MOD(1,0.1)", "0.09999999999999995"),
        ("=MOD(-1,0.1)", "5.551115123125783e-17"),
        ("=MOD(-1E-20,1)", "0"),
        ("=MOD(1E-20,-1)", "0"),
        ("=MOD(1E-20,1)", "1e-20"),
        ("=MOD(-1E-20,-1)", "-1e-20"),
        ("=MOD(112589999999.9,0.1)", "0.09998764648385788"),
        ("=MOD(1E-10,1E-22)", "9.99987835422989e-23"),
        ("=MOD(1E-100,1E-112)", "7.033270111770579e-117"),
        ("=MOD(1125900000000,1)", "#NUM!"),
        ("=MOD(-1125900000000,1)", "#NUM!"),
        ("=MOD(1125900000000,-1)", "#NUM!"),
        ("=MOD(-1125900000000,-1)", "#NUM!"),
        ("=MOD(2251800000000,2)", "#NUM!"),
        ("=MOD(1125900000000-1/4096,1)", "0.999755859375"),
        ("=MOD(-(1125900000000-1/4096),1)", "0.000244140625"),
        ("=MOD(1125900000000-1/4096,-1)", "-0.000244140625"),
        ("=MOD(1,1/1125900000000)", "#NUM!"),
        ("=MOD(1E-300,1E-300/3)", "0"),
        ("=MOD(-1E-300,1E-300/3)", "0"),
        ("=MOD(2^-1022*1.5,2^-1022)", "#NUM!"),
        ("=MOD(-(2^-1022*1.5),2^-1022)", "#NUM!"),
        ("=MOD(1E-300,1E-300/7)", "#NUM!"),
        ("=MOD(-1E-300,1E-300*(1+2^-52))", "#NUM!"),
        ("=MOD(1E-300,-1E-300*(1+2^-52))", "#NUM!"),
        ("=MOD(-(2^-1022),2^-1022*(1+2^-52))", "#NUM!"),
        ("=MOD(2^-1022,-(2^-1022)*(1+2^-52))", "#NUM!"),
        ("=MOD(-(2^-1021),2^-1021*(1+2^-52))", "#NUM!"),
        ("=MOD(2^-1021,-(2^-1021)*(1+2^-52))", "#NUM!"),
        ("=MOD(0,0)", "#DIV/0!"),
        ("=MOD(0,-1)", "0"),
        ("=MOD(1125900000000,0)", "#DIV/0!"),
        ("=MOD(\"bad\",0)", "#VALUE!"),
        ("=MOD(\"bad\",#N/A)", "#VALUE!"),
        ("=MOD(#N/A,\"bad\")", "#N/A"),
        ("=MOD(\"1E308\",#N/A)", "#VALUE!"),
        ("=MOD(\"1E-309\",0)", "#DIV/0!"),
        ("=MOD(3,TRUE)", "0"),
        ("=MOD(3,FALSE)", "#DIV/0!"),
        ("=MOD(3,)", "#DIV/0!"),
        ("=MOD(,3)", "0"),
        ("=IFERROR(MOD(\"bad\",0),42)", "42"),
    ];
    let mut book = Spreadsheet::new();
    book.edit(
        &cases
            .iter()
            .enumerate()
            .map(|(r, (s, _))| (0, r, 0, *s))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        let mut differences = Vec::new();
        for (row, (source, expected)) in cases.iter().enumerate() {
            let expected = if expected.starts_with('#') {
                Value::Error((*expected).into())
            } else {
                Value::Number(expected.parse().unwrap())
            };
            let cell = book.cell(0, row, 0);
            let actual = cell.as_ref().and_then(|c| c.value.as_ref());
            if actual != Some(&expected) {
                differences.push(format!("{source}: {actual:?}, expected {expected:?}"));
            }
        }
        assert!(
            differences.is_empty(),
            "cycle {cycle}:\n{}",
            differences.join("\n")
        );
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn excel_mod_broadcasts_errors_and_updates_reference_dependents() {
    let cases: &[(&str, &[&[&str]])] = &[
        ("=MOD({\"bad\",2},#N/A)", &[&["#VALUE!", "#N/A"]]),
        (
            "=MOD({\"bad\";2},{#N/A,0})",
            &[&["#VALUE!", "#VALUE!"], &["#N/A", "#DIV/0!"]],
        ),
        ("=MOD({\"bad\",2},0)", &[&["#VALUE!", "#DIV/0!"]]),
        ("=MOD(#N/A,{0,\"bad\"})", &[&["#N/A", "#N/A"]]),
        ("=MOD(2,{0,#N/A})", &[&["#DIV/0!", "#N/A"]]),
    ];
    let mut book = Spreadsheet::new();
    book.edit(
        &cases
            .iter()
            .enumerate()
            .map(|(i, (f, _))| (0, i * 3, 0, *f))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        let mut differences = Vec::new();
        for (i, (formula, expected)) in cases.iter().enumerate() {
            for (r, row) in expected.iter().enumerate() {
                for (c, error) in row.iter().enumerate() {
                    let cell = book.cell(0, i * 3 + r, c);
                    let actual = cell.as_ref().and_then(|c| c.value.as_ref());
                    let expected = Value::Error((*error).into());
                    if actual != Some(&expected) {
                        differences.push(format!(
                            "{formula} [{r},{c}]: {actual:?}, expected {expected:?}"
                        ));
                    }
                }
            }
        }
        assert!(
            differences.is_empty(),
            "cycle {cycle}:\n{}",
            differences.join("\n")
        );
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    book.edit(
        &[
            (0, 20, 0, "bad"),
            (0, 20, 1, "0"),
            (0, 20, 2, "=MOD(A21,B21)"),
            (0, 20, 3, "=IFERROR(C21,42)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        book.cell(0, 20, 2).unwrap().value,
        Some(Value::Error("#VALUE!".into()))
    );
    assert_eq!(book.cell(0, 20, 3).unwrap().value, Some(Value::Number(42.)));
    book.edit(&[(0, 20, 0, "-1"), (0, 20, 1, "0.1")], LIMIT)
        .unwrap();
    assert_eq!(
        book.cell(0, 20, 2).unwrap().value,
        Some(Value::Number(5.551115123125783e-17))
    );
    assert_eq!(
        book.cell(0, 20, 3).unwrap().value,
        Some(Value::Number(5.551115123125783e-17))
    );
}
