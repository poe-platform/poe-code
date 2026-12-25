use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_negation_retains_decimal_literals_through_shell() {
    // Recorded jq 1.8.2 decimal-enabled expectations; no reference process runs here.
    for (input, filter, expected) in [
        (
            "13911860366432393",
            "-. | tojson",
            r#""-13911860366432393""#,
        ),
        (
            "-0.12345678901234567890123456789",
            "-. | tojson",
            r#""0.12345678901234567890123456789""#,
        ),
        ("null", "-1E+1000 | tojson", r#""-1E+1000""#),
        ("null", "1E+1000 | tojson", r#""1E+1000""#),
        ("13911860366432393", "tojson", r#""13911860366432393""#),
        ("-13911860366432393", "tojson", r#""-13911860366432393""#),
        (
            "0.12345678901234567890123456789",
            "tojson",
            r#""0.12345678901234567890123456789""#,
        ),
        (
            "-0.12345678901234567890123456789",
            "tojson",
            r#""-0.12345678901234567890123456789""#,
        ),
        ("-1E+1000", "tojson", r#""-1E+1000""#),
        (
            "[1.2300,-1.2300,0,-0,0.000,-0.000,1e-999,-1e-999]",
            "map(-.)",
            "[-1.2300,1.2300,-0,0,-0.000,0.000,-1E-999,1E-999]",
        ),
        (
            "13911860366432393",
            ". as $n | [-$n, $n, -(-$n)]",
            "[-13911860366432393,13911860366432393,13911860366432393]",
        ),
        (
            "13911860366432393",
            "-(. + 0) | tojson",
            r#""-13911860366432392""#,
        ),
        ("null", "-nan | tojson", r#""null""#),
        (r#""text""#, "(-.)?", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | jq -c -- '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {}", result.stderr);
        let expected = if expected.is_empty() {
            String::new()
        } else {
            format!("{expected}\n")
        };
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
}
