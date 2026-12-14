use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_named_regex_matches_native() {
    let Value::Array(mut cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/named-regex-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let arguments = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/regex-argument-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(argument_cases) = arguments.get("cases").unwrap() else {
        panic!("cases")
    };
    cases.extend(argument_cases.clone());
    let classes = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/character-class-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(class_cases) = classes.get("cases").unwrap() else {
        panic!("class cases")
    };
    cases.extend(class_cases.clone());
    let syntax = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/regex-syntax-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(syntax_cases) = syntax.get("cases").unwrap() else {
        panic!("cases")
    };
    cases.extend(syntax_cases.clone());
    let tests = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/test-regex-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(test_cases) = tests.get("cases").unwrap() else {
        panic!("test cases")
    };
    cases.extend(test_cases.clone());
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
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
        if result.exit_code != code
            || (if code == 0 || item.get("stderr").is_some() {
                result.stderr != stderr
            } else {
                !result.stderr.starts_with("Error: ")
            })
            || result.stdout != expected
        {
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_named_regex_bounds_search_and_output() {
    for (input, expression, steps, memory, message) in [
        (
            "a".repeat(20),
            r#"test("(?P<x>a+)+b")"#,
            1000,
            100_000,
            "maxSteps",
        ),
        (
            "a".repeat(1000),
            r#"test("a")"#,
            100_000,
            4096,
            "maxMemoryBytes",
        ),
        (
            "a".repeat(100),
            "match(\"(?P<x>a)\"; \"g\")",
            100,
            100_000,
            "maxSteps",
        ),
        (
            "a".repeat(20),
            "[match(\"(?P<x>a)\"; \"g\")]",
            100_000,
            4096,
            "maxMemoryBytes",
        ),
        (
            "a".repeat(20),
            "match(\"(?P<x>a+)+b\")",
            10_000,
            100_000,
            "maxSteps",
        ),
        (
            "é".repeat(100),
            r#"match("[\\pL]"; "g")"#,
            100,
            100_000,
            "maxSteps",
        ),
        (
            "é".repeat(20),
            r#"[match("\\pL"; "g")]"#,
            100_000,
            4096,
            "maxMemoryBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_loop_iterations: steps,
            max_memory_bytes: memory,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                &format!("yq '{}'", expression),
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(message), "{result:?}");
        assert!(result.stdout.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_named_regex_keeps_its_syntax_and_offsets() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (pattern, expected) in [("a(?=a)", "a"), ("(?<=a)a", "a"), (r"(a)\\1", "aa")] {
        let result = shell
            .exec(&format!(r#"jq -nc '"aa" | match("{pattern}") | .string'"#))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("\"{expected}\"\n"));
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }

    for function in ["match", "capture", "test"] {
        for argument in ["{}", "12", "null"] {
            let result = shell
                .exec(&format!(
                    "jq -nc '\"abc{{}}12null\" | {function}({argument})'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 5, "{result:?}");
            assert!(result.stdout.is_empty(), "{result:?}");
            assert!(result.stderr.contains("string"), "{result:?}");
        }
    }
    let result = shell.exec(r#"jq -nc '"é😀" | match("(?<x>😀)")'"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "{\"offset\":1,\"length\":1,\"string\":\"😀\",\"captures\":[{\"offset\":1,\"length\":1,\"string\":\"😀\",\"name\":\"x\"}]}\n"
    );
    let result = shell.exec(r#"jq -nc '"a" | capture("(?P<x>a)")'"#).unwrap();
    assert_eq!(result.exit_code, 5);
    assert!(
        result
            .stderr
            .contains("Regex failure: unsupported jq regular expression group"),
        "{result:?}"
    );
}
