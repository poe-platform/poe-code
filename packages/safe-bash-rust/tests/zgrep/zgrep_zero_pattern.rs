use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn zero_count_skips_unused_regex_validation() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-zgrep/src/zero-pattern-cases.json"),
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
        let args = args.iter().map(&string).collect::<Vec<_>>();
        let command = format!(
            "{} {} < /input",
            string(item.get("command").unwrap()),
            args.iter()
                .map(|arg| format!("'{}'", arg.replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        let hex = string(item.get("inputHex").unwrap());
        let bytes = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect::<Vec<_>>();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&command).unwrap();
        let Value::Number(code) = item.get("exitCode").unwrap() else {
            panic!("code")
        };
        let expected_code = code.to_string().parse::<i32>().unwrap();
        let error = string(item.get("error").unwrap());
        let has_error = item.get("hasError") == Some(&Value::Bool(true));
        let stderr_matches = result.stderr.is_empty() != has_error
            && (error.is_empty() || result.stderr.to_lowercase().contains(&error));
        if result.exit_code != expected_code
            || result.stdout != string(item.get("stdout").unwrap())
            || !stderr_matches
        {
            failures.push(format!(
                "{command}, input {hex}: {result:?}, expected {item:?}"
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
