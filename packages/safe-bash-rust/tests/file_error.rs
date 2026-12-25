use safe_bash_rust::{BackendMode, Shell, ShellOptions};

#[test]
fn file_error_mode_matches_recorded_missing_path_results() {
    // Recorded file/libmagic 5.45 output from the missing-path reproduction.
    // Keep the reference results here; CI does not invoke a host file binary.
    for (args, exit_code, stdout) in [
        (
            "-E absent a",
            1,
            "absent: ERROR: cannot stat `absent' (No such file or directory)\na:      ASCII text\n",
        ),
        (
            "absent a",
            0,
            "absent: cannot open `absent' (No such file or directory)\na:      ASCII text\n",
        ),
        ("-E a", 0, "a: ASCII text\n"),
        (
            "-Eb absent a",
            1,
            "ERROR: cannot stat `absent' (No such file or directory)\nASCII text\n",
        ),
        (
            "-Eb a absent",
            1,
            "ASCII text\nERROR: cannot stat `absent' (No such file or directory)\n",
        ),
        (
            "-Eb -f names",
            1,
            "ERROR: cannot stat `absent' (No such file or directory)\nASCII text\n",
        ),
        (
            "-b -f names -E a",
            0,
            "cannot open `absent' (No such file or directory)\nASCII text\nASCII text\n",
        ),
        (
            "-E --mime-type absent a",
            1,
            "absent: ERROR: cannot stat `absent' (No such file or directory)\na:      text/plain\n",
        ),
    ] {
        let (base, _) = Shell::with_memory_fs();
        let mut shell = Shell::new(
            base.fs().clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf 'hello\\n' >a; printf 'absent\\na\\n' >names; file {args}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, exit_code, "{args}: {result:?}");
        assert_eq!(result.stdout, stdout, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}
