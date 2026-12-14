use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_mapping_slices_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/map-slice-cases.json"),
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
fn yq_mapping_slice_limit_preserves_saved_input() {
    let (mut shell, _) = Shell::with_memory_fs();
    let input = format!(
        "{{{}}}\n",
        (0..20)
            .map(|i| format!("key{i}: '{}'", "x".repeat(80)))
            .collect::<Vec<_>>()
            .join(",")
    );
    let saved = shell
        .exec_with_options(
            "cat > /data.yaml",
            ExecOptions {
                stdin: Some(input.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(saved.exit_code, 0);
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 32768,
        ..Default::default()
    });
    let result = shell
        .exec(&format!(
            "yq -i '[({}) | .[0:40]]' /data.yaml",
            ["."; 50].join(",")
        ))
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat /data.yaml").unwrap().stdout, input);
}

#[test]
fn yq_mapping_slice_tag_follows_retained_target_anchor() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq '.target = .a[0:2]'",
            ExecOptions {
                stdin: Some("a: {b: 1, c: 2}\ntarget: &saved\n  - old\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "a: {b: 1, c: 2}\ntarget: &saved !!map\n  - b\n  - 1\n"
    );
    assert!(!result.used_typescript_bridge);
}
