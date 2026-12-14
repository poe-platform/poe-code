use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 128 * 1024 * 1024;
const EXAMPLE: &[u8] = include_bytes!("../fixtures/closedxml-pivot-collapsed-fields.xlsx");

#[test]
fn closedxml_names_are_scoped_to_the_destination_worksheet() {
    // Unchanged ClosedXML 057f5976 Examples/PivotTables/PivotTables.xlsx
    // (MIT, LICENSE.ClosedXML). The example creates "pvt" on pvt1, pvt2, pvt3.
    let book = Spreadsheet::import_xlsx(EXAMPLE, LIMIT).unwrap();
    for restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.options.pivots.len(), 10);
        let mut sheets = restored
            .options
            .pivots
            .values()
            .filter(|p| p.name == "pvt")
            .map(|p| restored.sheets[p.sheet].name.as_str())
            .collect::<Vec<_>>();
        sheets.sort();
        assert_eq!(sheets, ["pvt1", "pvt2", "pvt3"]);
    }
}

#[test]
fn duplicate_names_on_the_same_worksheet_are_rejected_atomically() {
    let mut book = Spreadsheet::import_xlsx(EXAMPLE, LIMIT).unwrap();
    let mut pivot = book
        .options
        .pivots
        .values()
        .find(|p| p.name == "pvt")
        .unwrap()
        .clone();
    pivot.name = "PVT".into();
    pivot.row = 100;
    let before = book.to_json();
    assert!(book.set_pivot("another", Some(pivot), LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn generated_import_ids_cannot_overwrite_another_pivots_name() {
    let mut book = Spreadsheet::import_xlsx(EXAMPLE, LIMIT).unwrap();
    let mut pivot = book
        .options
        .pivots
        .values()
        .find(|p| p.name == "pvt")
        .unwrap()
        .clone();
    pivot.sheet = book.add_sheet("Collision").unwrap();
    pivot.name = "pivot-1".into();
    book.set_pivot("collision", Some(pivot), LIMIT).unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(restored.options.pivots.len(), 11);
    assert_eq!(
        restored
            .options
            .pivots
            .values()
            .filter(|p| p.name == "pvt")
            .count(),
        3
    );
    assert_eq!(
        restored
            .options
            .pivots
            .values()
            .filter(|p| p.name == "pivot-1")
            .count(),
        1
    );
}

#[test]
fn long_display_names_do_not_exceed_the_internal_id_limit() {
    let mut book = Spreadsheet::import_xlsx(EXAMPLE, LIMIT).unwrap();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    pivot.name = "é".repeat(130);
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(restored.options.pivots.len(), 10);
    assert!(
        restored
            .options
            .pivots
            .values()
            .any(|p| p.name == pivot.name)
    );
    assert!(restored.options.pivots.keys().all(|id| id.len() <= 256));
}
