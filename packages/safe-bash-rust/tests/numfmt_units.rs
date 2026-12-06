use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn unit_sizes_match_gnu_numfmt() {
    let Value::Array(cases) = json::parse(include_bytes!("../../safe-bash-command-numfmt/tests/units.json"), Default::default()).unwrap() else { panic!("cases"); };
    for case in cases {
        let text = |value: &Value| { let Value::String(value) = value else { panic!("string"); }; String::from_utf16(value).unwrap() };
        let Value::Array(args) = case.get("args").unwrap() else { panic!("args"); };
        let Value::Number(status) = case.get("exitCode").unwrap() else { panic!("status"); };
        let source = format!("LC_ALL=C numfmt {}", args.iter().map(|arg| format!("'{}'", text(arg).replace('\'', "'\\''"))).collect::<Vec<_>>().join(" "));
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&source).unwrap();
        assert_eq!((result.exit_code, result.stdout, result.stderr), (*status as i32, text(case.get("stdout").unwrap()), text(case.get("stderr").unwrap())), "{source}");
        assert!(!result.used_typescript_bridge);
    }
}
