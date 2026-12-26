use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_invalid_options_return_usage_status() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU glibc 2.39 records status 64 and empty stdout for invalid options.
    // Retain the native runtime's diagnostic bytes; no host commands in tests.
    for (args, stderr) in [
        (
            "--not-a-real-option",
            "locale: unrecognized option '--not-a-real-option'\n",
        ),
        (
            "--all-locales=yes",
            "locale: unrecognized option '--all-locales=yes'\n",
        ),
        ("-z", "locale: invalid option -- 'z'\n"),
        ("-ckz", "locale: invalid option -- 'z'\n"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C locale {args}")).unwrap();
        assert_eq!(result.stdout.as_bytes(), b"", "{args}");
        assert_eq!(result.stderr.as_bytes(), stderr.as_bytes(), "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 64, "{args}");
    }
}

#[test]
fn locale_usage_status_preserves_c_profile_and_keyword_failures() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Compact recorded C-profile output, independent of the host locale.
    let result = shell
        .exec("LC_ALL=C locale -ck charmap decimal_point")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout.as_bytes(),
        b"LC_CTYPE\ncharmap=\"ANSI_X3.4-1968\"\nLC_NUMERIC\ndecimal_point=\".\"\n"
    );
    assert!(!result.used_typescript_bridge);

    for keyword in ["unknown_keyword", "--not-an-option"] {
        let result = shell
            .exec(&format!("LC_ALL=C locale -- {keyword}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{keyword}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty(), "{keyword}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_unknown_name_stops_at_first_failure() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded glibc 2.39 C-profile bytes, with the executable prefix omitted.
    // Each case runs entirely in memory, without invoking a host locale command.
    for (args, stdout, stderr, exit_code) in [
        (
            "-k charmap unknown decimal_point",
            "charmap=\"ANSI_X3.4-1968\"\n",
            "locale: unknown name \"unknown\"\n",
            1,
        ),
        (
            "constructor charmap",
            "",
            "locale: unknown name \"constructor\"\n",
            1,
        ),
        (
            "charmap -- -a",
            "ANSI_X3.4-1968\n",
            "locale: unknown name \"-a\"\n",
            1,
        ),
        (
            "-k charmap decimal_point",
            "charmap=\"ANSI_X3.4-1968\"\ndecimal_point=\".\"\n",
            "",
            0,
        ),
    ] {
        let result = shell.exec(&format!("LC_ALL=C locale {args}")).unwrap();
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{args}");
        assert_eq!(result.stderr.as_bytes(), stderr.as_bytes(), "{args}");
        assert_eq!(result.exit_code, exit_code, "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_usage_errors_preserve_output_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale --not-an-option")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("LC_ALL=C locale --not-an-option", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}
