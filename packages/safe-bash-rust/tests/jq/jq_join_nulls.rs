use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn join_preserves_null_field_positions() {
    for (input, expected) in [
        (r#"["A",null,"C"]"#, "\"A,,C\"\n"),
        (r#"[null,"B",null]"#, "\",B,\"\n"),
        ("[null,null,null]", "\",,\"\n"),
        ("[null]", "\"\"\n"),
        ("[]", "\"\"\n"),
        ("[1,null,true,false]", "\"1,,true,false\"\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | jq -c 'join(\",\")'"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
    }
}

#[test]
fn join_rejects_containers_and_preserves_separator_evaluation() {
    // jq 1.8.2's recorded jq.test:2034 error, with nearby compatibility controls.
    for (filter, expected) in [
        (
            r#"["1","2",{"a":{"b":{"c":33}}}] | try join(",") catch ."#,
            r#""string (\"1,2,\") and object ({\"a\":{\"b\":{\"c\":33}}}) cannot be added""#,
        ),
        (
            r#"["1",[2]] | try join(",") catch ."#,
            r#""string (\"1,\") and array ([2]) cannot be added""#,
        ),
        (
            r#"[{}] | try join(",") catch ."#,
            r#""string (\"\") and object ({}) cannot be added""#,
        ),
        (
            r#"[[]] | try join(",") catch ."#,
            r#""string (\"\") and array ([]) cannot be added""#,
        ),
        (
            r#"[1,null,true,false,"x"] | join(",",";")"#,
            "\"1,,true,false,x\"\n\"1;;true;false;x\"",
        ),
        (r#"["a","b"] | join(.[0])"#, r#""aab""#),
        (r#"[{}] | [join(empty)]"#, "[]"),
        (
            r#"[{}] | try join(error("separator")) catch ."#,
            r#""separator""#,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn join_bounds_accumulated_elements_and_separators_before_appending() {
    for filter in [
        r#"["x" * 512, "y" * 512, "z"] | try join("") catch "caught""#,
        r#"[null,null,null] | try join("x" * 513) catch "caught""#,
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_memory_bytes: 1024,
            ..ShellLimits::default()
        });
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 5, "{filter}: {result:?}");
        assert_eq!(result.stdout, "", "{filter}");
        assert_eq!(
            result.stderr, "jq: maxValueBytes limit exceeded\n",
            "{filter}"
        );
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
