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
    assert_eq!(shell.exec("printf 'hello\\n' >a; printf '{\"x\":1}\\n' >longname; printf 'a\\nlongname\\n' >names").unwrap().exit_code, 0);
    shell
}

#[test]
fn no_buffer_matches_recorded_file_545_output() {
    // Recorded file/libmagic 5.45 output; no native reference executable in CI.
    for args in ["-n -f names", "--no-buffer --files-from=names", "-nf names"] {
        let result = shell().exec(&format!("file {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "a: ASCII text\nlongname: JSON text data\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn no_buffer_publishes_each_record_before_pulling_more_input() {
    let mut shell = shell();
    let mut observer = Shell::new(shell.fs().clone(), ShellOptions::default());
    let mut step = 0;
    let input = std::iter::from_fn(move || {
        step += 1;
        match step {
            1 => Some(Ok(b"a\nlong".to_vec())),
            2 => {
                assert_eq!(
                    observer.exec("cat result").unwrap().stdout,
                    "a: ASCII text\n"
                );
                Some(Ok(b"name".to_vec()))
            }
            _ => None,
        }
    });
    let result = shell
        .exec_with_stream("file -n -f - >result", input)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        shell.exec("cat result").unwrap().stdout,
        "a: ASCII text\nlongname: JSON text data\n"
    );
}

#[test]
fn no_buffer_keeps_list_option_snapshots_and_operand_order() {
    let result = shell()
        .exec("file -n longname -f names -b --mime-type -f names a")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "a: ASCII text\nlongname: JSON text data\ntext/plain\napplication/json\napplication/json\ntext/plain\n"
    );
}

#[test]
fn no_buffer_preserves_completed_output_on_input_failure() {
    let mut shell = shell();
    let result = shell
        .exec_with_stream(
            "file -n -f - >result",
            [Ok(b"a\n".to_vec()), Err("input failed".into())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("input failed"), "{result:?}");
    assert_eq!(shell.exec("cat result").unwrap().stdout, "a: ASCII text\n");
}

#[test]
fn no_buffer_obeys_input_and_output_budgets() {
    for (limits, limit) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 5,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        let error = shell
            .exec_with_stream(
                "file -n -f -",
                [Ok(b"a\n".to_vec()), Ok(b"longname\n".to_vec())].into_iter(),
            )
            .unwrap_err();
        assert!(error.contains(limit), "{error}");
    }
}

#[test]
fn no_buffer_stops_pulling_input_when_output_fails() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 5,
        ..Default::default()
    });
    let mut pulled = false;
    let input = std::iter::from_fn(move || {
        assert!(!pulled, "input was pulled after the output budget failed");
        pulled = true;
        Some(Ok(b"a\n".to_vec()))
    });
    let error = shell.exec_with_stream("file -n -f -", input).unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}

#[test]
fn no_buffer_handles_split_utf8_and_rejects_invalid_names_after_completed_records() {
    let mut shell = shell();
    shell.exec("cp a é").unwrap();
    let result = shell
        .exec_with_stream(
            "file --no-buffer -f -",
            [Ok(vec![0xc3]), Ok(vec![0xa9, b'\n', 0xff, b'\n'])].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert_eq!(result.stdout, "é: ASCII text\n");
    assert!(result.stderr.contains("UTF-8"), "{result:?}");
}
