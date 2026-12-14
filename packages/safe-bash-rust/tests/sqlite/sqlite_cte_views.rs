use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn cte_views_match_native_schema_and_rows() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/cte-view-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(s) = value else {
            panic!("string")
        };
        String::from_utf16(s).unwrap()
    };
    let mut failures = Vec::new();
    for case in cases {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(string(case.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(case.get("stdout").unwrap());
        if result.exit_code != 0 || result.stdout != expected || !result.stderr.is_empty() {
            failures.push(format!(
                "{}: {result:?}; expected {expected}",
                string(case.get("name").unwrap())
            ));
        }
        let reopened = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(".schema v\nSELECT * FROM v ORDER BY 1;\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        if reopened.exit_code != 0 || reopened.stdout != expected || !reopened.stderr.is_empty() {
            failures.push(format!(
                "reopen {}: {reopened:?}; expected {expected}",
                string(case.get("name").unwrap())
            ));
        }
        let mut native = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
for row in c.execute('SELECT * FROM v ORDER BY 1'):
    print('|'.join('' if value is None else str(value) for value in row))
"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        native
            .stdin
            .take()
            .unwrap()
            .write_all(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            )
            .unwrap();
        let native = native.wait_with_output().unwrap();
        assert!(
            native.status.success(),
            "{}: {}",
            string(case.get("name").unwrap()),
            String::from_utf8_lossy(&native.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&native.stdout),
            string(case.get("rows").unwrap())
        );
        assert!(!result.used_typescript_bridge);
        assert!(!reopened.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
