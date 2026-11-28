use safe_bash_rust::Shell;

#[test]
fn sqlite_column_rename_updates_persisted_views() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (sql, expected) in [
        (
            "CREATE TABLE orders(id INTEGER PRIMARY KEY,amount INT); INSERT INTO orders VALUES(1,15); CREATE VIEW report AS SELECT amount FROM orders; CREATE TABLE other(amount INT); INSERT INTO other VALUES(99); CREATE VIEW unrelated AS SELECT amount FROM other; CREATE VIEW labeled(amount) AS SELECT o.amount FROM orders AS o WHERE o.amount=15; CREATE VIEW literals AS SELECT amount, 'amount' AS label FROM orders; CREATE VIEW joined AS SELECT o.amount, x.amount AS other_amount FROM orders o JOIN other x ON o.id=1;",
            "",
        ),
        ("ALTER TABLE orders RENAME COLUMN amount TO net;", ""),
        (
            "SELECT * FROM report; SELECT * FROM unrelated; SELECT * FROM labeled; SELECT * FROM literals; SELECT * FROM joined;",
            "15\n99\n15\n15|amount\n15|99\n",
        ),
        ("SELECT net FROM orders;", "15\n"),
    ] {
        let result = shell
            .exec(&format!("sqlite3 db <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{sql}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{sql}");
    }
}

#[test]
fn sqlite_column_rename_preserves_view_names_and_quoted_identifiers() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (sql, expected) in [
        (
            "CREATE TABLE orders(amount INT); INSERT INTO orders VALUES(15); CREATE VIEW amount AS SELECT \"AMOUNT\" AS amount FROM orders; CREATE VIEW quoted AS SELECT \"amount\" FROM orders;",
            "",
        ),
        ("ALTER TABLE orders RENAME COLUMN amount TO \"net\";", ""),
        (
            "SELECT amount FROM amount; SELECT * FROM quoted;",
            "15\n15\n",
        ),
    ] {
        let result = shell
            .exec(&format!("sqlite3 db <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{sql}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{sql}");
    }
}
