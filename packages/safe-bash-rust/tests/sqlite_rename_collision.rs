use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn rejected_table_rename_preserves_both_tables_for_independent_sqlite_reader() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        r#"sqlite3 db 'CREATE TABLE old(n); CREATE TABLE new(n); INSERT INTO old VALUES(14); INSERT INTO new VALUES(99);' || exit $?
sqlite3 db 'ALTER TABLE old RENAME TO new;'
printf "write=%s\n" "$?"
sqlite3 db "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('old','new') ORDER BY name; SELECT n FROM new; SELECT n FROM old;"
"#,
        ExecOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, "write=1\nnew\nold\n99\n14\n");
    assert_eq!(
        result.stderr,
        "Error: in prepare, there is already another table or index with this name: new\n"
    );

    let mut child = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.deserialize(sys.stdin.buffer.read())
assert connection.execute("SELECT name FROM sqlite_master WHERE name IN ('old','new') ORDER BY name").fetchall() == [('new',), ('old',)]
assert connection.execute('SELECT n FROM new').fetchall() == [(99,)]
assert connection.execute('SELECT n FROM old').fetchall() == [(14,)]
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
fn table_rename_rejects_case_insensitive_table_view_and_index_collisions() {
    for object in [
        "CREATE TABLE New(n); INSERT INTO New VALUES(99);",
        "CREATE VIEW New AS SELECT 99 AS n;",
        "CREATE INDEX New ON old(n);",
    ] {
        for reopen in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = format!("CREATE TABLE old(n); INSERT INTO old VALUES(14); {object}");
            if reopen {
                let result = shell.exec(&format!("sqlite3 /db '{setup}'")).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let result = shell
                .exec(&format!(
                    "sqlite3 /db '{} ALTER TABLE old RENAME TO \"new\";'",
                    if reopen { "" } else { &setup },
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{object}, reopen={reopen}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                "Error: in prepare, there is already another table or index with this name: new\n"
            );
            let stored = shell.exec("sqlite3 /db 'SELECT name FROM sqlite_master ORDER BY name; SELECT n FROM old;'").unwrap();
            assert_eq!(stored.exit_code, 0, "{stored:?}");
            assert_eq!(stored.stdout, "New\nold\n14\n");
            if !object.starts_with("CREATE INDEX") {
                let destination = shell.exec("sqlite3 /db 'SELECT n FROM New;'").unwrap();
                assert_eq!(destination.exit_code, 0, "{destination:?}");
                assert_eq!(destination.stdout, "99\n");
            }
        }
    }
}

#[test]
fn table_rename_rejects_its_own_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /db 'CREATE TABLE old(n); INSERT INTO old VALUES(14);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for name in ["old", "OLD"] {
        let result = shell
            .exec(&format!("sqlite3 /db 'ALTER TABLE old RENAME TO {name};'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
    }
    let stored = shell
        .exec("sqlite3 /db 'SELECT name FROM sqlite_master; SELECT n FROM old;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "old\n14\n");
}

#[test]
fn table_rename_to_unused_name_preserves_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE old(n); INSERT INTO old VALUES(14); ALTER TABLE OLD RENAME TO New;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let stored = shell
        .exec("sqlite3 /db 'SELECT name FROM sqlite_master; SELECT n FROM New;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "New\n14\n");
}

#[test]
fn temporary_table_rename_collision_reports_the_visible_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: 'CREATE TEMP TABLE old(n); CREATE TEMP TABLE new(n); ALTER TABLE old RENAME TO new;'").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stderr,
        "Error: in prepare, there is already another table or index with this name: new\n"
    );
}

#[test]
fn temporary_table_rename_can_use_a_permanent_table_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: 'CREATE TABLE new(n); INSERT INTO new VALUES(99); CREATE TEMP TABLE old(n); INSERT INTO old VALUES(14); ALTER TABLE old RENAME TO new; SELECT n FROM temp.new; SELECT n FROM main.new;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "14\n99\n");
}
