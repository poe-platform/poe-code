use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_long_option_prefixes_match_recorded_c_profile() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded glibc 2.39 C-profile output, using the runtime's executable
    // prefix. Tests use only the virtual filesystem, never the host locale.
    for (args, stdout, stderr, status) in [
        (
            "--cat --k charmap",
            "LC_CTYPE\ncharmap=\"ANSI_X3.4-1968\"\n",
            "",
            0,
        ),
        (
            "--c",
            "",
            "locale: option '--c' is ambiguous; possibilities: '--charmaps' '--category-name'\nTry `locale --help' or `locale --usage' for more information.\n",
            64,
        ),
        (
            "--ver",
            "",
            "locale: option '--ver' is ambiguous; possibilities: '--verbose' '--version'\nTry `locale --help' or `locale --usage' for more information.\n",
            64,
        ),
        (
            "--category-name --keyword-name charmap",
            "LC_CTYPE\ncharmap=\"ANSI_X3.4-1968\"\n",
            "",
            0,
        ),
        ("--k decimal_point", "decimal_point=\".\"\n", "", 0),
        ("-- --cat", "", "locale: unknown name \"--cat\"\n", 1),
    ] {
        let result = shell.exec(&format!("LC_ALL=C locale {args}")).unwrap();
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{args}");
        assert_eq!(result.stderr.as_bytes(), stderr.as_bytes(), "{args}");
        assert_eq!(result.exit_code, status, "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_long_option_prefixes_preserve_output_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in ["--cat --k charmap", "--c", "--ver"] {
        let script = format!("LC_ALL=C locale {args}");
        shell.set_limits(ShellLimits {
            max_output_bytes: 8,
            ..Default::default()
        });
        assert!(shell.exec(&script).unwrap_err().contains("maxOutputBytes"));
        shell.set_limits(ShellLimits::default());
        let token = CancellationToken::default();
        token.cancel();
        assert!(
            shell
                .exec_cancellable(&script, Default::default(), token)
                .unwrap_err()
                .contains("cancelled")
        );
    }
}
