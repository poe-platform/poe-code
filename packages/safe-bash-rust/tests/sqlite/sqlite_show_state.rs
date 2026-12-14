use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_show_reports_widths_and_database_filename() {
    for (input, widths) in [
        (".show\n", ""),
        (".width 4 -5 0\n.show\n", "4 -5 0 "),
        (".width 4 -5\n.width\n.show\n", ""),
        (".width 4 -5\n.width 2\n.show\n", "2 "),
    ] {
        for (args, filename) in [
            ("", ":memory:"),
            (":memory:", ":memory:"),
            ("relative.db", "relative.db"),
            ("/absolute.db", "/absolute.db"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("sqlite3 {args}"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert!(
                result
                    .stdout
                    .lines()
                    .any(|line| line == format!("       width: {widths}")),
                "{result:?}"
            );
            assert!(
                result
                    .stdout
                    .lines()
                    .any(|line| line == format!("    filename: {filename}")),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
