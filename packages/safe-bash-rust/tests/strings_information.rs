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
fn information_aliases_succeed_with_informative_stdout() {
    // Recorded GNU strings 2.44 behavior; implementation branding may differ.
    // No host strings executable is used.
    for (options, prefix) in [
        ("--help", "Usage: strings "),
        ("-h", "Usage: strings "),
        ("-H", "Usage: strings "),
        ("--he", "Usage: strings "),
        ("-ah", "Usage: strings "),
        ("-hz", "Usage: strings "),
        ("-ez --help", "Usage: strings "),
        ("-T unknown --help", "Usage: strings "),
        ("-v", "strings (safe-bash-rust) "),
        ("-V", "strings (safe-bash-rust) "),
        ("--version", "strings (safe-bash-rust) "),
        ("--ver", "strings (safe-bash-rust) "),
        ("-avH", "strings (safe-bash-rust) "),
        ("--version --help", "strings (safe-bash-rust) "),
        ("--help --version", "Usage: strings "),
        ("/missing --help --invalid", "Usage: strings "),
        ("/missing -v --invalid", "strings (safe-bash-rust) "),
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("LC_ALL=C TZ=UTC strings {options}"),
                b"AB\0ABC\0ABCDE\0"
                    .chunks(1)
                    .map(|chunk| Ok(chunk.to_vec())),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert!(result.stdout.starts_with(prefix), "{options}: {result:?}");
        assert!(result.stdout.ends_with('\n'));
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn information_flags_preserve_order_values_and_literal_operands() {
    // GNU validates radix, Unicode and encoding width as options are encountered.
    for options in [
        "--invalid --help",
        "-zh",
        "-n0 --help",
        "--bytes=bad --version",
        "-tz --help",
        "--radix=z --version",
        "-Ubad -h",
        "--unicode=bad -V",
        "-ebad --help",
        "--encoding=bad --version",
        "--help=yes",
        "--version=yes",
    ] {
        let result = shell().exec(&format!("strings {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(!result.stderr.is_empty(), "{options}");
        assert!(!result.used_typescript_bridge);
    }
    for option in ["--help", "--version", "-h", "-H", "-v", "-V"] {
        let result = shell()
            .exec_with_stream(
                &format!("strings -s {option}"),
                [Ok(b"ABCDE\0".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stdout, format!("ABCDE{option}"));
        assert_eq!(result.stderr, "");

        let result = shell()
            .exec(&format!("printf literal > ./{option}; strings -- {option}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stdout, "literal\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn information_output_obeys_exact_output_budget() {
    for option in ["--help", "--version"] {
        let command = format!("strings {option}");
        let expected = shell().exec(&command).unwrap().stdout;
        assert!(!expected.is_empty());
        for max_output_bytes in [expected.len(), expected.len() - 1] {
            let mut shell = shell();
            shell.set_limits(ShellLimits {
                max_output_bytes,
                ..Default::default()
            });
            let result = shell.exec(&command);
            if max_output_bytes == expected.len() {
                let result = result.unwrap();
                assert_eq!(result.exit_code, 0, "{option}: {result:?}");
                assert_eq!(result.stdout, expected);
                assert_eq!(result.stderr, "");
            } else {
                let error = result.unwrap_err();
                assert!(error.contains("maxOutputBytes"), "{option}: {error}");
            }
        }
    }
}
