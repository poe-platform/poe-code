use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_format_strings_preserves_bytes_and_type() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/sqlite-format-strings.json"),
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

#[test]
fn sqlite_format_string_padding_obeys_memory_budget() {
    for spec in ["s", "q", "Q", "w"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_memory_bytes: 4096,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            "sqlite3 :memory: \"SELECT printf('%1000000000{spec}','x');\""
        ));
        let error = match result {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
        };
        assert!(error.contains("maxMemoryBytes"), "{error}");
    }
}
