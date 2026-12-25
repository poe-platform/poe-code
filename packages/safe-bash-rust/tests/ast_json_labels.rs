use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::json;
use std::sync::Arc;

#[test]
fn scan_json_primary_labels_cover_the_matched_span() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let rule = json!({
        "id": "call", "language": "TypeScript", "severity": "warning",
        "message": "avoid $X", "note": "Prefer a safe wrapper.",
        "rule": {"pattern": "f($X)"}
    });
    for (source, expected) in [
        // Primary label recorded from ast-grep 0.45.3; no reference CLI runs here.
        (
            "f(a);\n",
            json!([{
                "text": "f(a)",
                "range": {"byteOffset": {"start": 0, "end": 4},
                          "start": {"line": 0, "column": 0},
                          "end": {"line": 0, "column": 4}},
                "style": "primary"
            }]),
        ),
        // Byte offsets and character columns differ after multibyte text.
        (
            "/*é😀*/ f(\n  \"é😀\"\n);\n",
            json!([{
                "text": "f(\n  \"é😀\"\n)",
                "range": {"byteOffset": {"start": 11, "end": 26},
                          "start": {"line": 0, "column": 7},
                          "end": {"line": 2, "column": 1}},
                "style": "primary"
            }]),
        ),
    ] {
        assert_eq!(
            shell
                .exec(&format!("printf %s '{source}' > input.ts"))
                .unwrap()
                .exit_code,
            0
        );
        for format in ["compact", "pretty", "stream"] {
            let result = shell
                .exec(&format!(
                    "ast-grep scan --inline-rules '{rule}' --json={format} input.ts"
                ))
                .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stderr, "");
            let output: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
            let record = if format == "stream" {
                &output
            } else {
                &output[0]
            };
            assert_eq!(record["labels"], expected, "{format}: {source}");
        }
        assert_eq!(shell.exec("cat input.ts").unwrap().stdout, source);
    }
}

#[test]
fn run_json_has_no_diagnostic_labels_and_secondary_labels_remain_unsupported() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf 'f(a);' | sg -p 'f($X)' -l ts --stdin --json=compact")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let output: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
    assert!(output[0].get("labels").is_none());

    let rule = json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "labels": {"X": {"style": "secondary", "message": "argument"}}
    });
    let result = shell
        .exec(&format!(
            "printf 'f(a);' | sg scan --inline-rules '{rule}' --stdin --json=compact"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert!(
        result.stderr.contains("unsupported rule field: labels"),
        "{}",
        result.stderr
    );
}

#[test]
fn scan_json_label_bytes_count_toward_the_output_limit_before_rewriting() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell.exec("printf 'f(a);' > input.ts").unwrap().exit_code,
        0
    );
    let rule = json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "fix": "g($X)"
    });
    let command = format!("sg scan --inline-rules '{rule}' --json=compact input.ts");
    let complete = shell.exec(&command).unwrap();
    assert_eq!(complete.exit_code, 0, "{}", complete.stderr);
    let output: serde_json::Value = serde_json::from_str(&complete.stdout).unwrap();
    assert!(output[0]["labels"].is_array());
    let label_bytes = output[0]["labels"].to_string().len();
    shell.set_limits(ShellLimits {
        max_output_bytes: complete.stdout.len() - label_bytes,
        ..Default::default()
    });
    match shell.exec(&format!("{command} -U")) {
        Ok(result) => {
            assert_eq!(result.exit_code, 2);
            assert!(
                result.stderr.contains("output byte limit exceeded"),
                "{}",
                result.stderr
            );
        }
        Err(error) => assert!(error.contains("maxOutputBytes"), "{error}"),
    }
    assert_eq!(shell.exec("cat input.ts").unwrap().stdout, "f(a);");
}
