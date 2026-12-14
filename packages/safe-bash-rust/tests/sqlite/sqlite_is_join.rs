use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_is_join_persists_only_matching_payments() {
    for (operator, payments, expected) in [
        ("IS", "(9,'B'),(10,NULL)", "2|10\n"),
        ("is", "(9,'A'),(10,NULL)", "1|9\n2|10\n"),
        ("IS NOT", "(9,'A'),(10,NULL)", "1|10\n2|9\n"),
        ("=", "(9,'A'),(10,NULL)", "1|9\n"),
    ] {
        let sql = format!(
            "CREATE TABLE invoices(id INTEGER,acct TEXT); \
             INSERT INTO invoices VALUES(1,'A'),(2,NULL); \
             CREATE TABLE payments(id INTEGER,acct TEXT); \
             INSERT INTO payments VALUES{payments}; \
             CREATE TABLE applied(invoice INTEGER,payment INTEGER); \
             INSERT INTO applied SELECT a.id,b.id FROM invoices a \
             JOIN payments b ON a.acct {operator} b.acct;"
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(sql),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{operator}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);

        let reopened = shell
            .exec("sqlite3 /db 'SELECT invoice,payment FROM applied ORDER BY invoice,payment;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{operator}: {reopened:?}");
        assert_eq!(reopened.stdout, expected);
    }
}
