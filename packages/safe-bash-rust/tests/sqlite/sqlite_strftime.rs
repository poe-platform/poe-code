use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_strftime_directives_preserve_text_and_null() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/strftime-cases.json"),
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
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{}SQL", get("input")))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        if result.stdout != get("stdout") {
            failures.push(format!(
                "{}: {:?} != {:?}",
                get("name"),
                result.stdout,
                get("stdout")
            ));
        }
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
