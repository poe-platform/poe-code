use safe_bash_rust::Shell;

#[test]
fn sqlite_nullvalue_decodes_quoted_arguments() {
    for (argument, expected) in [
        (r#""a\tb""#, "a\tb\n"),
        (r#""a\"b""#, "a\"b\n"),
        (r#""a\"""#, "a\"\n"),
        (r"'a\tb'", "a\\tb\n"),
        (r#""""#, "\n"),
        (r#""\xC3\xA9""#, "é\n"),
        (r#""a\0tail""#, "a\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: <<'SQL'\n.nullvalue {argument}\nSELECT NULL;\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{argument}: {result:?}");
        assert_eq!(result.stdout, expected, "{argument}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_nullvalue_rejects_invalid_argument_counts_without_changing_its_setting() {
    for argument in ["", "one two"] {
        for bail in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let option = if bail { "-bail " } else { "" };
            let result = shell.exec(&format!("sqlite3 {option}:memory: <<'SQL'\n.nullvalue before\n.nullvalue {argument}\nSELECT NULL;\nSQL")).unwrap();
            assert_eq!(result.exit_code, 1, "{argument}, bail={bail}: {result:?}");
            assert_eq!(result.stdout, if bail { "" } else { "before\n" });
            assert_eq!(result.stderr, "Usage: .nullvalue STRING\n");
        }
    }
}
