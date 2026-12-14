use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_printf_text_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/printf-text-cases.json"),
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
fn sqlite_printf_text_expansion_is_bounded() {
    for format in ["%1000000000q", "%.1000000000c", "%Q%Q", "%q"] {
        for memory in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let mut limits = safe_bash_rust::ShellLimits::default();
            let name = if memory {
                limits.max_memory_bytes = 128;
                "maxMemoryBytes"
            } else {
                limits.max_output_bytes = 128;
                "maxOutputBytes"
            };
            shell.set_limits(limits);
            let value = "''".repeat(80);
            let error = shell
                .exec(&format!(
                    "sqlite3 :memory: <<'SQL'\nSELECT printf('{format}','{value}','{value}');\nSQL"
                ))
                .unwrap_err();
            assert!(error.contains(name), "{format}: {error}");
        }
    }
}
