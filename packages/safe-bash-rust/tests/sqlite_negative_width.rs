use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_negative_widths_align_data_and_keep_framed_headings_centered() {
    for (mode, expected) in [
        ("column", "    n\n-----\n    1\n"),
        (
            "table",
            "+-------+\n|   n   |\n+-------+\n|     1 |\n+-------+\n",
        ),
        (
            "box",
            "┌───────┐\n│   n   │\n├───────┤\n│     1 │\n└───────┘\n",
        ),
        ("markdown", "|   n   |\n|-------|\n|     1 |\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        ".headers on\n.mode {mode}\n.width -5\nSELECT 1 AS n;\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{mode}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_mixed_width_signs_align_text_and_null_independently() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some(".headers on\n.mode column\n.width -5 4\n.nullvalue NULL\nSELECT 'é' AS a, 'ok' AS b UNION ALL SELECT NULL, 'z';\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "    a  b   \n-----  ----\n    é  ok  \n NULL  z   \n"
    );
    assert_eq!(result.stderr, "");
}
