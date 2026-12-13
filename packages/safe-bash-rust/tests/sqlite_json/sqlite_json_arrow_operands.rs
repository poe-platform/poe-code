use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_json_arrow_operands_match_native_in_memory_and_after_reopen() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/json-arrow-operands-cases.json"),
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
        for reopen in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let script = if reopen {
                format!(
                    "sqlite3 db <<'SQL'\n{}\nSQL\nsqlite3 db <<'SQL'\n{};\nSQL",
                    get("setup"),
                    get("query")
                )
            } else {
                format!(
                    "sqlite3 :memory: <<'SQL'\n{}\n{};\nSQL",
                    get("setup"),
                    get("query")
                )
            };
            let result = shell.exec(&script).unwrap();
            let context = format!("{}, reopen={reopen}: {result:?}", get("name"));
            if result.exit_code != 0
                || result.stdout != get("stdout")
                || !result.stderr.is_empty()
                || result.used_typescript_bridge
            {
                failures.push(format!("{context}, expected {:?}", get("stdout")));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
