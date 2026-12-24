use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_toboolean_matches_recorded_jq_1_8_2() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, filter, status, stdout, error) in [
        (
            r#"["false","true",false,true]"#,
            "map(toboolean)",
            0,
            "[false,true,false,true]\n",
            "",
        ),
        (
            r#"["false",null,"true"]"#,
            "map(toboolean?)",
            0,
            "[false,true]\n",
            "",
        ),
        (
            r#"["false",null,"true"]"#,
            r#"map(try toboolean catch "invalid")"#,
            0,
            "[false,\"invalid\",true]\n",
            "",
        ),
        ("null", "toboolean", 5, "", "null (null)"),
        ("0", "toboolean", 5, "", "number (0)"),
        ("1", "toboolean", 5, "", "number (1)"),
        ("[]", "toboolean", 5, "", "array ([])"),
        ("{}", "toboolean", 5, "", "object ({})"),
        (r#""""#, "toboolean", 5, "", r#"string ("")"#),
        (r#""TRUE""#, "toboolean", 5, "", r#"string ("TRUE")"#),
        (r#""False""#, "toboolean", 5, "", r#"string ("False")"#),
        (r#"" true""#, "toboolean", 5, "", r#"string (" true")"#),
        (r#""false ""#, "toboolean", 5, "", r#"string ("false ")"#),
        (r#""tru""#, "toboolean", 5, "", r#"string ("tru")"#),
        (r#""falsex""#, "toboolean", 5, "", r#"string ("falsex")"#),
        (
            r#""true\u0000""#,
            "toboolean",
            5,
            "",
            r#"string ("true\u0000")"#,
        ),
        (
            r#""false\u0000x""#,
            "toboolean",
            5,
            "",
            r#"string ("false\u0000x")"#,
        ),
        (
            r#""\u0000true""#,
            "toboolean",
            5,
            "",
            r#"string ("\u0000true")"#,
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
        assert_eq!(result.exit_code, status, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{input} | {filter}");
        assert_eq!(
            result.stderr,
            if error.is_empty() {
                String::new()
            } else {
                format!("jq: error (at <stdin>:0): {error} cannot be parsed as a boolean\n")
            },
            "{input} | {filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
