use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn scan_diagnostics_match_recorded_native_output() {
    // Recorded ast-grep 0.45.3 output; no reference CLI runs in tests.
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ast-grep/fixtures/native-output.json"
    ))
    .unwrap();
    for case in corpus["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        if !matches!(
            name,
            "plain search"
                | "scan warning"
                | "scan hint"
                | "scan info"
                | "scan error"
                | "scan unicode"
                | "scan multiline"
                | "scan indented multiline"
                | "scan tabs"
                | "scan long multiline"
                | "scan multiline context"
        ) {
            continue;
        }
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
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{name}");
        assert_eq!(result.stderr, case["stderr"].as_str().unwrap(), "{name}");
        assert_eq!(
            result.exit_code,
            case["exitCode"].as_i64().unwrap() as i32,
            "{name}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.ts",
                &Default::default()
            ))
            .unwrap(),
            source.as_bytes(),
            "{name}"
        );
    }
}

#[test]
fn scan_stdin_expands_captures_and_keeps_notes_literal() {
    let (mut shell, _) = Shell::with_memory_fs();
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X, $$$ARGS)"},
        "message": "Use $X with $$$ARGS; $MISSING; $$X",
        "note": "Keep $X literal\nsecond line"
    });
    let result = shell
        .exec(&format!(
            "printf %s 'f(a, b, c);' | sg scan --inline-rules '{rule}' --stdin"
        ))
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "help[call]: Use a with b, c; ; a\n  ┌─ STDIN:1:1\n  │\n1 │ f(a, b, c);\n  │ ^^^^^^^^^^\n  │\n  = Keep $X literal\n    second line\n\n"
    );
}

#[test]
fn scan_reports_each_match_and_bounds_diagnostic_output() {
    let (mut shell, _) = Shell::with_memory_fs();
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "message": "avoid $X", "severity": "warning", "note": null
    });
    let command =
        format!("printf %s 'f(a); f(b);' | ast-grep scan --inline-rules '{rule}' --stdin");
    let result = shell.exec(&command).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "warning[call]: avoid a\n  ┌─ STDIN:1:1\n  │\n1 │ f(a); f(b);\n  │ ^^^^\n\nwarning[call]: avoid b\n  ┌─ STDIN:1:7\n  │\n1 │ f(a); f(b);\n  │       ^^^^\n\n"
    );

    shell.set_limits(ShellLimits {
        max_output_bytes: result.stdout.len() - 1,
        ..Default::default()
    });
    assert!(shell.exec(&command).unwrap_err().contains("maxOutputBytes"));
}

#[test]
fn invalid_notes_are_rejected_before_applying_fixes() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf %s 'f(a);' > input.ts")
            .unwrap()
            .exit_code,
        0
    );
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "fix": "g($X)", "note": ["invalid"]
    });
    let result = shell
        .exec(&format!(
            "ast-grep scan --inline-rules '{rule}' -U input.ts"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stderr, "ast-grep: invalid note\n");
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat input.ts").unwrap().stdout, "f(a);");
}

#[test]
fn clean_scans_succeed_and_run_keeps_its_no_match_status() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf %s 'g(a);' > input.ts")
            .unwrap()
            .exit_code,
        0
    );
    let rule = serde_json::json!({
        "id": "call", "language": "TypeScript", "rule": {"pattern": "f($X)"},
        "severity": "error"
    });
    for (args, status) in [
        (format!("scan --inline-rules '{rule}'"), 0),
        ("run -p 'f($X)'".into(), 1),
    ] {
        let result = shell.exec(&format!("ast-grep {args} input.ts")).unwrap();
        assert_eq!(result.exit_code, status);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}
