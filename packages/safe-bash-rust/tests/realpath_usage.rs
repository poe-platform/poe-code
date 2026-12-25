use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn usage_errors_return_one_without_output() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.7/9.10 contract: status 1, empty stdout,
    // and a diagnostic. Keep current native diagnostic bytes, including the
    // long-option parser's help footer.
    for (args, stderr) in [
        ("", "realpath: missing operand\n"),
        ("--", "realpath: missing operand\n"),
        (
            "--unknown",
            "realpath: unrecognized option '--unknown'\nTry 'realpath --help' for more information.\n",
        ),
        ("-Q", "realpath: invalid option -- 'Q'\n"),
        (
            "--relative-to",
            "realpath: option '--relative-to' requires an argument\nTry 'realpath --help' for more information.\n",
        ),
        (
            "--relative-base",
            "realpath: option '--relative-base' requires an argument\nTry 'realpath --help' for more information.\n",
        ),
        (
            "/ --unknown",
            "realpath: unrecognized option '--unknown'\nTry 'realpath --help' for more information.\n",
        ),
    ] {
        for quiet in ["", "-q"] {
            let script = format!("realpath {quiet} {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", stderr),
                "{script}"
            );
        }
    }
}

#[test]
fn valid_options_and_filesystem_failures_keep_status_and_output() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    for (script, code, stdout, stderr) in [
        ("realpath /", 0, "/\n", ""),
        ("realpath -z /", 0, "/\0", ""),
        ("realpath --relative-to / /", 0, ".\n", ""),
        ("realpath --relative-base / /", 0, ".\n", ""),
        ("realpath -- --unknown", 0, "/--unknown\n", ""),
        (
            "realpath -e /missing /",
            1,
            "/\n",
            "realpath: ENOENT: no such file or directory, realpath '/missing'\n",
        ),
        ("realpath -qe /missing /", 1, "/\n", ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{script}"
        );
    }
}
