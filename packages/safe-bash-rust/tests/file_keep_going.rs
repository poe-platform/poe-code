use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

fn shell() -> Shell {
    let (base, _) = Shell::with_memory_fs();
    let mut shell = Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf '{\"x\":1}\\n' >longname; printf 'hello\\n' >a; touch empty; printf 'longname\\n' >names")
            .unwrap()
            .exit_code,
        0
    );
    shell
}

#[test]
fn keep_going_matches_recorded_json_results() {
    // Recorded file/libmagic 5.45 results. CI needs no host file executable.
    for (args, expected) in [
        ("-bk longname", "JSON text data\\012- , ASCII text\n"),
        ("-bkr longname", "JSON text data\n- , ASCII text\n"),
        (
            "--brief --keep-going longname",
            "JSON text data\\012- , ASCII text\n",
        ),
        (
            "--brief --keep-going --raw longname",
            "JSON text data\n- , ASCII text\n",
        ),
        ("-b longname", "JSON text data\n"),
        ("-br longname", "JSON text data\n"),
        (
            "-bki longname",
            "application/json\\012- text/plain; charset=us-ascii\n",
        ),
        (
            "-bkr --mime-type longname",
            "application/json\n- text/plain\n",
        ),
        ("-bk --mime-encoding longname", "\\012- us-ascii\n"),
        ("-bk a", "ASCII text\n"),
        ("-bk empty", "empty\n"),
    ] {
        let result = shell().exec(&format!("file {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn keep_going_applies_to_stdin_and_filename_list_option_snapshots() {
    for (script, expected) in [
        (
            "cat longname | file -bk -",
            "JSON text data\\012- , ASCII text\n",
        ),
        (
            "file -b -f names -k -f names -r longname",
            "JSON text data\nJSON text data\\012- , ASCII text\nJSON text data\n- , ASCII text\n",
        ),
        (
            "file -k longname",
            "longname: JSON text data\\012- , ASCII text\n",
        ),
        (
            "file -k00 longname",
            "longname\0JSON text data\\012- , ASCII text\0",
        ),
    ] {
        let result = shell().exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn keep_going_describes_json_text_encoding_and_line_ending() {
    // Additional recorded file/libmagic 5.45 results.
    for (input, expected) in [
        (
            "{\"x\":1}",
            "JSON text data\\012- , ASCII text, with no line terminators\n",
        ),
        (
            "{\"x\":\"é\"}\\n",
            "JSON text data\\012- , Unicode text, UTF-8 text\n",
        ),
    ] {
        let result = shell()
            .exec(&format!("printf '{input}' | file -bk -"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn keep_going_obeys_input_and_continuation_output_budgets() {
    for (limits, limit) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                // The first match fits; the additional text match does not.
                max_output_bytes: 20,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        for script in ["file -bk longname", "file -bkr longname", "file -bk -"] {
            let mut shell = shell();
            shell.set_limits(limits.clone());
            let error = shell
                .exec_with_stream(script, [Ok(b"{\"x\":1}\n".to_vec())].into_iter())
                .expect_err(&format!("{script}: {limit}"));
            assert!(error.contains(limit), "{script}: {error}");
        }
    }
}
