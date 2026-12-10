use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Arc;

#[test]
fn sqlite_persists_evaluated_datetime_and_integer_unixepoch() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    let result = shell.exec("sqlite3 /db \"CREATE TABLE dispatch(ready_at TEXT, epoch INTEGER); INSERT INTO dispatch VALUES(datetime('2024-01-01 09:00:00','+1 hour'),unixepoch('2024-01-01T00:00:00Z'));\"").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell.exec("sqlite3 /db \"SELECT ready_at,epoch,typeof(epoch) FROM dispatch; SELECT count(*) FROM dispatch WHERE ready_at<='2024-01-01 10:00:00'; PRAGMA integrity_check;\"").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "2024-01-01 10:00:00|1704067200|integer\n1\nok\n"
    );
    let mut reader = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('SELECT ready_at,epoch,typeof(epoch) FROM dispatch').fetchone() == ('2024-01-01 10:00:00',1704067200,'integer')
assert db.execute("SELECT count(*) FROM dispatch WHERE ready_at<='2024-01-01 10:00:00'").fetchone() == (1,)
assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
"#])
        .stdin(Stdio::piped()).spawn().unwrap();
    reader
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        )
        .unwrap();
    assert!(reader.wait().unwrap().success());
}

#[test]
fn sqlite_datetime_functions_evaluate_arguments_and_preserve_nulls() {
    for (sql, expected) in [
        (
            "SELECT datetime('2024-01-01T00:30:00+02:00'),unixepoch('1969-12-31 23:59:59');",
            "2023-12-31 22:30:00|-1\n",
        ),
        (
            "SELECT datetime(0,'unixepoch','+1 hour'),unixepoch('2024-01-01','+1 day');",
            "1970-01-01 01:00:00|1704153600\n",
        ),
        (
            "SELECT datetime(NULL),unixepoch(NULL),datetime('unknown'),unixepoch('unknown');",
            "|||\n",
        ),
        (
            "CREATE TABLE times(t TEXT, modifier TEXT); INSERT INTO times VALUES('2024-01-01 09:00:00','+1 hour'); SELECT datetime(t,modifier),unixepoch(datetime(t,modifier)) FROM times;",
            "2024-01-01 10:00:00|1704103200\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: \"{sql}\"")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected, "{sql}");
    }
}
