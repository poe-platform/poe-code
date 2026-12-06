use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn command_matches_gnu_numfmt() {
    let mut cases = Vec::new();
    for fixture in [
        &include_bytes!("../../safe-bash-command-numfmt/tests/units.json")[..],
        &include_bytes!("../../safe-bash-command-numfmt/tests/fields.json")[..],
        &include_bytes!("../../safe-bash-command-numfmt/tests/numbers.json")[..],
        &include_bytes!("../../safe-bash-command-numfmt/tests/suffixes.json")[..],
        &include_bytes!("../../safe-bash-command-numfmt/tests/formats.json")[..],
        &include_bytes!("../../safe-bash-command-numfmt/tests/options.json")[..],
    ] {
        let Value::Array(entries) = json::parse(fixture, Default::default()).unwrap() else {
            panic!("cases");
        };
        cases.extend(entries);
    }
    for case in cases {
        let text = |value: &Value| {
            let Value::String(value) = value else {
                panic!("string");
            };
            String::from_utf16(value).unwrap()
        };
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args");
        };
        let Value::Number(status) = case.get("exitCode").unwrap() else {
            panic!("status");
        };
        let source = format!(
            "LC_ALL=C numfmt {}",
            args.iter()
                .map(|arg| format!("'{}'", text(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &source,
                ExecOptions {
                    stdin: case.get("stdin").map(text),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (
                *status as i32,
                text(case.get("stdout").unwrap()),
                text(case.get("stderr").unwrap())
            ),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
