use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;
fn book() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(&[(0,0,0,"Key"), (0,1,0,"=$F$1"), (0,2,0,"10"), (0,0,5,"5")], LIMIT).unwrap();
    book.add_table(0,"Records",[0,0,2,1],LIMIT).unwrap();
    book.sort_table(0,0,false,LIMIT).unwrap();
    book
}
#[test]
fn sort_input_comparison_detects_formula_dependencies_and_changed_input() {
    let original = book();
    for edit in [(0,0,5,"6"), (0,1,0,"=$F$1+0"), (0,2,0,"11")] {
        let mut next = Spreadsheet::from_json(&original.to_json(), LIMIT).unwrap();
        next.edit(&[edit],LIMIT).unwrap();
        assert!(!original.table_column_inputs_match(0,&next,0,&[0],LIMIT).unwrap());
    }
}
#[test]
fn sort_input_comparison_ignores_appearance_and_unrelated_cells() {
    let original = book();
    let mut next = Spreadsheet::from_json(&original.to_json(), LIMIT).unwrap();
    let mut cell = next.sheets[0].cells[&(1,0)].clone();
    cell.format = Some("0.00".into());
    next.replace_cells(vec![(0,1,0,Some(cell))],LIMIT).unwrap();
    next.edit(&[(0,1,1,"Label"),(0,200,50,"Unrelated")],LIMIT).unwrap();
    assert!(original.table_column_inputs_match(0,&next,0,&[0],LIMIT).unwrap());
    assert!(original.table_column_inputs_match(0,&next,0,&[0],1).is_err());
    assert!(original.table_column_inputs_match(99,&next,0,&[0],LIMIT).is_err());
}
#[test]
fn sort_input_comparison_tracks_spilled_values_without_changing_caches() {
    let mut original = Spreadsheet::new();
    original.edit(&[(0,0,0,"Key"),(0,0,2,"=SEQUENCE(3,1,1,1)"),(0,1,0,"=C2"),(0,2,0,"=C3")],LIMIT).unwrap();
    original.add_table(0,"Records",[0,0,2,0],LIMIT).unwrap();
    original.sort_table(0,0,false,LIMIT).unwrap();
    let mut next = Spreadsheet::from_json(&original.to_json(), LIMIT).unwrap();
    next.edit(&[(0,0,2,"=SEQUENCE(3,1,1,2)")],LIMIT).unwrap();
    let saved = next.to_json();
    assert!(!original.table_column_inputs_match(0,&next,0,&[0],LIMIT).unwrap());
    assert_eq!(next.to_json(),saved);
}
