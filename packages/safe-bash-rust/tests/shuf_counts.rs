use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn head_counts_reject_unicode_whitespace_with_c_locale_diagnostics() {
    // Recorded Debian GNU coreutils 9.7-3, LC_ALL=C (2026-12-25):
    // argv ["-n\u{a0}1", "-e", "single"] => exit 1, empty stdout,
    // stderr "shuf: invalid line count: '\\302\\2401'\n".
    // shuf SHA256: 52647111f4861c91afd020ca5672adab6b193776840259694750924427604cb8.
    for args in ["-n'\u{a0}1'", "-n '\u{a0}1'", "--head-count='\u{a0}1'"] {
        let result = shell().exec(&format!("shuf {args} -e single")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "shuf: invalid line count: '\\302\\2401'\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn head_counts_accept_ascii_whitespace_before_digits_and_plus() {
    for whitespace in [' ', '\t', '\n', '\r', '\u{b}', '\u{c}'] {
        for count in ["1", "+1", "+18446744073709551616"] {
            let result = shell()
                .exec(&format!("shuf -n '{whitespace}{count}' -e single"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{whitespace:?}{count}: {result:?}");
            assert_eq!(result.stdout, "single\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn head_counts_saturate_and_repeated_options_select_the_minimum() {
    for count in [
        "1",
        "18446744073709551615",
        "18446744073709551616",
        "340282366920938463463374607431768211455",
        "999999999999999999999999999999999999999999999999999999999999",
        "+18446744073709551616",
    ] {
        for args in [
            format!("-n {count}"),
            format!("-r -n {count} -n1"),
            format!("-r -n1 --head-count={count}"),
        ] {
            let result = shell().exec(&format!("shuf {args} -e one")).unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {result:?}");
            assert_eq!(result.stdout, "one\n", "{args}");
            assert_eq!(result.stderr, "", "{args}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn empty_repeat_input_reports_no_lines_for_saturated_counts() {
    for count in [
        "18446744073709551615",
        "18446744073709551616",
        "340282366920938463463374607431768211455",
    ] {
        let result = shell().exec(&format!("shuf -r -n {count} -e")).unwrap();
        assert_eq!(result.exit_code, 1, "{count}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "shuf: no lines to repeat\n");
    }
}

#[test]
fn head_counts_reject_invalid_syntax_even_after_overflow_or_zero() {
    for count in ["1abc", "18446744073709551616x", "-1", "", "+", "1 "] {
        let result = shell()
            .exec(&format!("shuf -n0 --head-count='{count}' -e one"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{count}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("shuf: invalid line count: '{count}'\n")
        );
    }
}

#[test]
fn range_endpoints_do_not_saturate() {
    for range in [
        "0-18446744073709551616",
        "18446744073709551616-18446744073709551616",
    ] {
        let result = shell().exec(&format!("shuf -n1 -i {range}")).unwrap();
        assert_eq!(result.exit_code, 1, "{range}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("shuf: invalid input range: '{range}'\n")
        );
    }
    let result = shell()
        .exec("shuf -n1 -i 18446744073709551615-18446744073709551615")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "18446744073709551615\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn zero_count_still_bounds_saturated_repeat_counts() {
    for args in ["-n0 -n18446744073709551616", "-n18446744073709551616 -n0"] {
        let result = shell().exec(&format!("shuf -r {args} -e")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn saturated_repeat_counts_remain_subject_to_output_limits() {
    for output in ["", "-o /result"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes: 128,
            ..Default::default()
        });
        let error = match shell.exec(&format!("shuf -r -n18446744073709551616 {output} -e one")) {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains("maxOutputBytes"), "{output}: {error}");
    }
}

#[test]
fn saturated_count_output_preserves_hardlinks_and_mode() {
    let mut shell = shell();
    let result = shell
        .exec(
            r#"
printf 'old\n' > /report
chmod 640 /report
ln /report /alias
exec 3< /report
shuf -n18446744073709551616 -o /report -e one
cat <&3
exec 3<&-
cat /alias
stat -c '%a %h' /report
rm /report
cat /alias
rm /alias
test ! -e /report && test ! -e /alias
"#,
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "one\none\n640 2\none\n");
    assert_eq!(result.stderr, "");
}
