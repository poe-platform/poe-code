use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_patterns_stop_at_nul_in_expressions_and_predicates() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/pattern-nul-cases.json"),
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
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{}SQL", get("input")))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
