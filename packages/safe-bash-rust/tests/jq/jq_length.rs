use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_length_preserves_decimal_precision_through_shell() {
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (input, filter, expected) in [
        ("-1E+1000", "length | tojson", "\"1E+1000\"\n"),
        ("1E+1000", "length | tojson", "\"1E+1000\"\n"),
        (
            "-0.12345678901234567890123456789",
            "length | tojson",
            "\"0.12345678901234567890123456789\"\n",
        ),
        (
            "0.12345678901234567890123456789",
            "length | tojson",
            "\"0.12345678901234567890123456789\"\n",
        ),
        ("1E+1000", "tojson", "\"1E+1000\"\n"),
        ("-1E+1000", "tojson", "\"-1E+1000\"\n"),
        (
            "0.12345678901234567890123456789",
            "tojson",
            "\"0.12345678901234567890123456789\"\n",
        ),
        (
            "-0.12345678901234567890123456789",
            "tojson",
            "\"-0.12345678901234567890123456789\"\n",
        ),
        (
            "[-9007199254740993,1.2300,-1.2300,-1e-999,-0,-0.000]",
            "map(length)",
            "[9007199254740993,1.2300,1.2300,1E-999,0,0.000]\n",
        ),
        (
            "-0.12345678901234567890123456789",
            ". as $n | [(length | length), $n]",
            "[0.12345678901234567890123456789,-0.12345678901234567890123456789]\n",
        ),
        (
            "-0.12345678901234567890123456789",
            ". + 0 | length | tojson",
            "\"0.12345678901234568\"\n",
        ),
        (
            r#"[null,"a😀",[],[1,2],{}, {"a":1,"b":2}]"#,
            "map(length)",
            "[0,2,0,2,0,2]\n",
        ),
        ("true", "length?", ""),
        ("null", "-nan | length | tojson", "\"null\"\n"),
        (r#""NaN""#, "tonumber | -. | length | tojson", "\"null\"\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | jq -c -- '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
}
