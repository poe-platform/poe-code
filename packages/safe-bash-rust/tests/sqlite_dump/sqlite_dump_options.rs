use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

fn python(script: &str, input: &[u8]) -> Vec<u8> {
    let mut child = Command::new("python3")
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn dump_options_restore_selected_data_and_schema() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/sqlite-dump-options.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("fixtures must be an array")
    };
    let mut restores = Vec::new();
    for case in cases {
        let get = |key| match case.get(key) {
            Some(Value::String(value)) => String::from_utf16(value).unwrap(),
            _ => String::new(),
        };
        let (mut shell, fs) = Shell::with_memory_fs();
        let mut source = get("source");
        let database = if case.get("imported") == Some(&Value::Bool(true)) {
            let bytes = python(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
                source.as_bytes(),
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/source.db",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            source.clear();
            "/source.db"
        } else {
            ":memory:"
        };
        let command = if case.get("command").is_some() {
            get("command")
        } else {
            format!(".dump {}", get("args"))
        };
        let dump = shell
            .exec_with_options(
                &format!("sqlite3 {database}"),
                ExecOptions {
                    stdin: Some(format!("{source}{command}\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!dump.used_typescript_bridge);
        if case.get("error").is_some() {
            assert_eq!(dump.exit_code, 1, "{}: {dump:?}", get("name"));
            assert_eq!(dump.stdout, "");
            assert!(dump.stderr.contains(&get("error")), "{dump:?}");
        } else {
            assert_eq!(dump.exit_code, 0, "{}: {dump:?}", get("name"));
            assert_eq!(dump.stderr, "");
            restores.push(Value::Array(vec![
                case,
                Value::String(dump.stdout.encode_utf16().collect()),
            ]));
        }
    }
    python(
        r#"import json, sqlite3, sys
for case, dump in json.load(sys.stdin):
    connection = sqlite3.connect(':memory:')
    try:
        connection.executescript(case.get('restore', ''))
        connection.executescript(dump)
        for check in case['checks']:
            rows = [list(row) for row in connection.execute(check['sql'])]
            assert rows == check['rows'], (case['name'], check, rows, dump)
        assert connection.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    finally:
        connection.close()
"#,
        json::stringify(&Value::Array(restores)).as_bytes(),
    );
}
