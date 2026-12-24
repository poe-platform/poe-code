use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zip_missing_inputs_return_status_12_without_publishing_an_archive() {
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
        shell
            .exec("printf 'hello\\n' > a.txt; touch empty")
            .unwrap()
            .exit_code,
        0
    );

    // Recorded Info-ZIP Zip 3.0 result, without invoking a reference executable.
    for command in [
        "zip -q -X out.zip missing",
        "zip -q -X out missing also-missing",
    ] {
        let result = shell.exec(command).unwrap();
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
        assert!(
            stat_fuse_path(&fs.fuse(), b"/out.zip", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }

    // A missing operand must not prevent real inputs, including an empty file.
    let result = shell.exec("zip -q -X out.zip missing a.txt empty").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("unzip -Z -1 out.zip").unwrap().stdout,
        "a.txt\nempty\n"
    );
    assert_eq!(
        shell.exec("unzip -p out.zip a.txt").unwrap().stdout,
        "hello\n"
    );

    let original =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default())).unwrap();
    let result = shell.exec("zip -q -X out.zip missing").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (12, "\nzip error: Nothing to do! (out.zip)\n", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default())).unwrap(),
        original
    );
}
