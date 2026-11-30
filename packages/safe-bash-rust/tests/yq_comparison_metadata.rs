use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, SafeBashFs, Shell};

#[test]
fn yq_comparison_metadata_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/comparison-metadata-cases.json"),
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
    for case in cases {
        let (mut shell, fs) = Shell::with_memory_fs();
        let Value::Object(files) = case.get("files").unwrap() else {
            panic!("files")
        };
        for (path, content) in files {
            fs.write_file(
                &format!("/{}", String::from_utf16(path).unwrap()),
                string(content).as_bytes(),
            )
            .unwrap();
        }
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let command = args
            .iter()
            .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell
            .exec_with_options(
                &format!("yq {command}"),
                ExecOptions {
                    stdin: Some(string(case.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let Value::Array(expected) = case.get("expected").unwrap() else {
            panic!("expected")
        };
        if Value::Number(f64::from(result.exit_code)) != expected[0]
            || result.stdout != string(&expected[1])
            || result.stderr != string(&expected[2])
        {
            failures.push(format!(
                "{}: {result:?}; expected {expected:?}",
                string(case.get("name").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
