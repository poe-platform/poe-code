use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, ExecutionBudget, MemoryVfs, Shell, ShellLimits,
    ShellOptions,
};
use std::sync::Arc;

#[test]
fn newline_mode_matches_recorded_dos2unix_751_results() {
    // Original dos2unix/unix2dos 7.5.1, LC_ALL=C.UTF-8. Keep recorded outputs
    // in the test; no native reference executable is needed at test time.
    let mut failures = Vec::new();
    for (command, input, expected) in [
        ("unix2dos", "A\r\n", "A\r\n"),
        ("unix2dos", "A\r\nB\n", "A\r\nB\r\n\r\n"),
        ("unix2dos", "A\n", "A\r\n\r\n"),
        ("unix2dos", "A\rB\r", "A\rB\r"),
        ("unix2dos", "", ""),
        ("dos2unix", "A\r\n", "A\n\n"),
        ("dos2unix", "A\r\nB\n", "A\n\nB\n"),
        ("dos2unix", "A\n", "A\n"),
        ("dos2unix", "A\rB\r", "A\rB\r"),
    ] {
        for option in ["-l", "--newline"] {
            let result = try_run_coreutil(
                command,
                &[option.into()],
                input,
                "/",
                &Default::default(),
                &MemoryVfs::new().fuse(),
                &ExecutionBudget::default(),
            )
            .unwrap();
            if result.exit_code != 0 || result.stdout != expected || !result.stderr.is_empty() {
                failures.push(format!(
                    "{command} {option}, input {input:?}: {result:?}; expected {expected:?}"
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn newline_mode_preserves_crlf_through_native_virtual_files() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf 'A\\r\\nB\\n' > /input; unix2dos -q -l -n /input /output && cat /output")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A\r\nB\r\n\r\n");
    assert_eq!(result.stderr, "");

    let result = shell.exec("unix2dos -q -O /input").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A\r\nB\r\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn newline_mode_obeys_output_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 7,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "unix2dos -l",
            ExecOptions {
                stdin: Some("A\r\nB\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");

    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable("unix2dos -l", ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
