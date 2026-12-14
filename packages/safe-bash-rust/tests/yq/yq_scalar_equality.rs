use safe_bash_rust::{ExecOptions, Shell};

// Expected output from Mike yq 4.54.3.
#[test]
fn scalar_equality_matches_native_spellings() {
    for (input, expression, expected) in [
        ("a: true\nb: \"true\"\n", ".a == .b", "true\n"),
        ("a: true\nb: \"true\"\n", ".a != .b", "false\n"),
        ("a: true\nb: \"true\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: TRUE\nb: true\n", ".a == .b", "false\n"),
        ("a: TRUE\nb: true\n", ".a != .b", "true\n"),
        ("a: TRUE\nb: true\n", ".a as $v | $v == .b", "false\n"),
        ("a: 7\nb: \"7\"\n", ".a == .b", "true\n"),
        ("a: 7\nb: \"7\"\n", ".a != .b", "false\n"),
        ("a: 7\nb: \"7\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: 0x10\nb: 16\n", ".a == .b", "false\n"),
        ("a: 0x10\nb: 16\n", ".a != .b", "true\n"),
        ("a: 0x10\nb: 16\n", ".a as $v | $v == .b", "false\n"),
        ("a: 0x10\nb: \"0x10\"\n", ".a == .b", "true\n"),
        ("a: 0x10\nb: \"0x10\"\n", ".a != .b", "false\n"),
        ("a: 0x10\nb: \"0x10\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: 007\nb: 7\n", ".a == .b", "false\n"),
        ("a: 007\nb: 7\n", ".a != .b", "true\n"),
        ("a: 007\nb: 7\n", ".a as $v | $v == .b", "false\n"),
        ("a: 007\nb: \"007\"\n", ".a == .b", "true\n"),
        ("a: 007\nb: \"007\"\n", ".a != .b", "false\n"),
        ("a: 007\nb: \"007\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: 0o10\nb: 8\n", ".a == .b", "false\n"),
        ("a: 0o10\nb: 8\n", ".a != .b", "true\n"),
        ("a: 0o10\nb: 8\n", ".a as $v | $v == .b", "false\n"),
        ("a: 1.0\nb: 1\n", ".a == .b", "false\n"),
        ("a: 1.0\nb: 1\n", ".a != .b", "true\n"),
        ("a: 1.0\nb: 1\n", ".a as $v | $v == .b", "false\n"),
        ("a: 1e2\nb: 100\n", ".a == .b", "false\n"),
        ("a: 1e2\nb: 100\n", ".a != .b", "true\n"),
        ("a: 1e2\nb: 100\n", ".a as $v | $v == .b", "false\n"),
        ("a: !!int \"7\"\nb: \"7\"\n", ".a == .b", "true\n"),
        ("a: !!int \"7\"\nb: \"7\"\n", ".a != .b", "false\n"),
        (
            "a: !!int \"7\"\nb: \"7\"\n",
            ".a as $v | $v == .b",
            "true\n",
        ),
        ("a: !!str 7\nb: 7\n", ".a == .b", "true\n"),
        ("a: !!str 7\nb: 7\n", ".a != .b", "false\n"),
        ("a: !!str 7\nb: 7\n", ".a as $v | $v == .b", "true\n"),
        ("a: !custom 7\nb: 7\n", ".a == .b", "true\n"),
        ("a: !custom 7\nb: 7\n", ".a != .b", "false\n"),
        ("a: !custom 7\nb: 7\n", ".a as $v | $v == .b", "true\n"),
        ("a: null\nb: \"null\"\n", ".a == .b", "false\n"),
        ("a: null\nb: \"null\"\n", ".a != .b", "true\n"),
        ("a: null\nb: \"null\"\n", ".a as $v | $v == .b", "false\n"),
        ("a: ~\nb: null\n", ".a == .b", "true\n"),
        ("a: ~\nb: null\n", ".a != .b", "false\n"),
        ("a: ~\nb: null\n", ".a as $v | $v == .b", "true\n"),
        ("a: NULL\nb: null\n", ".a == .b", "true\n"),
        ("a: NULL\nb: null\n", ".a != .b", "false\n"),
        ("a: NULL\nb: null\n", ".a as $v | $v == .b", "true\n"),
        ("a: null\nb: \"*\"\n", ".a == .b", "false\n"),
        ("a: null\nb: \"*\"\n", ".a != .b", "true\n"),
        ("a: null\nb: \"*\"\n", ".a as $v | $v == .b", "false\n"),
        ("a: true\nb: \"t*\"\n", ".a == .b", "true\n"),
        ("a: true\nb: \"t*\"\n", ".a != .b", "false\n"),
        ("a: true\nb: \"t*\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: 7\nb: \"?\"\n", ".a == .b", "true\n"),
        ("a: 7\nb: \"?\"\n", ".a != .b", "false\n"),
        ("a: 7\nb: \"?\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: \"abc\"\nb: \"a*\"\n", ".a == .b", "true\n"),
        ("a: \"abc\"\nb: \"a*\"\n", ".a != .b", "false\n"),
        ("a: \"abc\"\nb: \"a*\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: \"a*\"\nb: \"abc\"\n", ".a == .b", "false\n"),
        ("a: \"a*\"\nb: \"abc\"\n", ".a != .b", "true\n"),
        ("a: \"a*\"\nb: \"abc\"\n", ".a as $v | $v == .b", "false\n"),
        ("a: 0x10\n", "true == \"true\"", "true\n"),
        ("a: 0x10\n", "7 == \"7\"", "true\n"),
        ("a: 0x10\n", "1.0 == \"1.0\"", "true\n"),
        ("a: 0x10\n", "(1 + 0) == \"1\"", "true\n"),
        ("a: 0x10\n", "null == \"null\"", "false\n"),
        ("a: 0x10\n", "null == null", "true\n"),
        ("a: 0x10\n", "true != \"true\"", "false\n"),
        ("a: 0x10\n", ".a == 16", "false\n"),
        ("a: 0x10\n", ".a == \"0x10\"", "true\n"),
        ("a: 0x10\n", ".a as $v | $v == \"0x10\"", "true\n"),
        ("a: 0x10\n", "(.a + 0) == \"0x10\"", "true\n"),
        ("a: \"null\"\nb: null\n", ".a == .b", "true\n"),
        ("a: \"null\"\nb: null\n", ".a != .b", "false\n"),
        ("a: \"null\"\nb: null\n", ".a as $v | $v == .b", "true\n"),
        ("a: \"~\"\nb: ~\n", ".a == .b", "true\n"),
        ("a: \"~\"\nb: ~\n", ".a != .b", "false\n"),
        ("a: \"~\"\nb: ~\n", ".a as $v | $v == .b", "true\n"),
        ("a: \"NULL\"\nb: NULL\n", ".a == .b", "true\n"),
        ("a: \"NULL\"\nb: NULL\n", ".a != .b", "false\n"),
        ("a: \"NULL\"\nb: NULL\n", ".a as $v | $v == .b", "true\n"),
        ("a: !custom null\nb: null\n", ".a == .b", "true\n"),
        ("a: !custom null\nb: null\n", ".a != .b", "false\n"),
        (
            "a: !custom null\nb: null\n",
            ".a as $v | $v == .b",
            "true\n",
        ),
        ("a: null\nb: !custom null\n", ".a == .b", "false\n"),
        ("a: null\nb: !custom null\n", ".a != .b", "true\n"),
        (
            "a: null\nb: !custom null\n",
            ".a as $v | $v == .b",
            "false\n",
        ),
        ("a: \"a\\nb\"\nb: \"a\\nb\"\n", ".a == .b", "true\n"),
        ("a: \"a\\nb\"\nb: \"a\\nb\"\n", ".a != .b", "false\n"),
        (
            "a: \"a\\nb\"\nb: \"a\\nb\"\n",
            ".a as $v | $v == .b",
            "true\n",
        ),
        ("a: 1.00\nb: \"1.00\"\n", ".a == .b", "true\n"),
        ("a: 1.00\nb: \"1.00\"\n", ".a != .b", "false\n"),
        ("a: 1.00\nb: \"1.00\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: !!float \"1.00\"\nb: \"1.00\"\n", ".a == .b", "true\n"),
        ("a: !!float \"1.00\"\nb: \"1.00\"\n", ".a != .b", "false\n"),
        (
            "a: !!float \"1.00\"\nb: \"1.00\"\n",
            ".a as $v | $v == .b",
            "true\n",
        ),
        ("a: false\nb: \"false\"\n", ".a == .b", "true\n"),
        ("a: false\nb: \"false\"\n", ".a != .b", "false\n"),
        ("a: false\nb: \"false\"\n", ".a as $v | $v == .b", "true\n"),
        ("a: False\nb: \"False\"\n", ".a == .b", "true\n"),
        ("a: False\nb: \"False\"\n", ".a != .b", "false\n"),
        ("a: False\nb: \"False\"\n", ".a as $v | $v == .b", "true\n"),
        ("0x10", " . == \"0x10\"", "true\n"),
        ("TRUE", ". == \"TRUE\"", "true\n"),
        ("1.00", ". == \"1.00\"", "true\n"),
        ("a: 0x10\n", ".a = 16 | .a == \"16\"", "true\n"),
        ("a: 0x10\n", ".a as $v | .b = $v | .b == \"0x10\"", "true\n"),
        ("a: 007\n", "(.a + 0) == .a", "false\n"),
        ("a: 007\n", "(.a + 1) == .a", "false\n"),
        ("a: 007\n", ".a as $v | ($v + 0) == $v", "false\n"),
        ("a: 1.00\n", "(.a + 0) == .a", "false\n"),
        ("a: 1.00\n", "(.a + 1) == .a", "false\n"),
        ("a: 1.00\n", ".a as $v | ($v + 0) == $v", "false\n"),
        ("a: 1e2\n", "(.a + 0) == .a", "false\n"),
        ("a: 1e2\n", "(.a + 1) == .a", "false\n"),
        ("a: 1e2\n", ".a as $v | ($v + 0) == $v", "false\n"),
        ("a: 0x10\n", "(.a + 0) == .a", "true\n"),
        ("a: 0x10\n", "(.a + 1) == .a", "false\n"),
        ("a: 0x10\n", ".a as $v | ($v + 0) == $v", "true\n"),
        ("a: !!int \"007\"\n", "(.a + 0) == .a", "false\n"),
        ("a: !!int \"007\"\n", "(.a + 1) == .a", "false\n"),
        ("a: !!int \"007\"\n", ".a as $v | ($v + 0) == $v", "false\n"),
        ("a: !!float \"1.00\"\n", "(.a + 0) == .a", "false\n"),
        ("a: !!float \"1.00\"\n", "(.a + 1) == .a", "false\n"),
        (
            "a: !!float \"1.00\"\n",
            ".a as $v | ($v + 0) == $v",
            "false\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}: {expression}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn scalar_equality_preserves_jq_and_json_numbers() {
    for (command, input, expected) in [
        ("jq -n 'true == \"true\"'", "", "false\n"),
        ("jq -n '7 == \"7\"'", "", "false\n"),
        ("jq -n '1.0 == 1'", "", "true\n"),
        (
            "yq -o=json -I=0 '.'",
            "a: 0x10\nb: 007\nc: 1.00\n",
            "{\"a\":16,\"b\":7,\"c\":1.00}\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "");
    }
}

use mcp_protocol_rust::json::{self, Value};

#[test]
fn yq_scalar_equality_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-scalar-equality.json"),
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
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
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
