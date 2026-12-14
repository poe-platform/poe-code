use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn cte_shadowing_preserves_saved_table_after_unrelated_write() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        r#"sqlite3 db 'CREATE TABLE balance(n INTEGER); INSERT INTO balance VALUES(900); CREATE TABLE notes(v);' || exit $?
sqlite3 db 'WITH balance(n) AS (SELECT 5) SELECT n FROM balance; INSERT INTO notes VALUES(1);'
printf "write=%s\n" "$?"
sqlite3 db 'SELECT n FROM balance; SELECT v FROM notes;'"#,
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "5\nwrite=0\n900\n1\n");

    let mut reader = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute("SELECT type,name FROM sqlite_master WHERE name IN ('balance','notes') ORDER BY name").fetchall() == [('table','balance'),('table','notes')]
assert c.execute('SELECT n FROM balance').fetchall() == [(900,)]
assert c.execute('SELECT v FROM notes').fetchall() == [(1,)]
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    reader
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        )
        .unwrap();
    let output = reader.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn cte_cleanup_restores_tables_after_select_insert_update_and_recursion() {
    for (query, expected, notes) in [
        (
            "WITH balance(n) AS (SELECT 5) SELECT n FROM balance;",
            "5\n",
            "1\n2\n",
        ),
        (
            "WITH balance(n) AS (SELECT 5) INSERT INTO notes SELECT n FROM balance;",
            "",
            "1\n5\n2\n",
        ),
        (
            "WITH balance(n) AS (SELECT 5) UPDATE notes SET v=(SELECT n FROM balance);",
            "",
            "5\n2\n",
        ),
        (
            "WITH RECURSIVE balance(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM balance WHERE n<3) SELECT n FROM balance;",
            "1\n2\n3\n",
            "1\n2\n",
        ),
        (
            "WITH balance(n) AS (SELECT 5), notes(v) AS (SELECT n+1 FROM balance), transient(x) AS (SELECT v+1 FROM notes) SELECT x FROM transient;",
            "7\n",
            "1\n2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 /db 'CREATE TABLE balance(n INTEGER); INSERT INTO balance VALUES(900); CREATE TABLE notes(v); INSERT INTO notes VALUES(1); {query} SELECT n FROM balance; INSERT INTO notes VALUES(2);'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{query}");
        assert_eq!(result.stdout, format!("{expected}900\n"), "{query}");
        let reopened = shell
            .exec("sqlite3 /db 'SELECT n FROM balance; SELECT count(*) FROM sqlite_master; SELECT v FROM notes;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{query}: {}", reopened.stderr);
        assert_eq!(reopened.stdout, format!("900\n2\n{notes}"), "{query}");
    }
}

#[test]
fn cte_cleanup_restores_tables_on_evaluation_errors() {
    for query in [
        "WITH balance(n) AS (SELECT 5) SELECT abs(-9223372036854775808) FROM balance;",
        "WITH balance(n) AS (SELECT 5), next(n) AS (SELECT abs(-9223372036854775808)) SELECT n FROM next;",
        "WITH RECURSIVE balance(n) AS (SELECT 5), next(n) AS (SELECT abs(-9223372036854775808) UNION ALL SELECT n+1 FROM next WHERE n<3) SELECT n FROM next;",
        "WITH RECURSIVE balance(n) AS (SELECT 5), next(n) AS (SELECT 1 UNION ALL SELECT abs(-9223372036854775808) FROM next WHERE n<3) SELECT n FROM next;",
        "WITH balance(n) AS (SELECT 5) INSERT INTO notes SELECT abs(-9223372036854775808) FROM balance;",
        "WITH balance(n) AS (SELECT 5) UPDATE notes SET v=abs(-9223372036854775808);",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 /db 'CREATE TABLE balance(n INTEGER); INSERT INTO balance VALUES(900); CREATE TABLE notes(v); INSERT INTO notes VALUES(1); {query}'"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{query}");
        assert!(
            result.stderr.contains("integer overflow"),
            "{query}: {}",
            result.stderr
        );
        let reopened = shell.exec("sqlite3 /db 'SELECT n FROM balance; SELECT v FROM notes; SELECT count(*) FROM sqlite_master;'").unwrap();
        assert_eq!(reopened.exit_code, 0, "{query}: {}", reopened.stderr);
        assert_eq!(reopened.stdout, "900\n1\n2\n", "{query}");
    }
}
