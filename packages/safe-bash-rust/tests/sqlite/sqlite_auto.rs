use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_auto_selects_numeric_date_interpretation_before_modifiers() {
    for (expression, expected) in [
        ("date(1704067200,'auto')", "2024-01-01"),
        ("date('1704067200','AuTo')", "2024-01-01"),
        ("date(2460310.5,'auto')", "2024-01-01"),
        ("date(0,'auto')", "-4713-11-24"),
        ("date(5373484.499999,'auto')", "9999-12-31"),
        ("date(5373484.5,'auto')", "1970-03-04"),
        ("date(-1,'auto')", "1969-12-31"),
        ("date(-210866760000,'auto')", "-4713-11-24"),
        ("date(253402300799,'auto')", "9999-12-31"),
        ("date(-210866760001,'auto')", ""),
        ("date(253402300800,'auto')", ""),
        ("date(253402300799.9999,'auto')", ""),
        ("date(2460310.499999999,'auto')", "2024-01-01"),
        ("date('NaN','auto')", ""),
        ("date('inf','auto')", ""),
        ("date('1e999','auto')", ""),
        ("date(NULL,'auto')", ""),
        ("date('unknown','auto')", ""),
        ("date('2024-01-01','auto')", "2024-01-01"),
        ("date(1704067200,'auto','+1 day')", "2024-01-02"),
        ("date(2460310.5,'auto','+1 month')", "2024-02-01"),
        ("date('2024-01-01','auto','+1 day')", "2024-01-02"),
        ("date('2024-01-01','+1 day','auto')", ""),
        ("date(1704067200,'auto','auto')", ""),
        ("date('2024-01-01','auto','auto')", ""),
        ("date(1704067200,'auto','unixepoch')", ""),
        ("date(1704067200,'unixepoch','auto')", ""),
        (
            "strftime('%Y-%m-%d %H:%M:%S',1704112496,'auto')",
            "2024-01-01 12:34:56",
        ),
        (
            "strftime('%Y-%m-%d %H:%M:%S',2460311.0,'auto')",
            "2024-01-01 12:00:00",
        ),
        (
            "strftime('%Y-%m-%d %H:%M:%S',-0.1,'auto')",
            "1969-12-31 23:59:59",
        ),
        ("julianday(1704067200,'auto')", "2460310.5"),
        ("julianday(2460310.5,'auto')", "2460310.5"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("sqlite3 :memory: \"SELECT {expression};\""))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{expression}");
        assert_eq!(result.stderr, "", "{expression}");
    }
}

#[test]
fn sqlite_auto_persists_settlement_dates_readable_by_system_sqlite() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 db \"CREATE TABLE events(day TEXT); INSERT INTO events VALUES(date(1704067200,'auto')),(date(2460310.5,'auto'));\"",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");

    let mut reader = Command::new("python3")
        .args([
            "-c",
            "import sqlite3, sys\nc = sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('SELECT typeof(day),quote(day) FROM events').fetchall() == [('text', \"'2024-01-01'\")] * 2\nassert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]",
        ])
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

    let result = shell.exec("sqlite3 /db \"SELECT typeof(day),quote(day) FROM events; SELECT count(*) FROM events WHERE day='2024-01-01'; PRAGMA integrity_check;\"").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "text|'2024-01-01'\ntext|'2024-01-01'\n2\nok\n"
    );
    assert_eq!(result.stderr, "");
}
