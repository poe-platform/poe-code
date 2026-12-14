use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_distinct_from_delete_preserves_persisted_survivors() {
    let fixture = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.executescript('CREATE TABLE t(id INTEGER PRIMARY KEY,qty INT,fee INT); INSERT INTO t VALUES(1,5,5),(2,5,8),(3,NULL,NULL),(4,NULL,5);')
sys.stdout.buffer.write(connection.serialize())
"#,
        ])
        .output()
        .unwrap();
    assert!(fixture.status.success(), "{fixture:?}");

    for (operator, expected) in [
        ("IS DISTINCT FROM", "1\n3\n"),
        ("IS NOT DISTINCT FROM", "2\n4\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        let delete = format!("DELETE FROM t WHERE qty {operator} fee;");
        let result = shell.exec(&format!("sqlite3 /db '{delete}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{operator}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
stored = sqlite3.connect(':memory:')
stored.deserialize(sys.stdin.buffer.read())
control = sqlite3.connect(':memory:')
control.executescript('CREATE TABLE t(id INTEGER PRIMARY KEY,qty INT,fee INT); INSERT INTO t VALUES(1,5,5),(2,5,8),(3,NULL,NULL),(4,NULL,5);')
control.execute(sys.argv[1])
assert stored.execute('SELECT * FROM t ORDER BY id').fetchall() == control.execute('SELECT * FROM t ORDER BY id').fetchall()
assert stored.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
for (id,) in stored.execute('SELECT id FROM t ORDER BY id'):
    print(id)
"#,
                &delete,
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
        assert!(output.status.success(), "{operator}: {output:?}");
        assert_eq!(String::from_utf8(output.stdout).unwrap(), expected);
    }
}

#[test]
fn sqlite_distinct_from_predicates_select_and_update_matching_rows() {
    for (predicate, expected) in [
        ("qty IS DISTINCT FROM fee", "2\n4\n5\n"),
        ("qty IS NOT DISTINCT FROM fee", "1\n3\n"),
        ("qty is distinct from fee", "2\n4\n5\n"),
        ("NOT (qty IS DISTINCT FROM fee)", "1\n3\n"),
        ("qty IS DISTINCT FROM fee AND id < 4", "2\n"),
        ("qty IS NOT DISTINCT FROM fee OR id = 4", "1\n3\n4\n"),
        ("qty IS DISTINCT FROM NULL", "1\n2\n5\n"),
        ("qty IS NOT DISTINCT FROM NULL", "3\n4\n"),
        ("NULL IS DISTINCT FROM fee", "1\n2\n4\n"),
        ("NULL IS NOT DISTINCT FROM fee", "3\n5\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE t(id INTEGER PRIMARY KEY,qty INT,fee INT,marked INT); \
                         INSERT INTO t VALUES(1,5,5,0),(2,5,8,0),(3,NULL,NULL,0),(4,NULL,5,0),(5,5,NULL,0); \
                         SELECT id FROM t WHERE {predicate} ORDER BY id; \
                         UPDATE t SET marked=1 WHERE {predicate}; \
                         SELECT id FROM t WHERE marked=1 ORDER BY id;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected.repeat(2), "{predicate}");
    }
}

#[test]
fn sqlite_distinct_from_preserves_comparison_affinity_and_collation() {
    for (predicate, expected) in [
        ("code IS NOT DISTINCT FROM other", "1\n"),
        ("code IS DISTINCT FROM other", "2\n3\n"),
        ("code COLLATE BINARY IS NOT DISTINCT FROM other", ""),
        ("code IS NOT DISTINCT FROM 1", "3\n"),
        ("number IS NOT DISTINCT FROM code", "2\n3\n"),
        (
            "'IS DISTINCT FROM' IS NOT DISTINCT FROM 'IS DISTINCT FROM'",
            "1\n2\n3\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE t(id INT,code TEXT COLLATE NOCASE,other TEXT,number INT); \
                         INSERT INTO t VALUES(1,'Ada','ADA',0),(2,'01','1',1),(3,'1','2',1); \
                         SELECT id FROM t WHERE {predicate} ORDER BY id;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{predicate}");
    }
}

#[test]
fn sqlite_distinct_from_is_an_operator_in_select_expressions() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/distinct-from-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let mut failures = Vec::new();
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(get("input")),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != get("stdout") {
            failures.push(format!(
                "{}: {result:?}; expected {:?}",
                get("name"),
                get("stdout")
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
