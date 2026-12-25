use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded SQLite 3.45.1 expectations; no reference process runs in these tests.
#[test]
fn hidden_rowid_assignments_preserve_int64_and_returning_after_reopen() {
    for alias in ["rowid", "_rowid_", "oid"] {
        let mut shell = shell();
        for (sql, expected) in [
            ("CREATE TABLE t(x); INSERT INTO t VALUES(5);".into(), ""),
            (
                format!("UPDATE t SET {alias}=9; SELECT rowid,x FROM t;"),
                "9|5\n",
            ),
            (
                format!("UPDATE t SET {alias}=9223372036854775807 RETURNING rowid,_rowid_,oid,x;"),
                "9223372036854775807|9223372036854775807|9223372036854775807|5\n",
            ),
            ("SELECT rowid,x FROM t;".into(), "9223372036854775807|5\n"),
            (
                format!("UPDATE t SET {alias}=-9223372036854775808 RETURNING *;"),
                "5\n",
            ),
            ("SELECT rowid,x FROM t;".into(), "-9223372036854775808|5\n"),
            (
                format!("UPDATE t SET {alias}='9007199254740993'; SELECT rowid,x FROM t;"),
                "9007199254740993|5\n",
            ),
        ] {
            let result = shell
                .exec_with_options(
                    "sqlite3 /db",
                    ExecOptions {
                        stdin: Some(sql.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{sql}: {result:?}"
            );
            assert_eq!(result.stdout, expected, "{sql}");
        }
    }
}

#[test]
fn hidden_rowid_assignments_share_primary_keys_and_original_expression_values() {
    for (sql, expected) in [
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY,x); INSERT INTO t VALUES(1,5); UPDATE t SET rowid=9,x=id RETURNING id,rowid,x; UPDATE t SET id=12 RETURNING _rowid_,oid; SELECT rowid,id,x FROM t;",
            "9|9|1\n12|12\n12|12|1\n",
        ),
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY,x); INSERT INTO t VALUES(1,5); UPDATE t SET rowid=8,id=9,oid=10 RETURNING id,rowid;",
            "10|10\n",
        ),
        (
            "CREATE TABLE t(x); INSERT INTO t VALUES(5); UPDATE t SET (rowid,x)=(9,rowid) RETURNING rowid,x; UPDATE t SET rowid=8,_rowid_=9,oid=10 RETURNING rowid;",
            "9|1\n10\n",
        ),
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY,x); INSERT INTO t VALUES(1,5); UPDATE t SET rowid=9223372036854775807 RETURNING id,rowid;",
            "9223372036854775807|9223372036854775807\n",
        ),
        (
            "PRAGMA foreign_keys=ON; CREATE TABLE t(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES t(id) ON UPDATE CASCADE); INSERT INTO t VALUES(1); INSERT INTO c VALUES(1); UPDATE t SET _rowid_=9; SELECT id FROM c;",
            "9\n",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{sql}: {result:?}"
        );
        assert_eq!(result.stdout, expected, "{sql}");
    }
}

#[test]
fn hidden_rowid_assignments_persist_primary_keys_and_reject_duplicate_keys() {
    let mut shell = shell();
    for (sql, code, stdout, stderr) in [
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY,x); INSERT INTO t VALUES(1,5),(2,6); UPDATE t SET oid=9223372036854775807 WHERE id=2;",
            0,
            "",
            "",
        ),
        (
            "SELECT rowid,id,x FROM t ORDER BY id;",
            0,
            "1|1|5\n9223372036854775807|9223372036854775807|6\n",
            "",
        ),
        (
            "UPDATE t SET _rowid_=1 WHERE id=9223372036854775807;",
            19,
            "",
            "Error: stepping, UNIQUE constraint failed: t.id (19)\n",
        ),
        (
            "SELECT rowid,id,x FROM t ORDER BY id;",
            0,
            "1|1|5\n9223372036854775807|9223372036854775807|6\n",
            "",
        ),
    ] {
        let result = shell.exec(&format!("sqlite3 /db '{sql}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{sql}: {result:?}"
        );
    }
}

