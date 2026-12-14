use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_line_mode_measures_label_bytes() {
    for (query, expected) in [
        ("SELECT 1 AS 'é';", "   é = 1\n"),
        ("SELECT 1 AS 'é';", "  é = 1\n"),
        ("SELECT 1 AS '😀';", " 😀 = 1\n"),
        (
            "SELECT 1 AS '😀😀😀', 2 AS n;",
            "😀😀😀 = 1\n           n = 2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(".mode line\n{query}\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{query}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_aligned_modes_use_shell_display_widths() {
    for (value, expected) in [
        ("é", "n\n-\né\n"),
        ("界", "n \n--\n界\n"),
        ("\u{0300}", "n\n-\n\u{0300}\n"),
        ("\u{0301}", "n\n-\n\u{0301} \n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        ".mode column\n.headers on\nSELECT '{value}' AS n;\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{value:?}");
        assert_eq!(result.stderr, "");
    }
}
