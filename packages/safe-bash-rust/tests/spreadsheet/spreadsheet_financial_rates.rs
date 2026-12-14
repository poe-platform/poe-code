use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn financial_rates_infer_percent_through_references_and_round_trips() {
    // Treasury display results from IronCalc f936620's original
    // test_fn_financial::{fn_tbilleq,fn_tbillyield} (MIT OR Apache-2.0).
    let formulas = [
        ("=TBILLEQ(DATE(2008,3,31),DATE(2008,6,1),A1)", "9.42%"),
        ("=TBILLYIELD(DATE(2008,3,31),DATE(2008,6,1),98.45)", "9.14%"),
        ("=RATE(1,0,-100,110)", "10.00%"),
        ("=IRR({-100,110})", "10.00%"),
        ("=MIRR({-100,121},0,0)", "21.00%"),
        ("=B1", "9.42%"),
        ("=IF(TRUE,B2,0)", "9.14%"),
        ("=IF(FALSE,B2,7)", "7"),
        ("=TBILLYIELD(400,500,0)", "#NUM!"),
    ];
    let mut book = Spreadsheet::new();
    let mut cells: Vec<_> = formulas
        .iter()
        .enumerate()
        .map(|(r, (f, _))| (0, r, 1, *f))
        .collect();
    cells.push((0, 0, 0, "9.14%"));
    book.edit(&cells, LIMIT).unwrap();
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, (formula, expected)) in formulas.iter().enumerate() {
            assert_eq!(
                reopened.display(0, row, 1, LIMIT).unwrap(),
                *expected,
                "{formula}"
            );
        }
        let Some(safe_bash_rust::commands::spreadsheet::Value::Number(rate)) =
            reopened.cell(0, 0, 1).unwrap().value
        else {
            panic!()
        };
        assert!((rate - 0.094151493565943).abs() < 1e-14, "{rate}");
        reopened.edit(&[(0, 0, 0, "5%")], LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), "5.11%");
        assert_eq!(reopened.display(0, 5, 1, LIMIT).unwrap(), "5.11%");
    }
    let mut cell = book.cell(0, 0, 1).unwrap().into_owned();
    cell.format = Some("0.0000".into());
    book.replace_cells(vec![(0, 0, 1, Some(cell))], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "0.0942");
    book.edit(&[(0, 2, 1, "=1+2")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "3");
}
