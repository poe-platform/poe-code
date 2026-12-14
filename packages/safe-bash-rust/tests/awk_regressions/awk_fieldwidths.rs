use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;

#[test]
fn awk_fixed_widths_match_gnu() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-awk/tests/fieldwidths.json"),
        Default::default(),
    )
    .unwrap() else {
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
        let input = get("stdin");
        let bytes: Vec<u8> = (0..input.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&input[i..i + 2], 16).unwrap())
            .collect();
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&source).unwrap();
        let hex: String = stream_string_to_bytes(&result.stdout)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        if result.exit_code != *status as i32
            || hex != get("stdout")
            || (result.exit_code == 0 && !result.stderr.is_empty())
        {
            failures.push(format!("{}: {result:?}, bytes {hex}", get("name")));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
