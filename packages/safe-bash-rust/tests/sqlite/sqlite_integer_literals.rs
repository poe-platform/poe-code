use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_integer_literals_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/integer-literal-cases.json"),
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
            "sqlite3 {}",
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
fn sqlite_integer_literal_hex_overflow_and_persistence() {
    let (mut shell, _) = Shell::with_memory_fs();
    for literal in [
        "0x10000000000000000",
        "0x00010000000000000000",
        "-0x8000000000000000",
        "-(0x8000000000000000)",
        "-+0x8000000000000000",
    ] {
        let result = shell
            .exec(&format!("sqlite3 :memory: 'SELECT {literal}'"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{literal}: {result:?}");
        assert!(result.stderr.contains("hex literal too big:"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("sqlite3 /numbers.db 'CREATE TABLE numbers(n); INSERT INTO numbers VALUES(9223372036854775807),(9223372036854775808),(-9223372036854775808),(-9223372036854775809),(0xffffffffffffffff);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 /numbers.db 'SELECT typeof(n),json_array(n) FROM numbers ORDER BY rowid;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "integer|[9223372036854775807]\nreal|[9.22337203685478e+18]\ninteger|[-9223372036854775808]\nreal|[-9.22337203685478e+18]\ninteger|[-1]\n"
    );
    assert!(!result.used_typescript_bridge);
}
