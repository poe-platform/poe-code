use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_table_rename_rewrites_bound_references() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/rename-reference-cases.json"),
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
        let sql = ["setup", "rename"]
            .iter()
            .map(|key| string(case.get(key).unwrap()))
            .collect::<String>();
        let expected = string(case.get("expectedSchema").unwrap());
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(format!("{sql}\n.schema\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.stdout != expected || !result.stderr.is_empty() || result.exit_code != 0 {
            failures.push(format!(
                "{}: {result:?}; expected {expected}",
                string(case.get("name").unwrap())
            ));
        }
        for field in ["action", "check"] {
            let result = shell
                .exec_with_options(
                    "sqlite3 /db",
                    ExecOptions {
                        stdin: Some(string(case.get(field).unwrap())),
                        ..Default::default()
                    },
                )
                .unwrap();
            let expected = string(case.get("expectedAction").unwrap());
            if result.stdout != expected || !result.stderr.is_empty() || result.exit_code != 0 {
                failures.push(format!(
                    "{} {field}: {result:?}; expected {expected}",
                    string(case.get("name").unwrap())
                ));
            }
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
