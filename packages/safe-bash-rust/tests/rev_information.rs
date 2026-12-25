use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn information_options_exit_in_order_without_reading_input() {
    // Recorded util-linux 2.41.5 behavior; implementation branding may differ.
    for (options, help) in [
        ("-h", true),
        ("--help", true),
        ("--h", true),
        ("--he", true),
        ("--hel", true),
        ("-V", false),
        ("--version", false),
        ("--v", false),
        ("--ve", false),
        ("--ver", false),
        ("--vers", false),
        ("--versi", false),
        ("--versio", false),
        ("--help --bad", true),
        ("--version --bad", false),
        ("-hVx", true),
        ("-Vhx", false),
        ("--help --version", true),
        ("--version --help", false),
        ("-h missing", true),
        ("-V missing", false),
        ("missing --help", true),
        ("missing --version", false),
        ("-0h", true),
        ("-0V", false),
        ("--zero --help", true),
        ("--zero --version", false),
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("rev {options}"),
                std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                    panic!("rev information must not read stdin")
                }),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
        if help {
            assert!(result.stdout.contains("Usage:"), "{options}: {result:?}");
            assert!(result.stdout.contains("rev"));
            assert!(result.stdout.contains("--help"));
            assert!(result.stdout.contains("--version"));
        } else {
            assert!(result.stdout.starts_with("rev "), "{options}: {result:?}");
            assert!(!result.stdout.contains("Usage:"));
            assert!(result.stdout.ends_with('\n'));
        }
    }
}

#[test]
fn invalid_options_before_information_still_fail() {
    for options in [
        "--bad --help",
        "--bad --version",
        "-xh",
        "-xV",
        "-0xh",
        "-0xV",
        "--help=yes",
        "--h=",
        "--version=yes",
        "--v=",
        "--helper",
        "--versions",
        "-v",
    ] {
        let result = shell().exec(&format!("rev {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(result.stderr.contains("option"), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn information_flags_after_double_dash_are_files() {
    let mut shell = shell();
    let setup = shell
        .exec("printf 'ab\\n' > ./-h; printf 'cd\\n' > ./--help; printf 'ef\\n' > ./-V; printf 'gh\\n' > ./--version")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell.exec("rev -- -h --help -V --version").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "ba\ndc\nfe\nhg\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let result = shell
        .exec("POSIXLY_CORRECT= rev ./-h --help -V --version")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "ba\ndc\nfe\nhg\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn information_output_obeys_output_budget() {
    for option in ["-h", "-V"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        });
        let error = shell.exec(&format!("rev {option}")).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{option}: {error}");
    }
}
