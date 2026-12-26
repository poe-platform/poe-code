use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let entropy: String = (0..64).map(|byte| format!("\\{byte:03o}")).collect();
    let result = shell
        .exec(&format!("printf '{entropy}' > entropy"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    shell
}

// Recorded Debian GNU coreutils 9.7-3 (2026-12-25), entropy bytes 0..63:
// argv ["-i+1-+3", "--random-source=entropy"] and
// argv ["-i 1- 3", "--random-source=entropy"] both return exit 0,
// stdout "1\n2\n3\n", empty stderr, and unchanged entropy.
// shuf SHA256: 52647111f4861c91afd020ca5672adab6b193776840259694750924427604cb8.
#[test]
fn recorded_range_plus_sign() {
    assert_recorded_range("-i+1-+3");
}

#[test]
fn recorded_range_ascii_whitespace() {
    assert_recorded_range("'-i 1- 3'");
}

fn assert_recorded_range(args: &str) {
    let mut shell = shell();
    let result = shell
        .exec(&format!("shuf {args} --random-source=entropy"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{args}: {result:?}");
    assert_eq!(result.stdout, "1\n2\n3\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let entropy = shell.exec("cat entropy").unwrap();
    assert_eq!(entropy.exit_code, 0);
    assert_eq!(entropy.stdout.as_bytes(), (0..64).collect::<Vec<u8>>());
}

#[test]
fn range_bounds_accept_all_ascii_whitespace_before_digits_and_plus() {
    for whitespace in [' ', '\t', '\n', '\r', '\u{b}', '\u{c}'] {
        for plus in ["", "+"] {
            let range = format!("{whitespace}{plus}1-{whitespace}{plus}3");
            for args in [format!("-i '{range}'"), format!("--input-range='{range}'")] {
                assert_recorded_range(&args);
            }
        }
    }
}

#[test]
fn range_prefixes_preserve_full_token_unsigned_and_overflow_checks() {
    for range in [
        "+1x-+3",
        "+1-+3x",
        "+1 -+3",
        "+1-+3 ",
        "+ 1-3",
        "1-+ 3",
        "++1-3",
        "1-++3",
        "+-3",
        "1-+",
        " -3",
        "1- ",
        "-1-3",
        "1--3",
        "\u{a0}1-3",
        "1-\u{a0}3",
        "+18446744073709551616-+18446744073709551616",
        "+1-+18446744073709551616",
        "+0-+18446744073709551615",
    ] {
        let result = shell().exec(&format!("shuf -n0 -i '{range}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{range:?}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("shuf: invalid input range: '{range}'\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn prefixed_range_bounds_preserve_unsigned_top_range() {
    let result = shell()
        .exec("shuf -i ' +18446744073709551615- +18446744073709551615'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "18446744073709551615\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn prefixed_ranges_remain_subject_to_output_limits() {
    for output in ["", "-o /result"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes: 128,
            ..Default::default()
        });
        let error = match shell.exec(&format!("shuf -r -n1000 -i ' +1- +1' {output}")) {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains("maxOutputBytes"), "{output}: {error}");
    }
}
