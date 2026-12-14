use safe_bash_rust::Shell;

#[test]
fn sqlite_decodes_quoted_result_aliases_without_parsing_their_contents() {
    for (alias, name) in [
        (r#""a""b""#, "a\"b"),
        (r#""a""""#, "a\""),
        ("'a''b'", "a'b"),
        ("`a``b`", "a`b"),
        ("[a b]", "a b"),
        (r#""a AS b""#, "a AS b"),
        (r#""a)b""#, "a)b"),
        (r#""a, b""#, "a, b"),
        (r#""""#, ""),
        (r#""λ""β""#, "λ\"β"),
        ("name", "name"),
    ] {
        for (expression, from) in [
            ("1", ""),
            ("x", " FROM t"),
            ("SUM(x)", " FROM t"),
            ("ROW_NUMBER() OVER ()", " FROM t"),
            ("CAST(1 AS TEXT)", ""),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE t(x); INSERT INTO t VALUES(1);\n.headers on\nSELECT {expression} AS {alias}{from};\nSQL")).unwrap();
            assert_eq!(result.exit_code, 0, "{expression} AS {alias}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                format!("{name}\n1\n"),
                "{expression} AS {alias}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
