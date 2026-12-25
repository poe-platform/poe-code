use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    )
}

// Compact SQLite expectations; reference tools are never run by these tests.
#[test]
fn sqlite_sequence_queries_follow_autoincrement_lifecycle() {
    let mut shell = shell();
    for (sql, expected) in [
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO t DEFAULT VALUES; SELECT name,seq FROM sqlite_sequence;",
            "t|1\n",
        ),
        (
            "DELETE FROM t; SELECT name,seq FROM main.sqlite_sequence; INSERT INTO t DEFAULT VALUES; SELECT id FROM t;",
            "t|1\n2\n",
        ),
        (
            "CREATE TABLE empty(id INTEGER PRIMARY KEY AUTOINCREMENT); SELECT name,seq FROM sqlite_sequence;",
            "t|2\n",
        ),
        (
            "CREATE TABLE z(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO z VALUES(9007199254740993); DELETE FROM z; SELECT name,seq,typeof(seq) FROM sqlite_sequence ORDER BY name;",
            "t|2|integer\nz|9007199254740993|integer\n",
        ),
        (
            "INSERT INTO z DEFAULT VALUES; SELECT id FROM z; SELECT s.seq FROM sqlite_sequence AS s JOIN t ON s.name='t';",
            "9007199254740994\n2\n",
        ),
        (
            "BEGIN; INSERT INTO t VALUES(80); ROLLBACK; SELECT seq FROM sqlite_sequence WHERE name='t';",
            "2\n",
        ),
        (
            "ALTER TABLE t RENAME TO renamed; SELECT name,seq FROM sqlite_sequence ORDER BY name;",
            "renamed|2\nz|9007199254740994\n",
        ),
        (
            "DROP TABLE renamed; DROP TABLE z; DROP TABLE empty; SELECT count(*) FROM sqlite_sequence; SELECT sql FROM sqlite_schema WHERE name='sqlite_sequence';",
            "0\nCREATE TABLE sqlite_sequence(name,seq)\n",
        ),
        ("SELECT count(*) FROM sqlite_sequence;", "0\n"),
    ] {
        let result = shell
            .exec(&format!("sqlite3 /sequence.db <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{sql}: {result:?}");
        assert_eq!(result.stderr, "", "{sql}");
        assert_eq!(result.stdout, expected, "{sql}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_sequence_is_absent_for_ordinary_integer_primary_keys() {
    let mut shell = shell();
    for sql in [
        "CREATE TABLE t(id INTEGER PRIMARY KEY); INSERT INTO t VALUES(7); SELECT name FROM sqlite_schema WHERE name='sqlite_sequence'; SELECT * FROM sqlite_sequence;",
        "SELECT * FROM sqlite_sequence;",
    ] {
        let result = shell
            .exec(&format!("sqlite3 /ordinary.db \"{sql}\""))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "Error: no such table: sqlite_sequence\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_sequence_retains_zero_and_separates_temp_schema() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 /sequence.db <<'SQL'\nCREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); SELECT count(*) FROM sqlite_sequence; INSERT INTO t VALUES(-3); SELECT name,seq FROM sqlite_sequence; CREATE TEMP TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO temp.t VALUES(9); SELECT name,seq FROM sqlite_sequence; SELECT name,seq FROM main.sqlite_sequence; DROP TABLE temp.t; SELECT count(*) FROM temp.sqlite_sequence;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "0\nt|0\nt|9\nt|0\n0\n");
    let result = shell.exec("sqlite3 /sequence.db 'SELECT name,seq FROM sqlite_sequence; INSERT INTO t DEFAULT VALUES; SELECT id FROM t ORDER BY id;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "t|0\n-3\n1\n");
}

#[test]
fn sqlite_sequence_sql_writes_control_next_insert() {
    let mut shell = shell();
    for (sql, expected) in [
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO t DEFAULT VALUES; UPDATE sqlite_sequence SET seq=9007199254740993 WHERE name='t';",
            "",
        ),
        (
            "INSERT INTO t DEFAULT VALUES; SELECT seq FROM sqlite_sequence; DELETE FROM t; DELETE FROM sqlite_sequence; INSERT INTO t DEFAULT VALUES; SELECT id FROM t;",
            "9007199254740994\n1\n",
        ),
        (
            "DELETE FROM sqlite_sequence; INSERT INTO sqlite_sequence VALUES('t',50); INSERT INTO t DEFAULT VALUES; SELECT seq FROM sqlite_sequence;",
            "51\n",
        ),
    ] {
        let result = shell
            .exec(&format!("sqlite3 /sequence.db <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{sql}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{sql}");
    }
}

#[test]
fn sqlite_sequence_cannot_be_dropped() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 /sequence.db 'CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); DROP TABLE sqlite_sequence;'").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(
        result
            .stderr
            .contains("table sqlite_sequence may not be dropped"),
        "{result:?}"
    );
    let result = shell
        .exec("sqlite3 /sequence.db 'SELECT count(*) FROM sqlite_sequence;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "0\n");
}

#[test]
fn sqlite_sequence_records_ignored_ids_and_statement_rollback() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 /sequence.db <<'SQL'\nCREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT,v UNIQUE); INSERT OR IGNORE INTO t(v) VALUES('a'),('a'); SELECT seq FROM sqlite_sequence; INSERT INTO t(v) VALUES('b'); SELECT id FROM t ORDER BY id;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "2\n1\n3\n");
    let result = shell
        .exec("sqlite3 /sequence.db <<'SQL'\nINSERT INTO t(v) VALUES('c'),('c');\nSQL")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 /sequence.db 'SELECT seq FROM sqlite_sequence; SELECT count(*) FROM t;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "3\n2\n");
}

#[test]
fn sqlite_sequence_empty_database_and_creation_rollback() {
    let mut shell = shell();
    for sql in [
        "BEGIN; CREATE TABLE rolled_back(id INTEGER PRIMARY KEY AUTOINCREMENT); ROLLBACK; SELECT name FROM sqlite_schema; CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); SELECT count(*) FROM sqlite_sequence;",
        "SELECT count(*) FROM sqlite_sequence; DROP TABLE t;",
        "SELECT count(*) FROM sqlite_sequence;",
    ] {
        let result = shell
            .exec(&format!("sqlite3 /sequence.db '{sql}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "0\n");
    }
}
