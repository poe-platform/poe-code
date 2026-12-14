use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_printf_radix_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/printf-radix-cases.json"),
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
fn sqlite_printf_radix_checks_padding_before_allocating() {
    for format in [
        "%999999999999999999999x",
        "%.999999999999999999999o",
        "%#032X",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: 32,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            "sqlite3 :memory: \"SELECT printf('{format}',255);\""
        ));
        let error = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.is_empty(), "{result:?}");
                result.stderr
            }
            Err(error) => error,
        };
        assert!(
            error.contains("maxOutputBytes") || error.contains("maxMemoryBytes"),
            "{error}"
        );
    }
}
