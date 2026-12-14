use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_window_sum_preserves_null_frames_and_known_zero() {
    for (expression, expected) in [
        (
            "sum(net) OVER(ORDER BY id ROWS BETWEEN CURRENT ROW AND CURRENT ROW)",
            "1|NULL\n2|100\n3|NULL\n4|0\n",
        ),
        (
            "sum(net) OVER(ORDER BY id RANGE BETWEEN CURRENT ROW AND CURRENT ROW)",
            "1|NULL\n2|100\n3|NULL\n4|0\n",
        ),
        (
            "sum(net) OVER(ORDER BY id ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)",
            "1|NULL\n2|100\n3|100\n4|0\n",
        ),
        (
            "sum(net) OVER(ORDER BY id)",
            "1|NULL\n2|100\n3|100\n4|100\n",
        ),
        (
            "sum(net) OVER(PARTITION BY tag)",
            "1|NULL\n2|100\n3|NULL\n4|100\n",
        ),
        (
            "1+sum(net) OVER(ORDER BY id)",
            "1|NULL\n2|101\n3|101\n4|101\n",
        ),
        (
            "1+sum(net) OVER(PARTITION BY tag)",
            "1|NULL\n2|101\n3|NULL\n4|101\n",
        ),
        (
            "sum(net) FILTER(WHERE tag='unknown') OVER(ORDER BY id)",
            "1|NULL\n2|NULL\n3|NULL\n4|NULL\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 -nullvalue NULL :memory: <<'SQL'\n\
                 CREATE TABLE balances(id INTEGER,net INTEGER,tag TEXT);\n\
                 INSERT INTO balances VALUES(1,NULL,'unknown'),(2,100,'known'),\
                     (3,NULL,'unknown'),(4,0,'known');\n\
                 SELECT id,{expression} FROM balances ORDER BY id;\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stderr, "", "{expression}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_window_sum_stores_null_in_exported_reports() {
    for frame in ["ROWS", "RANGE"] {
        let sql = format!(
            "CREATE TABLE balances(id INTEGER,net INTEGER);\n\
             INSERT INTO balances VALUES(1,NULL),(2,100);\n\
             CREATE TABLE reported(id INTEGER,net INTEGER);\n\
             INSERT INTO reported SELECT id,sum(net) OVER(ORDER BY id \
                 {frame} BETWEEN CURRENT ROW AND CURRENT ROW) FROM balances;"
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("sqlite3 db '{sql}'"),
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
        assert_eq!(result.exit_code, 0, "{frame}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);

        // Check the exported bytes with independent SQLite, without disk files.
        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
query = 'SELECT id,typeof(net),quote(net) FROM reported ORDER BY id'
expected = [(1, 'null', 'NULL'), (2, 'integer', '100')]
control = sqlite3.connect(':memory:')
control.executescript(sys.argv[1])
assert control.execute(query).fetchall() == expected
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
rows = db.execute(query).fetchall()
assert rows == expected, rows
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
                &sql,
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
        let checked = reader.wait_with_output().unwrap();
        assert!(
            checked.status.success(),
            "{frame}: {}",
            String::from_utf8_lossy(&checked.stderr)
        );
    }
}
