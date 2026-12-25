use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn strindices_matches_jq_1_8_2_without_fallback() {
    // Recorded jq 1.8.2 output; no reference process runs in tests.
    for (filter, expected) in [
        (r#""ababa" | _strindices("ba")"#, r#"[1,3]"#),
        (r#""ééa" | _strindices("é")"#, r#"[0,1]"#),
        (r#""😀😀😀" | _strindices("😀😀")"#, r#"[0,1]"#),
        (r#""éééé" | _strindices("é")"#, r#"[0,3]"#),
        (r#""a\u0000a" | _strindices("\u0000")"#, r#"[1]"#),
        (
            r#""abc" | [_strindices(""), _strindices("x"), _strindices("abcd")]"#,
            r#"[[],[],[]]"#,
        ),
        (r#""" | _strindices("")"#, r#"[]"#),
        (
            r#"123 | try _strindices("a") catch ."#,
            r#""number (123) cannot be searched, as it is not a string""#,
        ),
        (
            r#""abc" | try _strindices(123) catch ."#,
            r#""number (123) is not a string""#,
        ),
        (
            r#"[null, true, [], {}] | map(try _strindices("a") catch .)"#,
            r#"["null (null) cannot be searched, as it is not a string","boolean (true) cannot be searched, as it is not a string","array ([]) cannot be searched, as it is not a string","object ({}) cannot be searched, as it is not a string"]"#,
        ),
        (r#""abc" | [_strindices(("a", "bc"))]"#, r#"[[0],[1]]"#),
        (
            r#""abc" | [null,true,[],{}][] as $needle | try _strindices($needle) catch ."#,
            r#""null (null) is not a string"
"boolean (true) is not a string"
"array ([]) is not a string"
"object ({}) is not a string""#,
        ),
        (r#""ababa" | _strindices(.[1:3])"#, r#"[1,3]"#),
        (r#"123 | [_strindices(empty)]"#, r#"[]"#),
        (
            r#"123 | try _strindices(error("argument error")) catch ."#,
            r#""argument error""#,
        ),
        (
            r#""abc" | [indices("b"), _strindices("b")]"#,
            r#"[[1],[1]]"#,
        ),
        (
            r#"builtins | map(select(startswith("_strindices")))"#,
            r#"[]"#,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn strindices_rejects_wrong_arity() {
    for (filter, arity) in [("_strindices", 0), (r#"_strindices("a"; "b")"#, 2)] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, 3, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, "", "{filter}");
        assert!(
            result
                .stderr
                .contains(&format!("_strindices/{arity} is not defined")),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
