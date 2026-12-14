use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_multiline_keys_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/multiline-key-cases.json"),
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
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let command = args
            .iter()
            .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let Value::Array(expected) = case.get("expected").unwrap() else {
            panic!("expected")
        };
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "yq {command} <<'YAML'\n{}YAML",
                string(case.get("input").unwrap())
            ))
            .unwrap();
        if Value::Number(f64::from(result.exit_code)) != expected[0]
            || result.stdout != string(&expected[1])
            || result.stderr != string(&expected[2])
        {
            failures.push(format!(
                "{command} on {}: {result:?}; expected {expected:?}",
                string(case.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/doc.yml",
            string(case.get("input").unwrap()).as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let saved = shell.exec("yq -i . /doc.yml").unwrap();
        assert_eq!(saved.exit_code, 0, "{saved:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/doc.yml", &Default::default())).unwrap(),
            string(&expected[1]).as_bytes()
        );
        let reparsed = shell.exec("yq -ojson -I0 . /doc.yml").unwrap();
        assert_eq!(reparsed.stdout, string(case.get("json").unwrap()));
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
