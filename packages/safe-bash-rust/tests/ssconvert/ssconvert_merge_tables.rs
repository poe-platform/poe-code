use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;
const WEST: &[u8] = include_bytes!("../fixtures/ssconvert-tables/west.xlsx");
const COVER: &[u8] = include_bytes!("../fixtures/ssconvert-tables/cover.xlsx");

fn shell() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/west.xlsx",
        WEST,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/cover.xlsx",
        COVER,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn converted_and_merged_invoice_tables_recalculate_after_reopening() {
    for (command, sheet) in [
        ("ssconvert /west.xlsx /report.xlsx", 0),
        (
            "ssconvert --merge-to=/report.xlsx /west.xlsx /cover.xlsx",
            0,
        ),
        (
            "ssconvert --merge-to=/report.xlsx /cover.xlsx /west.xlsx",
            1,
        ),
    ] {
        let (fs, mut shell) = shell();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/report.xlsx",
            &Default::default(),
        ))
        .unwrap();
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(book.options.tables.len(), 1, "invoice table must survive");
        let table = &book.options.tables[0];
        assert_eq!(table.name, "InvoiceLines");
        assert_eq!(table.sheet, sheet);
        assert_eq!(table.area, [0, 0, 1, 1]);
        assert_eq!(table.columns, ["Order", "Total"]);
        assert!(table.header);
        assert!(table.filter.is_some());
        assert_eq!(book.display(sheet, 1, 3, LIMIT).unwrap(), "4250");
        book.edit(&[(sheet, 1, 1, "6000")], LIMIT).unwrap();
        assert_eq!(book.display(sheet, 1, 3, LIMIT).unwrap(), "6000");
        let saved = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(reopened.display(sheet, 1, 3, LIMIT).unwrap(), "6000");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/west.xlsx",
                &Default::default()
            ))
            .unwrap(),
            WEST
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/cover.xlsx",
                &Default::default()
            ))
            .unwrap(),
            COVER
        );
    }
}

#[test]
fn merged_tables_get_distinct_ids_and_bind_to_their_renamed_sheets() {
    let (fs, mut shell) = shell();
    let mut second = Spreadsheet::import_xlsx(WEST, LIMIT).unwrap();
    second.rename_table(0, "OtherLines", LIMIT).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/second.xlsx",
        &second.export_xlsx(LIMIT).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("ssconvert --merge-to=/report.xlsx /west.xlsx /second.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/report.xlsx",
        &Default::default(),
    ))
    .unwrap();
    let entries = parse_zip_archive(&bytes).unwrap();
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.options.tables.len(), 2);
    assert_eq!(book.sheets[1].name, "West(2)");
    for (sheet, name) in ["InvoiceLines", "OtherLines"].iter().enumerate() {
        assert_eq!(book.options.tables[sheet].name, *name);
        assert_eq!(book.options.tables[sheet].sheet, sheet);
        let id = sheet + 1;
        let table = entries
            .iter()
            .find(|e| e.name == format!("xl/tables/table{id}.xml"))
            .unwrap();
        assert!(
            std::str::from_utf8(&table.content)
                .unwrap()
                .contains(&format!("id=\"{id}\""))
        );
        let rels = entries
            .iter()
            .find(|e| e.name == format!("xl/worksheets/_rels/sheet{id}.xml.rels"))
            .unwrap();
        assert!(
            std::str::from_utf8(&rels.content)
                .unwrap()
                .contains(&format!("Target=\"../tables/table{id}.xml\""))
        );
    }
    book.edit(&[(0, 1, 1, "6000"), (1, 1, 1, "7000")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "6000");
    assert_eq!(book.display(1, 1, 3, LIMIT).unwrap(), "7000");
}

#[test]
fn duplicate_table_names_reject_merge_without_changing_files() {
    for name in ["InvoiceLines", "invoicelines"] {
        let (fs, mut shell) = shell();
        let mut second = Spreadsheet::import_xlsx(WEST, LIMIT).unwrap();
        second.rename_table(0, name, LIMIT).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/second.xlsx",
            &second.export_xlsx(LIMIT).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.xlsx",
            b"existing output",
            &Default::default(),
        ))
        .unwrap();
        let before = fs.export_entries().unwrap();
        let result = shell
            .exec("ssconvert --merge-to=/report.xlsx /west.xlsx /second.xlsx")
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result.stderr.contains("Name conflict during merge:"),
            "{}",
            result.stderr
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn table_and_workbook_name_conflicts_reject_merge_in_either_order() {
    let (fs, mut shell) = shell();
    let mut book = Spreadsheet::import_xlsx(WEST, LIMIT).unwrap();
    book.rename_table(0, "ContractAmount", LIMIT).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/table.xlsx",
        &book.export_xlsx(LIMIT).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/contract.xlsx",
        include_bytes!("../fixtures/ssconvert-names/contract.xlsx"),
        &Default::default(),
    ))
    .unwrap();
    for inputs in ["/table.xlsx /contract.xlsx", "/contract.xlsx /table.xlsx"] {
        let before = fs.export_entries().unwrap();
        let result = shell
            .exec(&format!("ssconvert --merge-to=/report.xlsx {inputs}"))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result.stderr.contains("Name conflict during merge:"),
            "{}",
            result.stderr
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn merge_preserves_table_styles_and_retargets_calculated_columns() {
    use safe_bash_rust::commands::spreadsheet::{CalculatedColumn, TableStyle};
    let (fs, mut shell) = shell();
    let mut cover = Spreadsheet::import_xlsx(COVER, LIMIT).unwrap();
    cover.rename_sheet(0, "West", LIMIT).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/cover.xlsx",
        &cover.export_xlsx(LIMIT).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let mut west = Spreadsheet::import_xlsx(WEST, LIMIT).unwrap();
    west.options.tables[0].style = Some(TableStyle {
        name: Some("TableStyleMedium2".into()),
        show_first_column: true,
        show_last_column: false,
        show_row_stripes: true,
        show_column_stripes: false,
    });
    west.options.tables[0].calculated_columns.insert(
        0,
        CalculatedColumn {
            formula: "West!B2".into(),
            array: false,
            origin_row: None,
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/west.xlsx",
        &west.export_xlsx(LIMIT).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("ssconvert --merge-to=/report.xlsx /cover.xlsx /west.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let book = Spreadsheet::import_xlsx(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/report.xlsx",
            &Default::default(),
        ))
        .unwrap(),
        LIMIT,
    )
    .unwrap();
    let table = &book.options.tables[0];
    let style = table.style.as_ref().unwrap();
    assert_eq!(style.name.as_deref(), Some("TableStyleMedium2"));
    assert!(style.show_first_column);
    assert!(style.show_row_stripes);
    assert!(!style.show_last_column);
    assert!(!style.show_column_stripes);
    assert_eq!(table.calculated_columns[&0].formula, "'West(2)'!B2");
}
