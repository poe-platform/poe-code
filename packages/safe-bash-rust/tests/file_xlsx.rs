use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn file_recognizes_real_xlsx_content_from_paths_and_stdin() {
    let workbook = include_bytes!("../../safe-bash-command-file/src/fixtures/book.xlsx");
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for name in ["book.xlsx", "misleading.txt", "upload", "账簿"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
            workbook,
            &Default::default(),
        ))
        .unwrap();
        for operand in [format!("/{name}"), format!("- </{name}")] {
            let result = shell
                .exec(&format!("file -b --mime-type {operand}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{operand}: {result:?}");
            assert_eq!(result.stderr, "", "{operand}");
            assert_eq!(
                result.stdout,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\n",
                "{operand}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn file_keeps_ordinary_and_malformed_zip_content_generic() {
    let nested = office_package_rust::write_zip_stored(&[("xl/workbook.xml", b"<workbook/>")]);
    for bytes in [
        office_package_rust::write_zip_stored(&[]),
        office_package_rust::write_zip_stored(&[("readme.txt", b"xl/workbook.xml")]),
        office_package_rust::write_zip_stored(&[("readme.txt", &nested)]),
        office_package_rust::write_zip_stored(&[("backup/xl/workbook.xml", b"<workbook/>")]),
        b"PK\x03\x04xl/workbook.xml".to_vec(),
        nested[..nested.len() - 1].to_vec(),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/book.xlsx",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("file -b --mime-type /book.xlsx\nfile -b --mime-type - </book.xlsx")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "application/zip\napplication/zip\n");
        assert!(!result.used_typescript_bridge);
    }
}
