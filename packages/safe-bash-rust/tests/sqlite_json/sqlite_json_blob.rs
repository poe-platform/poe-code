use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_json_blobs_match_native_bytes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/json-blob-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for item in cases {
        let get = |key| {
            let Value::String(value) = item.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 -json :memory:",
                ExecOptions {
                    stdin: Some(get("input")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        assert_eq!(result.stderr, "", "{}", get("name"));
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert!(!result.used_typescript_bridge);
    }
}
