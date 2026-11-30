use safe_bash_rust::Shell;

#[test]
fn sqlite_text_nul_display_preserves_other_storage_classes() {
    // SQLite 3.53.4 truncates displayed TEXT but retains BLOB bytes in JSON and SQL.
    for (mode, expected) in [
        ("list", "A|A\n"),
        ("csv", "A,A\r\n"),
        ("json", "[{\"t\":\"A\",\"b\":\"\\u0041\\u0000\\u0042\"}]\n"),
        ("quote", "'A',X'410042'\n"),
        ("insert t", "INSERT INTO t VALUES('A',X'410042');\n"),
        ("line", "    t = A\n    b = A\n"),
        ("html", "<TR><TD>A</TD>\n<TD>A</TD>\n</TR>\n"),
        ("markdown", "| t | b |\n|---|---|\n| A | A |\n"),
        (
            "table",
            "+---+---+\n| t | b |\n+---+---+\n| A | A |\n+---+---+\n",
        ),
        ("column", "t  b\n-  -\nA  A\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let headers = if mode == "column" {
            ".headers on\n"
        } else {
            ""
        };
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\n.mode {mode}\n{headers}SELECT char(65,0,66) AS t,x'410042' AS b;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
        assert_eq!(result.stdout, expected, "{mode}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_quote_text_ends_at_nul_before_adding_sql_delimiters() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: \"SELECT hex(quote(char(65,0,66))),hex(quote(char(0))),quote(NULL),hex(quote('a''z'||char(0)||'b'));\"").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "274127|2727|NULL|276127277A27\n");
}

#[test]
fn sqlite_nul_display_does_not_truncate_stored_text_or_returning_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /test.db <<'SQL'\nCREATE TABLE t(n);\nINSERT INTO t VALUES('a''z'||char(0)||'b'),(char(0)),('') RETURNING n;\nSELECT hex(n) FROM t;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a'z\n\n\n61277A0062\n00\n\n");
    let reopened = shell
        .exec("sqlite3 /test.db 'SELECT hex(n) FROM t;'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "61277A0062\n00\n\n");
    let dump = shell.exec("sqlite3 /test.db .dump > /dump.sql; sqlite3 /restored.db < /dump.sql; sqlite3 /restored.db 'SELECT hex(n) FROM t;'").unwrap();
    assert_eq!(dump.exit_code, 0, "{dump:?}");
    assert_eq!(dump.stderr, "");
    assert_eq!(dump.stdout, "61277A\n\n\n");
    assert_eq!(
        shell
            .exec("sqlite3 /test.db 'SELECT hex(n) FROM t;'")
            .unwrap()
            .stdout,
        reopened.stdout
    );
}
