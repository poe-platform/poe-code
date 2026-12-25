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
    shell
        .exec("printf 'hello\\n' >a; printf 'a\\n' >names")
        .unwrap();
    shell
}

#[test]
fn completed_list_output_survives_later_errors() {
    // Recorded file/libmagic 5.45 stdout before a missing list or invalid option:
    // ASCII text\n. No native executable is needed.
    // Keep this runtime's existing diagnostics and option-error status (2).
    for (tail, status, diagnostic) in [
        ("-f absent", 1, "absent"),
        ("--nonesuch", 2, "unsupported option"),
        ("--brief=value", 2, "unsupported option"),
        ("-f", 2, "requires an argument"),
        ("-F", 2, "requires an argument"),
        ("-P bytes=invalid", 2, "invalid parameter"),
        ("-e absent", 1, "unknown test"),
    ] {
        let result = shell().exec(&format!("file -b -f names {tail}")).unwrap();
        assert_eq!(result.stdout, "ASCII text\n", "{tail}: {result:?}");
        assert_eq!(result.exit_code, status, "{tail}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{tail}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn lists_keep_their_position_options_and_precede_operands_on_parse_failure() {
    let result = shell()
        .exec("file a -f names -b --mime-type --files-from=names --nonesuch")
        .unwrap();
    assert_eq!(result.stdout, "a: ASCII text\ntext/plain\n");
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("--nonesuch"));
}

#[test]
fn missing_list_stops_before_later_invalid_options() {
    let result = shell()
        .exec("file -b -f names -f absent --nonesuch")
        .unwrap();
    assert_eq!(result.stdout, "ASCII text\n");
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("absent"));
    assert!(!result.stderr.contains("--nonesuch"));
}

#[test]
fn stdin_list_output_is_retained_in_redirections_before_parse_failure() {
    let mut shell = shell();
    let result = shell
        .exec_with_stream(
            "file -b -f - --nonesuch >result",
            [Ok(b"a\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(shell.exec("cat result").unwrap().stdout, "ASCII text\n");
}

#[test]
fn output_failure_stops_before_later_options_or_more_input() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 5,
        ..Default::default()
    });
    let pulled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let input_pulled = pulled.clone();
    let input = std::iter::from_fn(move || {
        assert!(
            !input_pulled.swap(true, std::sync::atomic::Ordering::SeqCst),
            "input was pulled after output failed"
        );
        Some(Ok(b"a\n".to_vec()))
    });
    let error = shell
        .exec_with_stream("file -b -f - --nonesuch", input)
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert!(pulled.load(std::sync::atomic::Ordering::SeqCst));
}
