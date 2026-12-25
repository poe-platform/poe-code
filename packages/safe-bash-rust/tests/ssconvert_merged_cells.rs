use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;
// XlsxWriter 3.2.5: Minimal has A1="Value", A2:C2="Merged".
// Recorded LibreOffice 27.2.0.0.alpha0 conversion (7528c0d406012e10c6ce34c3f24bf277302ec695):
// anchor text "Merged", number-columns-spanned=3, followed by two covered cells.
// Rectangle adds vertical coverage, surrounding values and a blank merged anchor.
const INPUT: &[u8] = include_bytes!("fixtures/ssconvert-merged-cells.xlsx");

#[test]
fn xlsx_merged_cells_survive_ods_conversion_and_readback() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/merged.xlsx",
        INPUT,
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
    for command in [
        "ssconvert /merged.xlsx /merged.ods",
        "ssconvert /merged.ods /readback.ods",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
    for path in ["/merged.ods", "/readback.ods"] {
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let parts = parse_zip_archive(&bytes).unwrap();
        let content = &parts
            .iter()
            .find(|part| part.name == "content.xml")
            .unwrap()
            .content;
        let xml = std::str::from_utf8(content).unwrap();
        assert!(
            xml.contains(r#"table:number-columns-spanned="3" table:number-rows-spanned="1""#),
            "missing horizontal span in {path}"
        );
        assert!(
            xml.contains(r#"<table:covered-table-cell table:number-columns-repeated="2"/>"#),
            "missing covered cells in {path}"
        );
        assert!(
            xml.contains(r#"table:number-columns-spanned="3" table:number-rows-spanned="3""#),
            "missing rectangular span in {path}"
        );
        assert!(
            xml.contains(r#"table:number-columns-spanned="2" table:number-rows-spanned="2""#),
            "missing blank span in {path}"
        );
        let result = shell
            .exec(&format!("ssconvert {path} /reopened.xlsx"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/reopened.xlsx",
            &Default::default(),
        ))
        .unwrap();
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(book.sheets[0].merges, [[1, 0, 3, 1]]);
        assert_eq!(book.sheets[1].merges, [[2, 1, 3, 3], [7, 5, 2, 2]]);
        for (sheet, row, column, expected) in [
            (0, 0, 0, "Value"),
            (0, 1, 0, "Merged"),
            (1, 2, 1, "Rectangle"),
            (1, 2, 4, "Right"),
            (1, 3, 0, "Left"),
            (1, 5, 3, "Below"),
            (1, 7, 5, ""),
        ] {
            assert_eq!(book.display(sheet, row, column, LIMIT).unwrap(), expected);
        }
    }
}
