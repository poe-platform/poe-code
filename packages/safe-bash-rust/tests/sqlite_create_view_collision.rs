use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn rejected_view_preserves_table_for_independent_sqlite_reader() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            r#"sqlite3 db 'CREATE TABLE t(n); INSERT INTO t VALUES(14);' || exit $?
sqlite3 db 'CREATE VIEW t AS SELECT 8 AS n;'
printf "write=%s\n" "$?"
sqlite3 db "SELECT type FROM sqlite_master WHERE name='t'; SELECT n FROM t;"
"#,
            ExecOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "write=1\ntable\n14\n");
    assert_eq!(result.stderr, "Error: table t already exists\n");

    let mut child = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.deserialize(sys.stdin.buffer.read())
assert connection.execute("SELECT type FROM sqlite_master WHERE name='t'").fetchall() == [('table',)]
assert connection.execute('SELECT n FROM t').fetchall() == [(14,)]
assert connection.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        )
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn view_creation_preserves_existing_tables_and_views() {
    for (object, setup) in [
        ("table", "CREATE TABLE t(n); INSERT INTO t VALUES(14);"),
        ("view", "CREATE VIEW t AS SELECT 14 AS n;"),
    ] {
        for name in ["t", "\"T\"", "main.[T]"] {
            for guard in ["", "IF NOT EXISTS", "IF\nNOT\tEXISTS"] {
                for reopen in [false, true] {
                    let (mut shell, _) = Shell::with_memory_fs();
                    if reopen {
                        let result = shell.exec(&format!("sqlite3 /db '{setup}'")).unwrap();
                        assert_eq!(result.exit_code, 0, "{result:?}");
                    }
                    let result = shell
                        .exec(&format!(
                            "sqlite3 /db '{} CREATE VIEW {guard} {name} AS SELECT 8 AS n;'",
                            if reopen { "" } else { setup },
                        ))
                        .unwrap();
                    assert_eq!(
                        result.exit_code,
                        i32::from(guard.is_empty()),
                        "{object}, {name}, {guard}, reopen={reopen}: {result:?}"
                    );
                    if guard.is_empty() {
                        assert!(
                            result.stderr.contains(&format!("Error: {object} ")),
                            "{result:?}"
                        );
                        assert!(result.stderr.contains("already exists"), "{result:?}");
                    } else {
                        assert_eq!(result.stderr, "");
                    }
                    let stored = shell
                        .exec("sqlite3 /db 'SELECT type FROM sqlite_master; SELECT n FROM t;'")
                        .unwrap();
                    assert_eq!(stored.exit_code, 0, "{stored:?}");
                    assert_eq!(stored.stdout, format!("{object}\n14\n"));
                }
            }
        }
    }
}

#[test]
fn view_creation_rejects_index_names_even_with_if_not_exists() {
    for guard in ["", "IF NOT EXISTS"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE original(n); INSERT INTO original VALUES(14); CREATE INDEX t ON original(n);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'CREATE VIEW {guard} \"T\" AS SELECT 8 AS n;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stderr, "Error: there is already an index named T\n");
        let stored = shell.exec("sqlite3 /db 'SELECT type FROM sqlite_master ORDER BY name; SELECT n FROM original;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "table\nindex\n14\n");
    }
}

#[test]
fn view_creation_with_unused_name_still_succeeds() {
    for guard in ["", "IF NOT EXISTS"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(14); CREATE VIEW {guard} report AS SELECT n FROM t;' && sqlite3 /db 'SELECT n FROM report;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "14\n");
    }
}
