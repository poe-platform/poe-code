use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_column_headers_follow_automatic_and_explicit_choices() {
    // SQLite 3.43/3.51 behavior: -column preserves the header setting;
    // .mode column enables it automatically only before an explicit choice.
    for (flags, input, expected) in [
        ("", ".mode column\nSELECT 1 AS n;", "n\n-\n1\n"),
        ("-column", "SELECT 1 AS n;", "1\n"),
        ("-noheader", ".mode column\nSELECT 1 AS n;", "1\n"),
        ("-header -noheader", ".mode column\nSELECT 1 AS n;", "1\n"),
        (
            "-noheader -header",
            ".mode column\nSELECT 1 AS n;",
            "n\n-\n1\n",
        ),
        ("", ".headers off\n.mode column\nSELECT 1 AS n;", "1\n"),
        (
            "",
            ".mode column\n.headers off\n.mode list\n.mode column\nSELECT 1 AS n;",
            "1\n",
        ),
        ("", ".mode column\n.mode list\nSELECT 1 AS n;", "n\n1\n"),
        (
            "",
            ".mode column\nSELECT 1 AS a,2 AS b;",
            "a  b\n-  -\n1  2\n",
        ),
        ("", ".mode column\nCREATE TABLE t(n); SELECT n FROM t;", ""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("sqlite3 {flags} :memory:"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{flags}: {input}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_show_reports_automatic_column_headers() {
    for (prefix, expected) in [
        ("", "     headers: on"),
        (".headers off\n", "     headers: off"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!("{prefix}.mode column\n.show\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(
            result.stdout.lines().any(|line| line == expected),
            "{result:?}"
        );
    }
}
