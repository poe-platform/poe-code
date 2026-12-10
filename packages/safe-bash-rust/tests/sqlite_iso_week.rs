use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_strftime_iso_week_year() {
    for (date, expected) in [
        ("2021-01-01", "2020-W53"),
        ("2021-01-03", "2020-W53"),
        ("2021-01-04", "2021-W01"),
        ("2018-12-31", "2019-W01"),
        ("2016-01-01", "2015-W53"),
        ("2022-01-01", "2021-W52"),
        ("2024-02-29", "2024-W09"),
        ("1969-12-29", "1970-W01"),
        ("0099-01-01", "0099-W01"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("sqlite3 :memory: \"SELECT strftime('%G-W%V','{date}');\""),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{date}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{date}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{date}");
    }
}

#[test]
fn sqlite_strftime_iso_weekday() {
    for (date, modifiers, expected) in [
        ("2026-11-23", "", "2026-W48-1"),
        ("2026-11-24", "", "2026-W48-2"),
        ("2026-11-25", "", "2026-W48-3"),
        ("2026-11-26", "", "2026-W48-4"),
        ("2026-11-27", "", "2026-W48-5"),
        ("2026-11-28", "", "2026-W48-6"),
        ("2026-11-29", "", "2026-W48-7"),
        ("2021-01-01", "", "2020-W53-5"),
        ("2021-01-03", "", "2020-W53-7"),
        ("2018-12-31", "", "2019-W01-1"),
        ("1969-12-28", "", "1969-W52-7"),
        ("1969-12-29", "", "1970-W01-1"),
        ("2026-11-29", ",'+1 day'", "2026-W49-1"),
        ("2026-11-29", ",'weekday 1'", "2026-W49-1"),
        ("2026-11-29 23:30:00-01:00", "", "2026-W49-1"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!("SELECT strftime('%G-W%V-%u','{date}'{modifiers});")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{date}{modifiers}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, format!("{expected}\n"), "{date}{modifiers}");
    }
}

#[test]
fn sqlite_iso_posting_dates_remain_distinct_in_exported_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "sqlite3 /postings.db",
            ExecOptions {
                stdin: Some(
                    "CREATE TABLE postings(day TEXT PRIMARY KEY,net INTEGER);
                     INSERT OR IGNORE INTO postings VALUES(strftime('%G-W%V-%u','2026-11-23'),100);
                     INSERT OR IGNORE INTO postings VALUES(strftime('%G-W%V-%u','2026-11-24'),200);"
                        .into(),
                ),
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    // Reopen the exported bytes with independent SQLite, entirely in memory.
    let mut reader = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
rows = db.execute('SELECT day,net FROM postings ORDER BY day').fetchall()
assert rows == [('2026-W48-1', 100), ('2026-W48-2', 200)], rows
assert db.execute('SELECT count(*),sum(net) FROM postings').fetchone() == (2, 300)
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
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
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/postings.db",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
    let checked = reader.wait_with_output().unwrap();
    assert!(
        checked.status.success(),
        "{}",
        String::from_utf8_lossy(&checked.stderr)
    );
}
