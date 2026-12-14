use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_last_insert_rowid_tracks_connection_integers() {
    for (sql, expected) in [
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE detail(parent_id INT); INSERT INTO p DEFAULT VALUES; INSERT INTO detail(parent_id) VALUES(last_insert_rowid()); SELECT typeof(parent_id),parent_id FROM detail;",
            "integer|1\n",
        ),
        (
            "SELECT typeof(last_insert_rowid()),last_insert_rowid(); CREATE TABLE p(id INTEGER PRIMARY KEY); INSERT INTO p VALUES(42); SELECT last_insert_rowid(); INSERT OR IGNORE INTO p VALUES(42); SELECT last_insert_rowid(); UPDATE p SET id=50; DELETE FROM p; SELECT last_insert_rowid();",
            "integer|0\n42\n42\n42\n",
        ),
        (
            "CREATE TABLE p(value TEXT); INSERT INTO p VALUES('a'),('b'); SELECT last_insert_rowid(); BEGIN; INSERT INTO p VALUES('c'); ROLLBACK; SELECT last_insert_rowid();",
            "2\n3\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE detail(parent_id INT); INSERT INTO p VALUES(42); INSERT INTO detail VALUES(last_insert_rowid()),(last_insert_rowid()); SELECT typeof(parent_id),parent_id FROM detail;",
            "integer|42\ninteger|1\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE detail(id INTEGER PRIMARY KEY,parent_id); CREATE TRIGGER log AFTER INSERT ON p BEGIN INSERT INTO detail VALUES(99,last_insert_rowid()); END; CREATE TRIGGER log_again AFTER INSERT ON p BEGIN INSERT INTO detail VALUES(100,last_insert_rowid()); END; INSERT INTO p VALUES(42); SELECT last_insert_rowid(); SELECT id,parent_id FROM detail ORDER BY id;",
            "42\n99|42\n100|42\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE w(id INTEGER PRIMARY KEY) WITHOUT ROWID; INSERT INTO p VALUES(-7); INSERT INTO w VALUES(42); SELECT last_insert_rowid();",
            "-7\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); INSERT INTO p VALUES(42); SELECT last_insert_rowid() + 1, LaSt_InSeRt_RoWiD ( ); CREATE TABLE detail(parent_id); INSERT INTO detail VALUES((last_insert_rowid())); SELECT typeof(parent_id),parent_id FROM detail;",
            "43|42\ninteger|42\n",
        ),
        (
            "CREATE TABLE p(value TEXT UNIQUE); INSERT INTO p VALUES('a'),('b'),('c'); REPLACE INTO p VALUES('a'); REPLACE INTO p VALUES('a'); SELECT last_insert_rowid(),rowid FROM p WHERE value='a';",
            "5|5\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let output = shell
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(output.exit_code, 0, "{sql}: {}", output.stderr);
        assert_eq!(output.stderr, "", "{sql}");
        assert_eq!(output.stdout, expected, "{sql}");
        let output = shell
            .exec("sqlite3 :memory: 'SELECT last_insert_rowid();'")
            .unwrap();
        assert_eq!(output.stdout, "0\n");
    }
}

#[test]
fn sqlite_last_insert_rowid_persists_as_an_integer_but_resets_on_reopen() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions::default());
    let output = shell.exec("sqlite3 db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE detail(parent_id); INSERT INTO p VALUES(9223372036854775806); INSERT INTO detail VALUES(last_insert_rowid());'").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    let output = shell
        .exec("sqlite3 db 'SELECT typeof(parent_id),parent_id,last_insert_rowid() FROM detail;'")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(output.stdout, "integer|9223372036854775806|0\n");
}
