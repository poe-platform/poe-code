use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rst_preserves_fenced_code_in_saved_output() {
    let fs = MemoryVfs::new();
    fs.write_file(
        "/source.md",
        b"Use `a < b && x` exactly.\n\n```python\nprint('Total: 42')\n  # indented block\n```\n",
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
        .exec("pandoc -f markdown -t rst -o result.rst source.md")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(
        fs.read_file("/result.rst").unwrap(),
        b"Use ``a < b && x`` exactly.\n\n.. code:: python\n\n   print('Total: 42')\n     # indented block\n"
    );
}

#[test]
fn rst_preserves_unlabelled_code_and_literal_whitespace() {
    let fs = MemoryVfs::new();
    fs.write_file(
        "/source.md",
        b"```\n<raw> & *literal* \\\n\n  indented  \n\twith tab\n```\n\nAfter.\n",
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
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "::\n\n   <raw> & *literal* \\\n\n     indented  \n       with tab\n\nAfter.\n"
    );
}
