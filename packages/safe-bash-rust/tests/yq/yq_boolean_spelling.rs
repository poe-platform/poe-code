use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn yq_boolean_spelling_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-boolean-spelling.json"),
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
fn jq_interpolation_preserves_streams_and_formatting() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (expression, expected) in [
        (r#""value=\(true)""#, "\"value=true\"\n"),
        (r#""value=\(1, 2)""#, "\"value=1\"\n\"value=2\"\n"),
        (r#""value=\(empty)""#, ""),
        (r#""value=\([true,false])""#, "\"value=[true,false]\"\n"),
        (r#"@uri "value=\("a b")""#, "\"value=a%20b\"\n"),
    ] {
        let result = shell.exec(&format!("jq -nc '{expression}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
    }
}

#[test]
fn boolean_spelling_preserves_semantics_and_presentation() {
    for spelling in ["TRUE", "True", "true", "FALSE", "False", "false"] {
        let boolean = spelling.to_ascii_lowercase();
        for tag in ["", "!!bool ", "!<tag:yaml.org,2002:bool> "] {
            let input = format!("a: {tag}{spelling}\n");
            for (expression, expected) in [
                ("[.a, (.a | tag)]", format!("[{boolean},\"!!bool\"]\n")),
                (
                    "[.a + \"!\", \"!\" + .a]",
                    format!("[\"{spelling}!\",\"!{spelling}\"]\n"),
                ),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("yq -ojson -I0 '{expression}'"),
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, expected.as_str(), ""),
                    "{input:?} {expression}"
                );
                assert!(!result.used_typescript_bridge);
            }
            for expression in ["[.a + null]", ".a += null", "[.a + true]", "[.a + 1]"] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("yq -ojson -I0 '{expression}'"),
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let right = if expression.contains("null") {
                    "null"
                } else if expression.contains("true") {
                    "bool"
                } else {
                    "int"
                };
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (
                        1,
                        "",
                        format!("Error: !!bool cannot be added to !!{right}\n").as_str()
                    ),
                    "{input:?} {expression}"
                );
            }
        }
        for value in [
            format!("!!str {spelling}"),
            format!("!<tag:yaml.org,2002:str> {spelling}"),
            format!("\"{spelling}\""),
            format!("'{spelling}'"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    "yq -ojson -I0 '[.a + null]'",
                    ExecOptions {
                        stdin: Some(format!("a: {value}\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, format!("[\"{spelling}\"]\n").as_str(), "")
            );
        }
        for (command, expected) in [
            ("yq -0 '.a'", format!("{spelling}\0")),
            ("yq '.a = false'", "a: false\n".to_owned()),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(format!("a: {spelling}\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected.as_str(), ""),
                "{command} {spelling}"
            );
        }
        for input in [
            format!("a: {spelling}\n"),
            format!("{spelling}\n"),
            format!("- {spelling}\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    "yq '.'",
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.stdout, input);
        }
    }
}
