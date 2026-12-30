use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded with Mike Farah yq 4.53.3 and 4.54.3; no reference binary is needed.
#[test]
fn entry_conversion_preserves_alias_targets_and_yaml_presentation() {
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/yq-entry-aliases.json")).unwrap();
    let mut failures = Vec::new();
    for case in cases.as_array().unwrap() {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input.yml",
            case["stdin"].as_str().unwrap().as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let args = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| {
                let arg = arg.as_str().unwrap();
                let arg = if arg == "input.yml" {
                    "/input.yml"
                } else {
                    arg
                };
                format!("'{}'", arg.replace('\'', "'\\''"))
            })
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell.exec(&format!("yq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        let expected = &case["expected"];
        let warning = expected["stderr"].as_str().unwrap();
        // Native warning timestamps and Rust's warning prefix differ.
        let stderr_matches = if warning.is_empty() {
            result.stderr.is_empty()
        } else {
            result.stderr.lines().count() == 1 && result.stderr.contains(warning)
        };
        let file = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/input.yml",
            &Default::default(),
        ))
        .unwrap();
        if result.exit_code as i64 != expected["exitCode"].as_i64().unwrap()
            || result.stdout != expected["stdout"].as_str().unwrap()
            || !stderr_matches
            || file != expected["file"].as_str().unwrap().as_bytes()
        {
            failures.push(format!("{}: {result:?}; expected {expected}", case["name"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
