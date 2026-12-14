use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn startup_assignments_match_gnu() {
    for fixture in [
        include_bytes!("../../../safe-bash-command-awk/tests/startup.json").as_slice(),
        include_bytes!("../../../safe-bash-command-awk/tests/counters.json").as_slice(),
    ] {
        let Value::Array(cases) = json::parse(fixture, Default::default()).unwrap() else {
            panic!("cases");
        };
        let mut failures = Vec::new();
        for case in cases {
            let text = |value: &Value| {
                let Value::String(value) = value else {
                    panic!("string");
                };
                String::from_utf16(value).unwrap()
            };
            let get = |key| text(case.get(key).unwrap());
            let Value::Array(args) = case.get("args").unwrap() else {
                panic!("args");
            };
            let Value::Number(status) = case.get("exitCode").unwrap() else {
                panic!("status");
            };
            let source = format!(
                "LC_ALL=C awk {} < /input",
                args.iter()
                    .map(|arg| format!("'{}'", text(arg).replace('\'', "'\\''")))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input",
                get("stdin").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(&source).unwrap();
            if result.exit_code != *status as i32
                || result.stdout != get("stdout")
                || (result.exit_code == 0 && !result.stderr.is_empty())
            {
                failures.push(format!("{}: {result:?}", get("name")));
            }
            assert!(!result.used_typescript_bridge);
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
