use safe_bash_rust::commands::spreadsheet::Spreadsheet;
use std::sync::Arc;

#[test]
fn gnumeric_default_columns_fit_the_import_budget_and_keep_their_formatting() {
    // Stock Gnumeric: ssconvert --recalc --export-type=Gnumeric_Excel:xlsx.
    // Both sheets declare style 0 across all 16,384 columns.
    let limit = 50_000_000;
    let book = Spreadsheet::import_xlsx(include_bytes!("../fixtures/gnumeric-two-sheets.xlsx"), limit)
        .unwrap();
    let json = Spreadsheet::from_json(&book.to_json(), limit).unwrap();
    let xlsx = Spreadsheet::import_xlsx(&book.export_xlsx(limit).unwrap(), limit).unwrap();
    for imported in [&book, &json, &xlsx] {
        assert_eq!(imported.sheets.len(), 2);
        assert_eq!(imported.options.styles.len(), 1);
        for (index, (name, value)) in [("Orders", "3"), ("Report", "2")].iter().enumerate() {
            let sheet = &imported.sheets[index];
            assert_eq!(sheet.name, *name);
            assert_eq!(imported.display(index, 0, 0, limit).unwrap(), *value);
            assert_eq!(sheet.cells.len(), 1);
            assert_eq!(sheet.columns.len(), 16_384);
            for column in [0, 16_383] {
                let axis = &sheet.columns[&column];
                assert_eq!(axis.size, book.sheets[index].columns[&column].size);
                let style = axis.style.as_ref().unwrap();
                assert_eq!(style.family, "Sans");
                assert!(*style == *book.sheets[index].columns[&column].style.as_ref().unwrap());
                assert!(Arc::ptr_eq(
                    style,
                    imported.options.styles.values().next().unwrap()
                ));
                assert!(imported.cell_style(index, 100, column).unwrap() == style.as_ref());
            }
        }
    }
}
