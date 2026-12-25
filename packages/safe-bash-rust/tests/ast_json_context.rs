use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn json_context_matches_recorded_native_output() {
    // Recorded ast-grep 0.45.3 results; no reference CLI runs in tests.
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ast-grep/fixtures/native-context.json"
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let quote = |text: &str| format!("'{}'", text.replace('\'', "'\\''"));
    for case in corpus["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let source = case["source"].as_str().unwrap();
        let setup = shell
            .exec(&format!("printf %s {} > input.ts", quote(source)))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{name}: {}", setup.stderr);
        let args = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| quote(arg.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(" ");
        for mode in ["compact", "pretty", "stream"] {
            let result = shell
                .exec(&format!(
                    "ast-grep -p 'f($X)' --json={mode} {args} input.ts"
                ))
                .unwrap();
            assert!(!result.used_typescript_bridge, "{name}: {mode}");
            assert_eq!(result.exit_code, 0, "{name}: {mode}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{name}: {mode}");
            let rows: Vec<serde_json::Value> = if mode == "stream" {
                result
                    .stdout
                    .lines()
                    .map(|line| serde_json::from_str(line).unwrap())
                    .collect()
            } else {
                serde_json::from_str(&result.stdout).unwrap()
            };
            let actual: Vec<_> = rows
                .iter()
                .map(|row| {
                    serde_json::json!({
                        "text": row["text"], "range": row["range"], "lines": row["lines"]
                    })
                })
                .collect();
            assert_eq!(serde_json::json!(actual), case["matches"], "{name}: {mode}");
        }
        assert_eq!(shell.exec("cat input.ts").unwrap().stdout, source, "{name}");
    }
}

#[test]
fn json_context_is_shared_by_sg_and_preserves_the_match_range() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf 'before();\nf(a);\nafter();\n' | sg -l ts -p 'f($X)' --stdin --json=compact -C 1")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    let rows: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
    assert_eq!(rows[0]["lines"], "before();\nf(a);\nafter();");
    assert_eq!(rows[0]["text"], "f(a)");
    assert_eq!(
        rows[0]["range"],
        serde_json::json!({
            "byteOffset": {"start": 10, "end": 14},
            "start": {"line": 1, "column": 0},
            "end": {"line": 1, "column": 4}
        })
    );
    assert_eq!(
        rows[0]["charCount"],
        serde_json::json!({"leading": 10, "trailing": 10})
    );
}

#[test]
fn json_context_counts_toward_the_output_limit_across_matches() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("printf '// 😀 café\nf(a);\n// middle\nf(b);\n// 終\n' > input.ts")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
    let command = "ast-grep -p 'f($X)' --json=stream -C 1 input.ts";
    let accepted = shell.exec(command).unwrap();
    assert!(!accepted.used_typescript_bridge);
    assert_eq!(accepted.exit_code, 0, "{}", accepted.stderr);
    assert_eq!(accepted.stderr, "");
    assert_eq!(accepted.stdout.lines().count(), 2);

    shell.set_limits(ShellLimits {
        max_output_bytes: accepted.stdout.len(),
        ..Default::default()
    });
    assert_eq!(shell.exec(command).unwrap().stdout, accepted.stdout);
    shell.set_limits(ShellLimits {
        max_output_bytes: accepted.stdout.len() - 1,
        ..Default::default()
    });
    let rejected = shell.exec(command).unwrap();
    assert_eq!(rejected.exit_code, 2);
    assert_eq!(rejected.stderr, "ast-grep: output byte limit exceeded\n");
    assert_eq!(
        rejected.stdout,
        accepted.stdout.lines().next().unwrap().to_owned() + "\n"
    );
}
