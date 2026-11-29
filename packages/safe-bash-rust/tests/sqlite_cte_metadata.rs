use safe_bash_rust::Shell;

#[test]
fn cte_metadata_survives_views_and_binary_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(r#"
sqlite3 cte.db "CREATE TABLE source(n TEXT COLLATE NOCASE); INSERT INTO source VALUES('Ada'),('Bob'),('42'); CREATE VIEW v AS WITH c(x) AS (SELECT n FROM source), d AS (SELECT x AS n FROM c) SELECT n FROM d;"
sqlite3 cte.db "SELECT n IS NOT DISTINCT FROM 'ADA', n IS NOT DISTINCT FROM 42, +n IS NOT DISTINCT FROM 42 FROM v; SELECT n FROM v WHERE n = 'ADA'; SELECT n FROM v WHERE n = 42; WITH c AS (SELECT +n AS n FROM source) SELECT n IS NOT DISTINCT FROM 42, n IS NOT DISTINCT FROM 'ADA' FROM c;"
"#).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "1|0|0\n0|0|0\n0|1|0\nAda\n42\n0|1\n0|0\n0|0\n"
    );
}

#[test]
fn cte_metadata_preserves_declared_affinity_and_collation() {
    for (declaration, value, comparison) in [
        ("INTEGER", "1", "'01'"),
        ("TEXT", "'1'", "1"),
        ("TEXT COLLATE RTRIM", "'a '", "'a'"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(r#"sqlite3 :memory: "CREATE TABLE source(n {declaration}); INSERT INTO source VALUES({value}); WITH c(x) AS (SELECT n AS renamed FROM source) SELECT q.x IS NOT DISTINCT FROM {comparison} FROM c AS q WHERE q.x = {comparison};""#)).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "1\n", "{declaration}");
    }
}
