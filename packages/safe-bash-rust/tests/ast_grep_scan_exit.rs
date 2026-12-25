use mcp_protocol_rust::json::{Value, parse};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(source: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.ts",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Exit codes and stderr recorded against ast-grep 0.45.3. No reference CLI runs here.
const ONE_ERROR: &str = "Error: 1 error(s) found in code.\nHelp: Scan succeeded and found error level diagnostics in the codebase.\n\n";
const ERROR_RULE: &str = r#"{"id":"call","language":"TypeScript","severity":"error","rule":{"pattern":"f($X)"},"message":"avoid $X","note":"use g instead\nsecond line"}"#;

#[test]
fn scan_json_preserves_rule_notes() {
    // Note metadata recorded from ast-grep 0.45.3; absent notes serialize as null.
    for (note, expected) in [
        (
            r#", "note":"Prefer a safe wrapper.""#,
            r#""Prefer a safe wrapper.""#,
        ),
        ("", "null"),
        (r#", "note":null"#, "null"),
        (r#", "note":"""#, r#""""#),
        (
            r#", "note":"Keep $X\nUse \"安全\" wrappers.""#,
            r#""Keep $X\nUse \"安全\" wrappers.""#,
        ),
    ] {
        for mode in ["compact", "pretty", "stream"] {
            let mut sh = shell("f(a);\n");
            let result = sh.exec(&format!(
                "ast-grep scan --inline-rules '{{\"id\":\"call\",\"language\":\"TypeScript\",\"message\":\"avoid $X\",\"severity\":\"warning\",\"rule\":{{\"pattern\":\"f($X)\"}}{note}}}' --json={mode} input.ts"
            )).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
            let parsed = parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let record = if mode == "stream" {
                &parsed
            } else {
                let Value::Array(records) = &parsed else {
                    panic!("{parsed:?}")
                };
                assert_eq!(records.len(), 1);
                &records[0]
            };
            assert_eq!(
                record.get("note"),
                Some(&parse(expected.as_bytes(), Default::default()).unwrap()),
                "{note:?} {mode}: {result:?}"
            );
            assert_eq!(sh.exec("cat input.ts").unwrap().stdout, "f(a);\n");
        }
    }
}

#[test]
fn run_json_omits_scan_note_metadata() {
    let result = shell("f(a);\n")
        .exec("sg run -p 'f($X)' --json=compact input.ts")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    let Value::Array(records) = parse(result.stdout.as_bytes(), Default::default()).unwrap() else {
        panic!("{result:?}")
    };
    assert_eq!(records.len(), 1);
    assert!(records[0].get("note").is_none());
}

#[test]
fn scan_severity_controls_status_in_every_output_mode() {
    let source = "// before\nf(a);\n// after\n";
    for severity in ["error", "warning", "info", "hint"] {
        for output in ["", "--json=compact", "--json=pretty", "--json=stream"] {
            let mut sh = shell(source);
            let rule = ERROR_RULE.replace("\"error\"", &format!("\"{severity}\""));
            let result = sh
                .exec(&format!(
                    "ast-grep scan --inline-rules '{rule}' {output} input.ts"
                ))
                .unwrap();
            let expected = if severity == "error" {
                (1, ONE_ERROR)
            } else {
                (0, "")
            };
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                expected,
                "{severity} {output}: {result:?}"
            );
            assert!(!result.stdout.is_empty());
            if output.is_empty() && severity == "error" {
                assert_eq!(
                    result.stdout,
                    "error[call]: avoid a\n  ┌─ input.ts:2:1\n  │\n2 │ f(a);\n  │ ^^^^\n  │\n  = use g instead\n    second line\n\n"
                );
            }
            assert!(!result.used_typescript_bridge);
            assert_eq!(sh.exec("cat input.ts").unwrap().stdout, source);
        }
    }
}

#[test]
fn scan_counts_errors_across_files_and_rules() {
    let mut sh = shell("f(a); f(b);\n");
    assert_eq!(sh.exec("cp input.ts second.ts").unwrap().exit_code, 0);
    let warning = ERROR_RULE.replace("\"error\"", "\"warning\"");
    let result = sh
        .exec(&format!(
            "ast-grep scan --inline-rules '{ERROR_RULE}\n---\n{warning}' --json=compact input.ts second.ts"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stderr, ONE_ERROR.replace("1 error", "4 error"));
    assert!(result.stdout.starts_with('[') && result.stdout.ends_with("]\n"));
    assert_eq!(result.stdout.matches("\"ruleId\"").count(), 8);
}

#[test]
fn clean_scan_succeeds_but_run_without_matches_fails() {
    let mut sh = shell("g(a);\n");
    let result = sh
        .exec(&format!(
            "ast-grep scan --inline-rules '{ERROR_RULE}' --json=compact input.ts"
        ))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "[]\n", "")
    );
    assert_eq!(
        sh.exec("ast-grep -p 'f($X)' input.ts").unwrap().exit_code,
        1
    );
    assert_eq!(
        sh.exec("ast-grep -p 'g($X)' input.ts").unwrap().exit_code,
        0
    );
}

#[test]
fn only_applied_file_fixes_clear_error_diagnostics() {
    let fix_rule = r#"{"id":"fixed","language":"TypeScript","severity":"error","rule":{"pattern":"f($X)"},"fix":"g($X)"}"#;
    for (update, remaining, code, stderr, source) in [
        ("", "", 1, ONE_ERROR, "f(a);\n"),
        ("-U", "", 0, "", "g(a);\n"),
        ("-U", ERROR_RULE, 1, ONE_ERROR, "g(a);\n"),
    ] {
        let mut sh = shell("f(a);\n");
        let result = sh
            .exec(&format!(
                "ast-grep scan --inline-rules '{fix_rule}\n---\n{remaining}' --json=compact {update} input.ts"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (code, stderr));
        assert!(result.stdout.contains("\"replacement\":\"g(a)\""));
        assert_eq!(sh.exec("cat input.ts").unwrap().stdout, source);
    }
    let result = shell("")
        .exec_with_options(
            &format!("sg scan --inline-rules '{fix_rule}' --stdin --json=compact"),
            ExecOptions {
                stdin: Some("f(a);\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (1, ONE_ERROR));
    assert!(result.stdout.contains("\"file\":\"STDIN\""));
    assert!(!result.used_typescript_bridge);
}

#[test]
fn execution_errors_keep_their_distinct_status() {
    let result = shell("f(a);\n")
        .exec(&format!(
            "ast-grep scan --inline-rules '{ERROR_RULE}' input.ts missing.ts"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert!(result.stderr.contains("ENOENT"));
    assert!(!result.stderr.contains("error(s) found"));
}

#[test]
fn scan_preserves_applied_summary_before_remaining_errors() {
    let fix_rule = r#"{"id":"fixed","language":"TypeScript","severity":"error","rule":{"pattern":"f($X)"},"fix":"g($X)"}"#;
    let mut sh = shell("f(a);\n");
    let result = sh
        .exec(&format!(
            "ast-grep scan --inline-rules '{fix_rule}\n---\n{ERROR_RULE}' -U input.ts"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stderr, format!("Applied 1 changes\n{ONE_ERROR}"));
    assert_eq!(sh.exec("cat input.ts").unwrap().stdout, "g(a);\n");
}
