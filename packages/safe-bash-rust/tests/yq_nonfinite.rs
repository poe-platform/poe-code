use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, SafeBashFs, Shell};

#[test]
fn yq_preserves_nonfinite_floats() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/nonfinite-cases.json"),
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
        let (mut shell, fs) = Shell::with_memory_fs();
        if let Some(Value::Array(files)) = item.get("files") {
            for file in files {
                fs.write_file(
                    &string(file.get("path").unwrap()),
                    string(file.get("before").unwrap()).as_bytes(),
                )
                .unwrap();
            }
        }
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
        if item.get("exitCode") != Some(&Value::Number(result.exit_code as f64))
            || result.stderr != string(item.get("stderr").unwrap())
            || result.stdout != expected
        {
            failures.push(format!(
                "{}: {result:?}, expected {expected:?}",
                string(item.get("name").unwrap())
            ));
        }
        if let Some(Value::Array(files)) = item.get("files") {
            for file in files {
                let actual = fs.read_file(&string(file.get("path").unwrap())).unwrap();
                let expected = string(file.get("after").unwrap());
                if actual != expected.as_bytes() {
                    failures.push(format!(
                        "{} saved file: {:?}, expected {expected:?}",
                        string(item.get("name").unwrap()),
                        String::from_utf8_lossy(&actual)
                    ));
                }
            }
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_nonfinite_number_types_are_unchanged() {
    let (mut shell, _) = Shell::with_memory_fs();
    for expression in ["nan | type", "infinite | type"] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "\"number\"\n", "")
        );
        assert!(!result.used_typescript_bridge);
    }
}
