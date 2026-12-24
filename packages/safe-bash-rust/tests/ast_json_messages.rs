use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn json_scan_expands_the_recorded_native_message_without_changing_source() {
    // Recorded ast-grep 0.45.3 output; no reference CLI runs in tests.
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ast-grep/fixtures/native-output.json"
    ))
    .unwrap();
    let case = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["name"] == "json scan")
        .unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let quote = |text: &str| format!("'{}'", text.replace('\'', "'\\''"));
    let source = case["source"].as_str().unwrap();
    assert_eq!(
        shell
            .exec(&format!("printf %s {} > input.ts", quote(source)))
            .unwrap()
            .exit_code,
        0
    );
    let args = case["args"]
        .as_array()
        .unwrap()
        .iter()
        .map(|arg| quote(arg.as_str().unwrap()))
        .collect::<Vec<_>>()
        .join(" ");
    let result = shell.exec(&format!("ast-grep {args} input.ts")).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, case["exitCode"].as_i64().unwrap() as i32);
    assert_eq!(result.stderr, case["stderr"].as_str().unwrap());
    let actual: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
    let expected: serde_json::Value =
        serde_json::from_str(case["stdout"].as_str().unwrap()).unwrap();
    assert_eq!(actual[0]["message"], expected[0]["message"]);
    for field in ["text", "range", "metaVariables"] {
        assert_eq!(actual[0][field], expected[0][field], "{field}");
    }
    assert_eq!(shell.exec("cat input.ts").unwrap().stdout, source);
}

#[test]
fn json_messages_expand_each_match_and_preserve_missing_capture_semantics() {
    let (mut shell, _) = Shell::with_memory_fs();
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "severity": "warning",
        "rule": {"pattern": "f($X, $$$ARGS)"},
        "message": "Use $X with $$$ARGS; $MISSING; $$X; $X/$X; $lower; é😀"
    });
    for format in ["compact", "pretty", "stream"] {
        let result = shell.exec(&format!(
            "printf %s 'f(a, b, c); f(d);' | sg scan --inline-rules '{rule}' --stdin --json={format}"
        )).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        let rows: Vec<serde_json::Value> = if format == "stream" {
            result
                .stdout
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect()
        } else {
            serde_json::from_str(&result.stdout).unwrap()
        };
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["message"], "Use a with b, c; ; a; a/a; $lower; é😀");
        assert_eq!(rows[1]["message"], "Use d with ; ; d; d/d; $lower; é😀");
    }
}

#[test]
fn expanded_json_messages_respect_output_limits_before_applying_fixes() {
    let (mut shell, _) = Shell::with_memory_fs();
    let source = format!("f({});", "a".repeat(64));
    assert_eq!(
        shell
            .exec(&format!("printf %s '{source}' > input.ts"))
            .unwrap()
            .exit_code,
        0
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 1024,
        ..Default::default()
    });
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "message": "$X".repeat(32), "fix": "g($X)"
    });
    let result = shell.exec(&format!(
        "sg scan --inline-rules '{rule}' --json=compact -U input.ts"
    ));
    match result {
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
    assert_eq!(shell.exec("cat input.ts").unwrap().stdout, source);
}
