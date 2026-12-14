use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn cte_delete_uses_selected_rows_and_formats_returning() {
    for (options, cte, returning, expected) in [
        (
            "",
            "WITH doomed AS (SELECT k FROM q WHERE v='old')",
            "",
            "1|keep\n",
        ),
        (
            "",
            "WITH doomed AS (SELECT k FROM q WHERE v='missing')",
            "",
            "1|keep\n2|old\n",
        ),
        (
            "",
            "WITH RECURSIVE doomed(k) AS (SELECT 2 UNION ALL SELECT k+1 FROM doomed WHERE k<3)",
            "RETURNING k,v",
            "2|old\n1|keep\n",
        ),
        (
            "-json",
            "WITH doomed AS (SELECT k FROM q WHERE v='old')",
            "RETURNING k,v",
            "[{\"k\":2,\"v\":\"old\"}]\n[{\"k\":1,\"v\":\"keep\"}]\n",
        ),
        (
            "-csv",
            "WITH doomed AS (SELECT k FROM q WHERE v='old')",
            "RETURNING k,v",
            "2,old\n1,keep\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options(
            &format!("sqlite3 {options} :memory: <<'SQL'\nCREATE TABLE q(k,v); INSERT INTO q VALUES(1,'keep'),(2,'old'); {cte} DELETE FROM q WHERE k IN (SELECT k FROM doomed) {returning}; SELECT k,v FROM q ORDER BY k;\nSQL"),
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        ).unwrap();
        assert_eq!(result.exit_code, 0, "{cte}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{options} {cte} {returning}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn cte_delete_persists_changes_fires_triggers_and_restores_shadowed_table() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE q(k); INSERT INTO q VALUES(1),(2); CREATE TABLE doomed(k); INSERT INTO doomed VALUES(900); CREATE TABLE log(k); CREATE TRIGGER removed AFTER DELETE ON q BEGIN INSERT INTO log VALUES(OLD.k); END; WITH doomed AS (SELECT k FROM q WHERE k=2) DELETE FROM q WHERE k IN (SELECT k FROM doomed); SELECT k FROM doomed;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "900\n");
    assert_eq!(result.stderr, "");
    let reopened = shell
        .exec("sqlite3 /db 'SELECT k FROM q; SELECT k FROM doomed; SELECT k FROM log;'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{}", reopened.stderr);
    assert_eq!(reopened.stdout, "1\n900\n2\n");
}

#[test]
fn cte_delete_constraint_error_restores_rows_and_cte_bindings() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'PRAGMA foreign_keys=ON; CREATE TABLE q(k PRIMARY KEY); INSERT INTO q VALUES(1),(2); CREATE TABLE child(k REFERENCES q(k)); INSERT INTO child VALUES(2); CREATE TABLE doomed(k); INSERT INTO doomed VALUES(900); WITH doomed AS (SELECT k FROM q), transient AS (SELECT k FROM doomed) DELETE FROM q WHERE k IN (SELECT k FROM transient) RETURNING k; SELECT 42;'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert!(
        result.stderr.contains("FOREIGN KEY constraint failed"),
        "{}",
        result.stderr
    );
    let reopened = shell.exec("sqlite3 /db 'SELECT k FROM q ORDER BY k; SELECT k FROM doomed; SELECT k FROM child; SELECT count(*) FROM sqlite_master WHERE name=\"transient\";'").unwrap();
    assert_eq!(reopened.exit_code, 0, "{}", reopened.stderr);
    assert_eq!(reopened.stdout, "1\n2\n900\n2\n0\n");
}
