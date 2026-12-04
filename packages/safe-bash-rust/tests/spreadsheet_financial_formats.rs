use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn financial_currency_results_survive_json_and_excel_reopening() {
    // NPV/SLN/SYD/DB display examples from IronCalc f936620, test_fn_financial.rs
    // (MIT, src/commands/spreadsheet/LICENSE.IronCalc). Currency result categories
    // independently agree with LibreOffice 24.8.7.2, sc/source/core/tool/interpr2.cxx.
    let cases = [
        ("=NPV(1,1)", "$0.50"),
        ("=SLN(1,2,3)", "-$0.33"),
        ("=SYD(100,5,20,10)", "$4.98"),
        ("=DB(1000000,100000,6,1,7)", "$186,083.33"),
        ("=DDB(2400,300,10,1)", "$480.00"),
        ("=VDB(2400,300,10,0,1)", "$480.00"),
        ("=PV(0,2,-100)", "$200.00"),
        ("=FV(0,2,-100)", "$200.00"),
        ("=PMT(0,2,200)", "-$100.00"),
        ("=IPMT(0.1,1,2,200)", "-$20.00"),
        ("=PPMT(0,1,2,200)", "-$100.00"),
        ("=CUMIPMT(0.1,2,200,1,1,0)", "-$20.00"),
        ("=CUMPRINC(0.1,2,200,1,1,0)", "-$95.24"),
        ("=NPER(0,-100,200)", "2"),
        ("=TBILLPRICE(DATE(2008,3,31),DATE(2008,6,1),9%)", "$98.45"),
        ("=IF(FALSE,NPV(1,1),7)", "7"),
        ("=ABS(SLN(1,2,3))", "0.333333333333333"),
        ("=NPV(1,1)+1", "$1.50"),
        ("=NPV(1,1)/NPV(1,1)", "1"),
        ("=NPV(1,1)*2", "$1.00"),
        ("=LET(value,NPV(1,1),value)", "$0.50"),
    ];
    let mut book = Spreadsheet::new();
    let cells: Vec<_> = cases
        .iter()
        .enumerate()
        .map(|(r, (f, _))| (0, r, 0, *f))
        .collect();
    book.edit(&cells, LIMIT).unwrap();
    for reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(
                reopened.display(0, r, 0, LIMIT).unwrap(),
                *expected,
                "{formula}"
            );
        }
    }
}

#[test]
fn authored_formats_override_financial_defaults_without_rounding_calculations() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "2"),
            (0, 0, 1, "=SLN(1,A1,3)"),
            (0, 0, 2, "=B1*3"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "-$0.33");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "-$1.00");
    for (pattern, expected) in [
        (Some("0.000"), "-0.333"),
        (Some("\"€\"0.00"), "-€0.33"),
        (None, "-$0.33"),
    ] {
        let mut cell = book.cell(0, 0, 1).unwrap().into_owned();
        cell.format = pattern.map(str::to_owned);
        let before = book.to_json();
        assert!(
            book.replace_cells(vec![(0, 0, 1, Some(cell.clone()))], 1)
                .is_err()
        );
        assert_eq!(book.to_json(), before);
        book.replace_cells(vec![(0, 0, 1, Some(cell))], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected);
        for reopened in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), expected);
        }
    }
    book.edit(&[(0, 0, 0, "4")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "-$1.00");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "-$3.00");
    book.edit(&[(0, 0, 1, "=1+2")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "3");
}
