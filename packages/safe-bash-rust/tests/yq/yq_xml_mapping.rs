use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xml_mapping_retains_content_segments_instructions_and_empty_values() {
    // Recorded published yq XML mapping; no external reference process runs here.
    let cases: Vec<(String, i32, String, String)> = serde_json::from_str(include_str!(
        "../fixtures/yq-xml-mapping.json"
    )).unwrap();
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions {
        mode: BackendMode::NativeOnly, ..Default::default()
    });
    let mut failures = Vec::new();
    for (input, status, output, error) in cases {
        let result = shell.exec_with_options("yq -p xml -o json -I 0 .", ExecOptions {
            stdin: Some(input.clone()), ..Default::default()
        }).unwrap();
        if (result.exit_code, result.stdout.as_str(), result.stderr.as_str())
            != (status, output.as_str(), error.as_str())
        {
            failures.push(format!("{input:?}: {result:?}; expected {status} {output:?} {error:?}"));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
