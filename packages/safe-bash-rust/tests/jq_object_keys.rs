use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn constant_object_keys_fail_before_execution() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded with jq 1.8.2; shared with the independent TypeScript compiler.
    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-query-engine/src/object-keys-cases.json"
    ))
    .unwrap();
    for case in cases.as_array().unwrap() {
        let filter = case["filter"].as_str().unwrap();
        for input in ["", " /missing-input"] {
            let result = shell.exec(&format!("jq -nc '{filter}'{input}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.exit_code,
                case["exitCode"].as_i64().unwrap() as i32,
                "{filter}: {result:?}"
            );
            assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{filter}");
            assert_eq!(result.stderr, case["stderr"].as_str().unwrap(), "{filter}");
        }
    }
}

#[test]
fn dynamic_object_keys_keep_runtime_semantics() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (filter, stdout) in [
        (r#"{("key"):1}"#, "{\"key\":1}\n"),
        (r#""key" | {(.):1}"#, "{\"key\":1}\n"),
        (r#"{key:"name"} | {(.key):1}"#, "{\"name\":1}\n"),
        (r#""key" as $key | {($key):1}"#, "{\"key\":1}\n"),
        ("{(0 | tostring):1}", "{\"0\":1}\n"),
    ] {
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{filter}"
        );
    }
    let result = shell.exec("jq -nc '0 | {(.):1}'").unwrap();
    assert_eq!(result.exit_code, 5);
}
