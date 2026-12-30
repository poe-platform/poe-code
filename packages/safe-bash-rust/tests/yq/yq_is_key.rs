use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
struct Case {
    state: String,
    input: String,
    expression: String,
    stdout: String,
    #[serde(default)]
    stderr: String,
    #[serde(default)]
    exit_code: i32,
}

#[test]
fn is_key_matches_recorded_native_queries() {
    // Mike Farah yq 4.53.3 recordings. No external executable runs in tests.
    let mut cases: Vec<Case> =
        serde_json::from_str(include_str!("../fixtures/yq-is-key.json")).unwrap();
    // Includes null-key arithmetic recordings from yq 4.53.3.
    cases.extend(
        serde_json::from_str::<Vec<Case>>(include_str!("../fixtures/yq-null-key-addition.json"))
            .unwrap(),
    );
    // Key spelling and derived paths recorded with yq 4.53.3 and 4.54.3.
    cases.extend(
        serde_json::from_str::<Vec<Case>>(include_str!("../fixtures/yq-key-path-spelling.json"))
            .unwrap(),
    );
    let mut failures = Vec::new();
    for redirected in [false, true] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for case in &cases {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                case.input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let command = format!(
                "yq -ojson -I0 '{}'{}",
                case.expression.replace('\'', "'\\''"),
                if redirected { " < /input" } else { "" },
            );
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: (!redirected).then(|| case.input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/input", &Default::default()))
                    .unwrap(),
                case.input.as_bytes(),
                "{command}",
            );
            if (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str(),
            ) != (case.exit_code, case.stdout.as_str(), case.stderr.as_str())
            {
                failures.push(format!(
                    "{}: {command}: {result:?}, expected {:?}",
                    case.state, case.stdout
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn is_key_aliases_preserve_candidate_provenance() {
    for operator in ["is_key", "iskey"] {
        for (expression, expected) in [
            (".a | key | OP", "true\n"),
            (".a[0] | key | OP", "true\n"),
            (r#"["cat"] | .[0] | key | OP"#, "false\n"),
            (r#"{"a": 1} | .a | key | OP"#, "true\n"),
            (r#"{"key": "a"} | .key | OP"#, "false\n"),
            (r#""a" | OP"#, "false\n"),
            (".a | key | OP | OP", "false\n"),
            ("[... | select(OP) | path]", "[[\"a\"]]\n"),
            (".a | key | OP | path", "[\"a\"]\n"),
            (".a[0] | key | OP | path", "[\"a\",0]\n"),
            (r#"["cat"] | .[0] | key | OP | path"#, "[]\n"),
            (".a | key | OP | key | OP", "true\n"),
            (".a[0] | key | OP | key | OP", "true\n"),
            (r#"["cat"] | .[0] | key | OP | key"#, ""),
            (
                "[... | OP | path]",
                "[[],[\"a\"],[\"a\"],[\"a\",0],[\"a\",1]]\n",
            ),
            (r#".a | key | "new" | OP"#, "false\n"),
            (".a | key | OP | tag", "\"!!bool\"\n"),
            (".a | key | OP | style", "\"\"\n"),
        ] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let mut shell = Shell::new(
                fs,
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let expression = expression.replace("OP", operator);
            let result = shell
                .exec_with_options(
                    &format!("yq -ojson -I0 '{expression}'"),
                    ExecOptions {
                        stdin: Some("a: [cat, dog]\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge, "{expression}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{expression}",
            );
        }
    }
}
