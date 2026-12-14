use safe_bash_rust::commands::spreadsheet::Spreadsheet;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn libreoffice_ods_number_formats_survive_conversion() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/fmt.ods",
        include_bytes!("../fixtures/ssconvert-ods-number-formats.ods"),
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
        "ssconvert /fmt.ods /out.xlsx",
        "ssconvert -T Gnumeric_stf:stf_assistant -O format=preserve /fmt.ods /out.txt",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
    let book = Spreadsheet::import_xlsx(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.xlsx",
            &Default::default(),
        ))
        .unwrap(),
        64 * 1024 * 1024,
    )
    .unwrap();
    for (row, expected) in [(0, "# ?/?"), (1, "[mm]\":\"ss"), (2, "mm\":\"ss.0")] {
        assert_eq!(
            book.cell(0, row, 1).unwrap().format.as_deref(),
            Some(expected)
        );
    }
    for (row, col, expected) in [
        (0, 1, "1234 1/2"),
        (0, 2, "1/4"),
        (1, 1, "1800:00"),
        (1, 2, "720:00"),
        (2, 1, "00:01.1"),
        (2, 2, "00:00.0"),
    ] {
        assert_eq!(
            book.display(0, row, col, 64 * 1024 * 1024).unwrap().trim(),
            expected
        );
    }
    let text = String::from_utf8(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap(),
    )
    .unwrap();
    assert!(text.contains("1800:00,720:00"), "{text}");
    assert!(text.contains("00:00.0"), "{text}");
    assert!(text.contains("1/2"), "{text}");
    assert!(text.contains("1/4"), "{text}");
}
