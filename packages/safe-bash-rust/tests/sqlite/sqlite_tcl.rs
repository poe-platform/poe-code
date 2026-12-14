use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_tcl_native_fixtures() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/tcl-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for (index, case) in cases.iter().enumerate() {
        let text = |value: &Value| {
            let Value::String(value) = value else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let args = args
            .iter()
            .map(|arg| format!("'{}'", text(arg).replace('\'', "'\"'\"'")))
            .collect::<Vec<_>>()
            .join(" ");
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 {args} <<'SQL'\n{}\nSQL",
                text(case.get("input").unwrap())
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "fixture {index}: {result:?}");
        assert_eq!(
            result.stderr,
            text(case.get("stderr").unwrap()),
            "fixture {index}"
        );
        assert_eq!(
            result.stdout,
            text(case.get("stdout").unwrap()),
            "fixture {index}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_tcl_output_limit_counts_escaped_bytes() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 6,
        ..Default::default()
    });
    let result = shell.exec("sqlite3 -cmd '.mode tcl' :memory: \"SELECT x'ff';\"");
    let error = match result {
        Ok(result) => {
            assert_ne!(result.exit_code, 0, "{result:?}");
            result.stderr
        }
        Err(error) => error,
    };
    assert!(error.contains("maxOutputBytes"), "{error}");
}
