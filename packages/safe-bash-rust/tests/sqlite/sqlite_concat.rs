use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_concat_preserves_text_bytes_and_nulls() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/concat-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let Value::Array(additional_cases) = json::parse(
        include_bytes!("../fixtures/sqlite-concat.json"), Default::default(),
    ).unwrap() else { panic!("array") };
    for case in cases.into_iter().chain(additional_cases) {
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
