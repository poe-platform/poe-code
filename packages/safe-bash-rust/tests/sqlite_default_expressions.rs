use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_calculated_default_is_persisted_as_an_integer() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "sqlite3 db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT DEFAULT (3*10));' || exit $?\nsqlite3 db 'INSERT INTO t(id) VALUES(1);'\nprintf 'operation=%s\\n' \"$?\"\nsqlite3 db 'SELECT typeof(qty),qty FROM t;'",
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "operation=0\ninteger|30\n");
}

#[test]
fn sqlite_default_expressions_preserve_literals_and_apply_column_affinity() {
    for (declaration, expected) in [
        ("INT DEFAULT (3 * (2 + 8)) NOT NULL", "integer|30"),
        ("TEXT DEFAULT (3 * 10)", "text|30"),
        ("DEFAULT ('00' || '12')", "text|0012"),
        ("DEFAULT (length('a) b'))", "integer|4"),
        ("DEFAULT 'it''s (3*10)'", "text|it's (3*10)"),
        ("DEFAULT '(3*10)'", "text|(3*10)"),
        ("DEFAULT NULL", "null|"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 /defaults.db <<'SQL'\nCREATE TABLE t(id INTEGER PRIMARY KEY, qty {declaration});\nSQL\nsqlite3 /defaults.db 'INSERT INTO t(id) VALUES(1),(2); INSERT INTO t DEFAULT VALUES;'\nsqlite3 /defaults.db 'SELECT typeof(qty),qty FROM t;'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{declaration}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{declaration}");
        assert_eq!(
            result.stdout,
            format!("{expected}\n{expected}\n{expected}\n"),
            "{declaration}"
        );
    }
}

#[test]
fn sqlite_explicit_values_override_calculated_defaults() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /defaults.db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT DEFAULT (3*10)); INSERT INTO t VALUES(1,7),(2,NULL);'\nsqlite3 /defaults.db 'SELECT typeof(qty),qty FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "integer|7\nnull|\n");
}

#[test]
fn sqlite_calculated_defaults_survive_schema_reconstruction() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /defaults.db 'CREATE TABLE t(qty INT DEFAULT (3 * 10)); ALTER TABLE t ADD COLUMN note TEXT DEFAULT (4 + 1);'\nsqlite3 /defaults.db 'INSERT INTO t DEFAULT VALUES;'\nsqlite3 /defaults.db 'SELECT typeof(qty),qty,typeof(note),note FROM t; PRAGMA table_info(t);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "integer|30|text|5\n0|qty|NUMERIC|0|3 * 10|0\n1|note|TEXT|0|4 + 1|0\n"
    );
}

#[test]
fn sqlite_not_null_replacement_evaluates_default_expressions() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /defaults.db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT NOT NULL ON CONFLICT REPLACE DEFAULT (3*10)); INSERT INTO t VALUES(1,NULL); INSERT INTO t VALUES(2,7); UPDATE t SET qty=NULL WHERE id=2;'\nsqlite3 /defaults.db 'SELECT typeof(qty),qty FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "integer|30\ninteger|30\n");

    let result = shell.exec("sqlite3 /null.db 'CREATE TABLE t(qty INT NOT NULL ON CONFLICT REPLACE DEFAULT (NULL)); INSERT INTO t VALUES(NULL);'").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("NOT NULL constraint failed: t.qty"));
    let result = shell
        .exec("sqlite3 /null.db 'SELECT count(*) FROM t;'")
        .unwrap();
    assert_eq!(result.stdout, "0\n");
}

#[test]
fn sqlite_foreign_key_set_default_evaluates_expressions() {
    for action in [
        "DELETE FROM parent WHERE id=1",
        "UPDATE parent SET id=2 WHERE id=1",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /defaults.db 'PRAGMA foreign_keys=ON; CREATE TABLE parent(id INTEGER PRIMARY KEY); INSERT INTO parent VALUES(1),(30); CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INT DEFAULT (3*10) REFERENCES parent(id) ON DELETE SET DEFAULT ON UPDATE SET DEFAULT); INSERT INTO child VALUES(1,1); {action};'\nsqlite3 /defaults.db 'SELECT typeof(parent_id),parent_id FROM child;'" )).unwrap();
        assert_eq!(result.exit_code, 0, "{action}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{action}");
        assert_eq!(result.stdout, "integer|30\n", "{action}");
    }
}

#[test]
fn sqlite_only_evaluates_defaults_for_omitted_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /defaults.db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT DEFAULT (abs(-9223372036854775808))); INSERT INTO t VALUES(1,7); INSERT INTO t(id,qty) VALUES(2,NULL);'\nsqlite3 /defaults.db 'SELECT typeof(qty),qty FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "integer|7\nnull|\n");
    let result = shell
        .exec("sqlite3 /defaults.db 'INSERT INTO t(id) VALUES(3);'")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("integer overflow"));
    let result = shell
        .exec("sqlite3 /defaults.db 'SELECT count(*) FROM t;'")
        .unwrap();
    assert_eq!(result.stdout, "2\n");
}
