use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_preserves_explicit_float_tags() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/float-tag-cases.json"),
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
                "{}: {result:?}, expected {expected:?}",
                string(item.get("name").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_saved_explicit_floats_remain_floats() {
    for mode in ["-i", "-s '\"piece\"'"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/data.yaml",
            b"a: !!float '01'\nb: !!float \"-0\"\nc: 2\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq {mode} '.c = 3' /data.yaml"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        let path = if mode == "-i" {
            "/data.yaml"
        } else {
            "/piece.yml"
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                (path).as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"a: !!float '01'\nb: !!float \"-0\"\nc: 3\n"
        );
        let types = shell
            .exec(&format!("yq -ojson -I0 '[.a,.b] | map(type)' {path}"))
            .unwrap();
        assert_eq!(
            (
                types.exit_code,
                types.stdout.as_str(),
                types.stderr.as_str()
            ),
            (0, "[\"!!float\",\"!!float\"]\n", "")
        );
        assert!(!result.used_typescript_bridge);
    }
}
