use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn yq_toml_table_spacing() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/toml-table-spacing-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    for case in cases {
        let (mut shell, _) = Shell::with_memory_fs();
        let input = string(case.get("input").unwrap());
        let result = shell
            .exec(&format!("yq -o=toml . <<'YAML'\n{input}YAML"))
            .unwrap();
        let name = string(case.get("name").unwrap());
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert_eq!(result.stdout, string(case.get("stdout").unwrap()), "{name}");
        assert_eq!(result.stderr, "", "{name}");
        assert!(!result.used_typescript_bridge, "{name}");
    }
}
