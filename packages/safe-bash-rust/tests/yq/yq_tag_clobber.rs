use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn yq_tag_clobber_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-tag-clobber.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for mode in ["eval", "eval-all"] {
        for item in &cases {
            let Value::Array(args) = item.get("args").unwrap() else {
                panic!("args")
            };
            let command = format!(
                "yq {mode} {}",
                args.iter()
                    .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(string(item.get("input").unwrap())),
                        ..Default::default()
                    },
                )
                .unwrap();
            let expected = string(item.get("stdout").unwrap());
            let code = if let Some(Value::Number(code)) = item.get("exitCode") {
                code.to_string().parse::<i32>().unwrap()
            } else {
                0
            };
            let stderr = item.get("stderr").map(string).unwrap_or_default();
            if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
                failures.push(format!(
                    "{} on {:?}: {result:?}, expected {expected:?}",
                    command,
                    string(item.get("input").unwrap())
                ));
            }
            assert!(!result.used_typescript_bridge);
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_rejects_yq_tag_clobber_assignment() {
    let (mut shell, _) = Shell::with_memory_fs();
    for expression in [". =c false", ".a =c false", ".[0] =c false"] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_ne!(result.exit_code, 0, "{expression}");
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_tag_clobber_saved_files_drop_the_original_tag() {
    for (input, expression, expected) in [
        ("a: !custom old\n", ".a =c false", "a: false\n"),
        ("- !custom old\n", ".[0] =c false", "- false\n"),
        ("!custom old\n", ". =c false", "false\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.yml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq -i '{expression}' /input.yml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.yml",
                &Default::default()
            ))
            .unwrap(),
            expected.as_bytes()
        );
    }
}
