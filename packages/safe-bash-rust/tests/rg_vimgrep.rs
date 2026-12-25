use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn vimgrep_emits_each_match_with_its_byte_column() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"hit hit\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded ripgrep 14.1.1 output; no host commands or filesystem writes.
    for (args, expected, code) in [
        ("--vimgrep hit a", "a:1:1:hit hit\na:1:5:hit hit\n", 0),
        ("hit a", "hit hit\n", 0),
        ("--vimgrep absent a", "", 1),
        ("--vimgrep -o hit a", "a:1:1:hit\na:1:5:hit\n", 0),
        ("--vimgrep -c hit a", "a:1\n", 0),
        ("--vimgrep -q hit a", "", 0),
    ] {
        let result = shell.exec(&format!("rg {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, expected, ""),
            "rg {args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn vimgrep_preserves_stdin_byte_columns_and_record_modes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, input, expected) in [
        (
            "hit",
            "skip\né hit hit\n",
            "<stdin>:2:4:é hit hit\n<stdin>:2:8:é hit hit\n",
        ),
        (
            "--heading hit",
            "hit hit\n",
            "<stdin>:1:1:hit hit\n<stdin>:1:5:hit hit\n",
        ),
        ("-I hit", "hit hit\n", "1:1:hit hit\n1:5:hit hit\n"),
        (
            "-m 1 hit",
            "hit hit\nhit\n",
            "<stdin>:1:1:hit hit\n<stdin>:1:5:hit hit\n",
        ),
        (
            "-A 1 hit",
            "hit hit\ntail\n",
            "<stdin>:1:1:hit hit\n<stdin>:1:5:hit hit\n<stdin>-2-tail\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("rg --vimgrep {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn repeated_vimgrep_records_obey_the_output_budget() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 30,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "rg --vimgrep hit",
            ExecOptions {
                stdin: Some("hit hit\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}

#[test]
fn vimgrep_obeys_cancellation() {
    use safe_bash_rust::CancellationToken;

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(
            "rg --vimgrep hit",
            ExecOptions {
                stdin: Some("hit hit\n".into()),
                ..Default::default()
            },
            token,
        )
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
