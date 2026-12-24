use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn json_character_counts_match_recorded_native_output() {
    // Recorded ast-grep 0.45.3 output; compare every field without a reference CLI.
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ast-grep/fixtures/native-output.json"
    ))
    .unwrap();
    for name in ["json no captures", "json unicode context"] {
        let case = corpus["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == name)
            .unwrap();
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let source = case["source"].as_str().unwrap();
        let quote = |text: &str| format!("'{}'", text.replace('\'', "'\\''"));
        let setup = shell
            .exec(&format!("printf %s {} > input.ts", quote(source)))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let args = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| quote(arg.as_str().unwrap()))
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell.exec(&format!("ast-grep {args} input.ts")).unwrap();
        assert!(!result.used_typescript_bridge, "{name}");
        assert_eq!(
            result.exit_code,
            case["exitCode"].as_i64().unwrap() as i32,
            "{name}"
        );
        assert_eq!(result.stderr, case["stderr"].as_str().unwrap(), "{name}");
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{name}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.ts",
                &Default::default()
            ))
            .unwrap(),
            case["updated"].as_str().unwrap().as_bytes(),
            "{name}"
        );
    }
}

#[test]
fn json_character_counts_use_unicode_scalars_around_multiline_matches() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(
            "printf %s '/*é😀*/ f(\n  a\n); /*é😀*/\n' | sg -l ts -p 'f(a)' --stdin --json=stream",
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
        serde_json::json!({
            "text": "f(\n  a\n)",
            "range": {
                "byteOffset": {"start": 11, "end": 19},
                "start": {"line": 0, "column": 7},
                "end": {"line": 2, "column": 1}
            },
            "file": "STDIN",
            "lines": "/*é😀*/ f(\n  a\n); /*é😀*/",
            "charCount": {"leading": 7, "trailing": 8},
            "language": "TypeScript"
        })
    );
}
