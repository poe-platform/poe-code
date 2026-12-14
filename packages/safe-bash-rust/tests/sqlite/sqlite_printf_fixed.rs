use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_printf_fixed_matches_native_bytes_and_storage_classes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/printf-fixed-cases.json"),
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
fn sqlite_printf_fixed_bounds_expansion_before_allocation() {
    for format in ["%.1000000000f", "%1000000000f", "%.600f%.600f"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: 1024,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nSELECT length(printf('{format}', 1.25, 1.25));\nSQL"
        ));
        let error = match result {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert_eq!(result.stdout, "");
                result.stderr
            }
        };
        assert!(
            error.contains("maxOutputBytes") || error.contains("maxMemoryBytes"),
            "{error}"
        );
    }
}
