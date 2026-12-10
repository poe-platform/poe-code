use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rst_exports_fee_table_to_saved_file_with_and_without_caption() {
    for caption in ["", "\n: Regional fees\n"] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/procedure.md",
            format!("| Item | Fee |\n|------|-----|\n| North | 93 |\n{caption}").as_bytes(),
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
            .exec("pandoc -f markdown -t rst procedure.md -o report.rst")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        let output = String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/report.rst",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        assert!(output.contains(".. list-table::\n   :header-rows: 1\n\n   * - Item\n     - Fee\n   * - North\n     - 93"), "{output}");
        if !caption.is_empty() {
            assert!(output.contains("Regional fees"), "{output}");
        }
    }
}

#[test]
fn rst_table_keeps_empty_cells_and_inline_formatting() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        b"Before\n\n| Item | Fee |\n|---|---|\n| **North** | |\n| | `93` |\n\nAfter\n",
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
    let result = shell.exec("pandoc -f markdown -t rst source.md").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "Before\n\n.. list-table::\n   :header-rows: 1\n\n   * - Item\n     - Fee\n   * - **North**\n     - \n   * - \n     - ``93``\n\nAfter\n"
    );
}
