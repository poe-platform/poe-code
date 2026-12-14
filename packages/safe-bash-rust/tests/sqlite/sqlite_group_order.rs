use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_group_traversal_uses_storage_types_and_collations() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/sqlite-group-order.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let mut failures = Vec::new();
    for case in cases {
        let text = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("expected string")
            };
            String::from_utf16(value).unwrap()
        };
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{}\nSQL", text("sql")))
            .unwrap();
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != text("stdout") {
            failures.push(format!(
                "{}: {result:?}, expected {:?}",
                text("name"),
                text("stdout")
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
