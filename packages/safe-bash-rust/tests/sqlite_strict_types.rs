use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_strict_declarations_match_recorded_native_results() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/strict-types-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let declared = get("type");
        let error = get("error");
        for strict in [false, true] {
            for alter in [false, true] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let suffix = if strict { " STRICT" } else { "" };
                if alter {
                    let result = shell.exec(&format!("sqlite3 /db \"CREATE TABLE t(a ANY){suffix}; INSERT INTO t VALUES('kept');\"")).unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                }
                let before = shell
                    .exec("sqlite3 /db 'SELECT sql FROM sqlite_schema;'")
                    .unwrap();
                let sql = if alter {
                    format!("ALTER TABLE t ADD COLUMN x {declared};")
                } else {
                    format!("CREATE TABLE t(x {declared}){suffix};")
                };
                let result = shell
                    .exec_with_options(
                        "sqlite3 /db",
                        ExecOptions {
                            stdin: Some(sql.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert!(!result.used_typescript_bridge, "{sql}");
                assert_eq!(result.stdout, "", "{sql}: {result:?}");
                if strict && !error.is_empty() {
                    assert_eq!(result.exit_code, 1, "{sql}: {result:?}");
                    let prefix = if alter {
                        "error in table t after add column: "
                    } else {
                        ""
                    };
                    assert!(
                        result.stderr.contains(&format!("{prefix}{error}")),
                        "{sql}: {result:?}"
                    );
                    let after = shell
                        .exec("sqlite3 /db 'SELECT sql FROM sqlite_schema;'")
                        .unwrap();
                    assert_eq!(after.stdout, before.stdout, "{sql}");
                    if alter {
                        let rows = shell.exec("sqlite3 /db 'SELECT * FROM t;'").unwrap();
                        assert_eq!(rows.stdout, "kept\n", "{sql}");
                    }
                } else {
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{sql}");
                    let columns = shell.exec("sqlite3 /db 'PRAGMA table_info(t);'").unwrap();
                    assert_eq!(
                        columns.stdout.lines().count(),
                        if alter { 2 } else { 1 },
                        "{sql}"
                    );
                }
            }
        }
    }
}
