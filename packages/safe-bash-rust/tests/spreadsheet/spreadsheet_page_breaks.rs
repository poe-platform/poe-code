use safe_bash_rust::commands::spreadsheet::{PageBreak, Spreadsheet};

const LIMIT: usize = 50_000_000;
const INVOICES: &[u8] = include_bytes!("../fixtures/invoice-page-break.xlsx");

#[test]
fn heading_insertion_keeps_invoices_on_separate_pages() {
    let mut book = Spreadsheet::import_xlsx(INVOICES, LIMIT).unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    for _ in 0..2 {
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(book.input(0, 1, 0), "INVOICE-101");
        assert_eq!(book.input(0, 2, 0), "INVOICE-202");
        let breaks = &book.sheets[0].print.row_breaks;
        assert_eq!(breaks.len(), 1);
        assert_eq!(breaks[0].id, 2);
        assert_eq!((breaks[0].min, breaks[0].max), (0, 16383));
        assert!(breaks[0].manual);
        assert!(!breaks[0].pivot);
    }
}

#[test]
fn axis_edits_move_breaks_and_remove_deleted_breaks_on_only_the_edited_sheet() {
    for columns in [false, true] {
        for (start, delta, expected) in [
            (0, 2, vec![3, 7, 10]),
            (5, 2, vec![1, 7, 10]),
            (9, 2, vec![1, 5, 8]),
            (0, -1, vec![0, 4, 7]),
            (4, -3, vec![1, 5]),
            (1, -8, vec![]),
        ] {
            let mut book = Spreadsheet::new();
            book.add_sheet("Unrelated").unwrap();
            for sheet in &mut book.sheets {
                for breaks in [&mut sheet.print.row_breaks, &mut sheet.print.column_breaks] {
                    *breaks = [1, 5, 8]
                        .into_iter()
                        .map(|id| PageBreak {
                            id,
                            min: 2,
                            max: 10,
                            manual: true,
                            pivot: true,
                        })
                        .collect();
                }
            }
            book.edit_axis(0, columns, start, delta, LIMIT).unwrap();
            let book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            for (index, sheet) in book.sheets.iter().enumerate() {
                for (is_columns, breaks) in [
                    (false, &sheet.print.row_breaks),
                    (true, &sheet.print.column_breaks),
                ] {
                    let ids: Vec<_> = breaks.iter().map(|b| b.id).collect();
                    assert_eq!(
                        ids,
                        if index == 0 && is_columns == columns {
                            expected.clone()
                        } else {
                            vec![1, 5, 8]
                        },
                        "columns={columns}, start={start}, delta={delta}, sheet={index}"
                    );
                    for b in breaks {
                        assert_eq!((b.min, b.max), (2, 10));
                        assert!(b.manual && b.pivot);
                    }
                }
            }
        }
    }
}

#[test]
fn insertion_rejects_page_break_overflow_without_changing_the_workbook() {
    for columns in [false, true] {
        let mut book = Spreadsheet::new();
        let breaks = if columns {
            &mut book.sheets[0].print.column_breaks
        } else {
            &mut book.sheets[0].print.row_breaks
        };
        breaks.push(PageBreak {
            id: if columns { 16383 } else { 1048575 },
            min: 0,
            max: 10,
            manual: true,
            pivot: false,
        });
        let before = book.to_json();
        assert!(book.edit_axis(0, columns, 0, 1, LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
}
