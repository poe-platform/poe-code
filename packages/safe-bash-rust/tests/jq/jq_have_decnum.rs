use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_have_decnum_matches_recorded_jq_1_8_2() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Decimal literals survive serialization; arithmetic converts to doubles.
    for (input, filter, expected) in [
        ("null", "have_decnum", "true\n"),
        (
            r#"[null,false,1,"x",[],{}]"#,
            "map(have_decnum)",
            "[true,true,true,true,true,true]\n",
        ),
        (
            "[13911860366432393]",
            r#".[0] | tostring | . == if have_decnum then "13911860366432393" else "13911860366432392" end"#,
            "true\n",
        ),
        (
            "null",
            "13911860366432393 | tojson",
            "\"13911860366432393\"\n",
        ),
        (
            "[9007199254740993,18446744073709551617,1.2300,1e-999,1e999]",
            "map(tojson)",
            "[\"9007199254740993\",\"18446744073709551617\",\"1.2300\",\"1E-999\",\"1E+999\"]\n",
        ),
        (
            "null",
            "[13911860366432393,13911860366432393 + 0] | map(tojson)",
            "[\"13911860366432393\",\"13911860366432392\"]\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("jq -n 'have_decnum(1)'").unwrap();
    assert_eq!(result.exit_code, 3);
    assert!(result.stderr.contains("have_decnum/1 is not defined"));
    assert!(!result.used_typescript_bridge);
}
