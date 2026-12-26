use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn regex_edges_match_recorded_jq_1_8_2() {
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/jq-regex-edges.json")).unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for case in cases.as_array().unwrap() {
        let command = case[1].as_str().unwrap();
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        let actual = serde_json::json!([result.exit_code, result.stdout, result.stderr]);
        if actual != case[2] {
            failures.push(format!(
                "{command}\nexpected: {}\nactual: {actual}",
                case[2]
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
