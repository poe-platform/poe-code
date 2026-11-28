use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rst_exports_fee_table_to_saved_file_with_and_without_caption() {
    for caption in ["", "\n: Regional fees\n"] {
        let fs = MemoryVfs::new();
        fs.write_file(
            "/procedure.md",
            format!("| Item | Fee |\n|------|-----|\n| North | 93 |\n{caption}").as_bytes(),
        )
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.clone()),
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
        let output = String::from_utf8(fs.read_file("/report.rst").unwrap()).unwrap();
        assert!(output.contains(".. list-table::\n   :header-rows: 1\n\n   * - Item\n     - Fee\n   * - North\n     - 93"), "{output}");
        if !caption.is_empty() {
            assert!(output.contains("Regional fees"), "{output}");
        }
    }
}

#[test]
fn rst_table_keeps_empty_cells_and_inline_formatting() {
    let fs = MemoryVfs::new();
    fs.write_file(
        "/source.md",
        b"Before\n\n| Item | Fee |\n|---|---|\n| **North** | |\n| | `93` |\n\nAfter\n",
    )
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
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
