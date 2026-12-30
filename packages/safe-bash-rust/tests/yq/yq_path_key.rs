use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_path_key_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/path-key-cases.json"),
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
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command,
                string(item.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_path_results_remain_bounded() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 32768,
        ..Default::default()
    });
    let row = format!("[{}]", ["1"; 20].join(","));
    let result = shell
        .exec_with_options(
            "yq '[.[][] | path]'",
            ExecOptions {
                stdin: Some(format!("[{}]", vec![row; 20].join(","))),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_key_paths_preserve_nested_ancestry() {
    for (key, direct, derived) in [
        ("FALSE", r#""FALSE""#, r#""FALSE""#),
        ("~", r#""~""#, r#""~""#),
        ("!!null \"null\"", r#""null""#, r#""null""#),
        ("1.50", r#""1.50""#, r#""1.50""#),
        ("1e2", r#""1e2""#, r#""1e2""#),
        ("1", r#""1""#, "1"),
        ("0x10", r#""0x10""#, "16"),
        ("\"true\"", r#""true""#, r#""true""#),
    ] {
        for (input, selection, ancestry) in [
            (format!("{key}: leaf\n"), ".[]", ""),
            (
                format!("outer:\n  {key}: leaf\n"),
                ".outer[]",
                r#""outer","#,
            ),
            (
                format!("outer:\n  - {{{key}: leaf}}\n"),
                ".outer[0][]",
                r#""outer",0,"#,
            ),
        ] {
            for (route, component) in [
                ("path", direct),
                ("path | path", derived),
                ("is_key | path", derived),
                ("iskey | path", derived),
            ] {
                let command = format!("yq -ojson -I0 '{selection} | key | {route}'");
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &command,
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert!(!result.used_typescript_bridge, "{command}");
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stderr, "", "{command}");
                assert_eq!(
                    result.stdout,
                    format!("[{ancestry}{component}]\n"),
                    "{command} on {input:?}",
                );
            }
        }
    }
}
