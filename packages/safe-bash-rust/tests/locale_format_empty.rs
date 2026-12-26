use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_format_flags_without_operands_produce_no_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LC_ALL".into(), "C".into())].into(),
            ..Default::default()
        },
    );
    // Recorded glibc 2.39 C-profile empty/keyword/report output, retaining the
    // virtual charmap list. No host locale command or data.
    for (args, stdout) in [
        ("-ck", ""),
        ("-c", ""),
        ("-k", ""),
        ("-c -k --", ""),
        ("--category-name --keyword-name", ""),
        (
            "-ck charmap decimal_point",
            "LC_CTYPE\ncharmap=\"ANSI_X3.4-1968\"\nLC_NUMERIC\ndecimal_point=\".\"\n",
        ),
        ("-ckm", "ANSI_X3.4-1968\nASCII\nISO-8859-1\nUTF-8\n"),
        (
            "",
            concat!(
                "LANG=\n",
                "LC_CTYPE=\"C\"\n",
                "LC_NUMERIC=\"C\"\n",
                "LC_TIME=\"C\"\n",
                "LC_COLLATE=\"C\"\n",
                "LC_MONETARY=\"C\"\n",
                "LC_MESSAGES=\"C\"\n",
                "LC_PAPER=\"C\"\n",
                "LC_NAME=\"C\"\n",
                "LC_ADDRESS=\"C\"\n",
                "LC_TELEPHONE=\"C\"\n",
                "LC_MEASUREMENT=\"C\"\n",
                "LC_IDENTIFICATION=\"C\"\n",
                "LC_ALL=C\n",
            ),
        ),
    ] {
        let result = shell.exec(&format!("locale {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{args}");
        assert_eq!(result.stderr.as_bytes(), b"", "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_empty_format_preserves_execution_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LC_ALL".into(), "C".into())].into(),
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    let result = shell.exec("locale -ck").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(
        shell
            .exec("locale -ck charmap")
            .unwrap_err()
            .contains("maxOutputBytes")
    );

    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("locale -ck")
            .unwrap_err()
            .contains("maxCommands")
    );

    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("locale -ck", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}
