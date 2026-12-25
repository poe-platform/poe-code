use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rg_zero_max_count_skips_regex_and_input_processing() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/a",
        b"hit hit\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded ripgrep 14.1.1 and 16.0.0 results, without host-command execution.
    for args in ["-m0 '[' a", "-m0 '[' missing", "-m0 '[' -"] {
        let result = shell
            .exec_with_options(
                &format!("rg {args}"),
                ExecOptions {
                    stdin: Some("hit hit\n".into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", ""),
            "rg {args}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let invalid = shell.exec("rg -m1 '[' a").unwrap();
    assert_eq!(invalid.exit_code, 2);
    assert_eq!(invalid.stdout, "");
    assert!(invalid.stderr.contains("invalid"));
    let files = shell.exec("rg --files -m0 a").unwrap();
    assert_eq!(
        (
            files.exit_code,
            files.stdout.as_str(),
            files.stderr.as_str()
        ),
        (0, "a\n", "")
    );
}