#[test]
fn hidden_rowid_assignments_keep_scan_order_and_future_insert_allocation() {
    let result = shell().exec("sqlite3 :memory: 'CREATE TABLE t(x); INSERT INTO t VALUES(5),(6); UPDATE t SET rowid=rowid+10 RETURNING rowid,x; INSERT INTO t VALUES(7); SELECT rowid,x FROM t; UPDATE t SET rowid=-rowid; SELECT rowid,x FROM t;'").unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{result:?}"
    );
    assert_eq!(
        result.stdout,
        "11|5\n12|6\n11|5\n12|6\n13|7\n-13|7\n-12|6\n-11|5\n"
    );
}

#[test]
fn hidden_rowid_conflicts_obey_abort_ignore_fail_and_replace() {
    for (update, code, stderr, stored) in [
        (
            "UPDATE t SET rowid=9",
            19,
            "Error: stepping, UNIQUE constraint failed: t.rowid (19)\n",
            "1|5\n2|6\n",
        ),
        (
            "UPDATE OR FAIL t SET rowid=9",
            19,
            "Error: stepping, UNIQUE constraint failed: t.rowid (19)\n",
            "2|6\n9|5\n",
        ),
        ("UPDATE OR IGNORE t SET rowid=9", 0, "", "2|6\n9|5\n"),
        ("UPDATE OR REPLACE t SET rowid=2", 0, "", "2|5\n"),
        ("UPDATE t SET rowid=rowid", 0, "", "1|5\n2|6\n"),
    ] {
        let mut shell = shell();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE t(x); INSERT INTO t VALUES(5),(6);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db '{update};'")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (code, stderr),
            "{update}: {result:?}"
        );
        assert_eq!(result.stdout, "");
        let result = shell
            .exec("sqlite3 /db 'SELECT rowid,x FROM t ORDER BY rowid;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, stored, "{update}");
    }
}

#[test]
fn hidden_rowid_assignments_respect_shadowing_and_without_rowid() {
    for (sql, code, stdout, stderr) in [
        (
            "CREATE TABLE t(RoWiD,_RoWiD_,OiD); INSERT INTO t VALUES(1,2,3); UPDATE t SET rowid=4,_rowid_=5,oid=6 RETURNING *;",
            0,
            "4|5|6\n",
            "",
        ),
        (
            "CREATE TABLE t(RoWiD TEXT,x); INSERT INTO t VALUES('shadow',5); UPDATE t SET rowid='changed',_rowid_=9 RETURNING rowid,oid,x;",
            0,
            "changed|9|5\n",
            "",
        ),
        (
            "CREATE TABLE t(id INTEGER PRIMARY KEY) WITHOUT ROWID; INSERT INTO t VALUES(1); UPDATE t SET rowid=9;",
            1,
            "",
            "Error: no such column: rowid\n",
        ),
        (
            "CREATE TABLE t(rowid INTEGER PRIMARY KEY) WITHOUT ROWID; INSERT INTO t VALUES(1); UPDATE t SET rowid=9 RETURNING *;",
            0,
            "9\n",
            "",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{sql}: {result:?}"
        );
    }
}

#[test]
fn hidden_rowid_assignment_requires_a_signed_integer() {
    for value in [
        "NULL",
        "1.5",
        "'text'",
        "9223372036854775808",
        "-9223372036854775809",
    ] {
        let result = shell().exec(&format!("sqlite3 :memory: \"CREATE TABLE t(x); INSERT INTO t VALUES(5); UPDATE t SET rowid={value};\"")).unwrap();
        assert_eq!(result.exit_code, 20, "{value}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr, "Error: stepping, datatype mismatch (20)\n",
            "{value}"
        );
    }
}
