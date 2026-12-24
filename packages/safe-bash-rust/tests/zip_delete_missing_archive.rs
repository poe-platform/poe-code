use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zip_delete_missing_archive_returns_status_12_without_creating_output() {
    for command in [
        "zip -q -X -d out.zip a.txt",
        "zip -d out.zip a.txt",
        "zip --delete out a.txt",
        "zip -qd out.zip a.txt --out copy.zip",
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell.exec("printf 'hello\\n' > a.txt").unwrap().exit_code,
            0
        );
        let files = shell.exec("ls").unwrap().stdout;
        let result = shell.exec(command).unwrap();
        // Recorded Info-ZIP Zip 3.0 output; no reference executable runs here.
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (12, "\nzip error: Nothing to do! (out.zip)\n", ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("ls").unwrap().stdout, files);
        assert_eq!(shell.exec("cat a.txt").unwrap().stdout, "hello\n");
    }
}

#[test]
fn zip_missing_copy_and_invalid_delete_preserve_archive_errors() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell.exec("printf broken > broken.zip").unwrap().exit_code,
        0
    );
    let files = shell.exec("ls").unwrap().stdout;
    for (command, code, diagnostic) in [
        (
            "zip -qU out.zip a.txt --out copy.zip",
            1,
            "zip: cannot read out.zip\n",
        ),
        (
            "zip -qd broken.zip a.txt --out copy.zip",
            2,
            "zip: ZIP missing end record\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, "", diagnostic),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("ls").unwrap().stdout, files);
        assert_eq!(shell.exec("cat broken.zip").unwrap().stdout, "broken");
    }
}
