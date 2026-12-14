use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn framed_sqlite_modes_preserve_session_header_choices() {
    for (mode, frame) in [
        ("table", "+---+\n| n |\n+---+\n| 1 |\n+---+\n"),
        ("box", "┌───┐\n│ n │\n├───┤\n│ 1 │\n└───┘\n"),
        ("markdown", "| n |\n|---|\n| 1 |\n"),
    ] {
        for (prefix, tail) in [
            ("", "2\n"),
            (".headers off\n", "2\n"),
            (".headers on\n", "n\n2\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    "sqlite3 :memory:",
                    ExecOptions {
                        stdin: Some(format!(
                            "{prefix}.mode {mode}\nSELECT 1 AS n;\n.mode list\nSELECT 2 AS n;\n"
                        )),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, format!("{frame}{tail}"), "{prefix}: {mode}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        for (flags, tail) in [
            (format!("-{mode}"), "2\n"),
            (format!("-noheader -{mode}"), "2\n"),
            (format!("-{mode} -noheader"), "2\n"),
            (format!("-header -{mode}"), "n\n2\n"),
            (format!("-{mode} -header"), "n\n2\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("sqlite3 {flags} :memory:"),
                    ExecOptions {
                        stdin: Some("SELECT 1 AS n;\n.mode list\nSELECT 2 AS n;\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, format!("{frame}{tail}"), "{flags}");
            assert_eq!(result.stderr, "");
        }
    }
}

#[test]
fn framed_sqlite_modes_keep_header_display_and_column_choices() {
    for mode in ["table", "box", "markdown"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        ".headers off\n.mode {mode}\n.mode column\nSELECT 1 AS n;\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.stdout, "1\n", "{mode}: {result:?}");
        let show = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(".mode {mode}\n.show\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(
            show.stdout.lines().any(|line| line == "     headers: off"),
            "{show:?}"
        );
        let empty = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        ".mode {mode}\nCREATE TABLE t(n); SELECT n FROM t;\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(empty.stdout, "", "{empty:?}");
    }
}
