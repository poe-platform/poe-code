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

#[test]
fn table_sort_inputs_follow_relocated_formula_values() {
    let limit = 10_000_000;
    for columns in [false, true] {
        for formula in ["=A3", "=$A$3", "=A$3", "=$A3"] {
            let mut book = Spreadsheet::new();
            book.edit(&[(0,1,1,"Item"),(0,1,2,"Amount"),(0,2,0,"10"),
                (0,2,1,"Paper"),(0,2,2,formula)], limit).unwrap();
            book.add_table(0,"Orders",[1,1,2,2],limit).unwrap();
            let mut moved = Spreadsheet::from_json(&book.to_json(), limit).unwrap();
            moved.edit_axis(0,columns,0,1,limit).unwrap();
            assert!(book.table_column_inputs_match(0,&moved,0,&[1],limit).unwrap());
            assert!(moved.table_column_inputs_match(0,&book,0,&[1],limit).unwrap());
            assert!(book.table_column_inputs_match(0,&moved,0,&[1],1).is_err());
            let row = 2 + usize::from(!columns);
            let column = 2 + usize::from(columns);
            let mut dependency = Spreadsheet::from_json(&moved.to_json(), limit).unwrap();
            dependency.edit(&[(0,row,usize::from(columns),"11")],limit).unwrap();
            assert!(!book.table_column_inputs_match(0,&dependency,0,&[1],limit).unwrap());
            let mut edited = Spreadsheet::from_json(&moved.to_json(), limit).unwrap();
            edited.edit(&[(0,row,column,"=10")],limit).unwrap();
            // In-place formula edits still invalidate the original input even
            // when their calculated result happens to be unchanged.
            assert!(!moved.table_column_inputs_match(0,&edited,0,&[1],limit).unwrap());
            edited.edit(&[(0,row,column,"=11")],limit).unwrap();
            assert!(!book.table_column_inputs_match(0,&edited,0,&[1],limit).unwrap());
        }
    }
}
