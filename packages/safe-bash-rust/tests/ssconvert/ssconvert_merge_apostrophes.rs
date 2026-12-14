use safe_bash_rust::commands::spreadsheet::Spreadsheet;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn merged_apostrophe_sheet_reference_survives_edit_and_save() {
    let east = include_bytes!("../fixtures/ssconvert-apostrophes/east.xlsx");
    let west = include_bytes!("../fixtures/ssconvert-apostrophes/west.xlsx");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/east.xlsx",
        east,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/west.xlsx",
        west,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("ssconvert --merge-to=/regional.xlsx /east.xlsx /west.xlsx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/regional.xlsx",
        &Default::default(),
    ))
    .unwrap();
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(
        book.cell(2, 0, 1).unwrap().formula.as_deref(),
        Some("'May''s Sales(2)'!B1")
    );
    book.edit(&[(1, 0, 1, "1500")], LIMIT).unwrap();
    assert_eq!(book.display(2, 0, 1, LIMIT).unwrap(), "1500");
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "7");
    let mut reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    reopened.edit(&[(1, 0, 1, "1800")], LIMIT).unwrap();
    assert_eq!(reopened.display(2, 0, 1, LIMIT).unwrap(), "1800");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/east.xlsx",
            &Default::default()
        ))
        .unwrap(),
        east
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/west.xlsx",
            &Default::default()
        ))
        .unwrap(),
        west
    );
}
