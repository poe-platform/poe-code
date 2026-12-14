use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_iif_condition_pairs_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/iif-condition-pairs-cases.json"),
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
            .exec(&format!(
                "sqlite3 :memory: <<'SQL'\n{}{}\nSQL",
                get("setup"),
                get("query")
            ))
            .unwrap();
        let error = get("error");
        if result.exit_code != i32::from(!error.is_empty())
            || result.stdout != get("stdout")
            || (error.is_empty() && !result.stderr.is_empty())
            || (!error.is_empty() && !result.stderr.contains(&error))
            || result.used_typescript_bridge
        {
            failures.push(format!(
                "{}: {result:?}; expected {:?} / {error}",
                get("name"),
                get("stdout")
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
