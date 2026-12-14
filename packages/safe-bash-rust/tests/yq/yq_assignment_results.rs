use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_assignment_results_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-assignment-results.json"),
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
fn yq_assignment_writes_only_the_completed_document() {
    for mode in ["eval", "eval-all"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.yml",
            b"a: 1\nb: 10\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq {mode} -i '.a = (2, 3)' /input.yml"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.yml",
                &Default::default()
            ))
            .unwrap(),
            b"a: 3\nb: 10\n"
        );
        let result = shell
            .exec_with_options(
                &format!("yq {mode} -s '\"result_\" + $index' '.a = (2, 3)'"),
                ExecOptions {
                    stdin: Some("a: 1\nb: 10\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result_0.yml",
                &Default::default()
            ))
            .unwrap(),
            b"a: 3\nb: 10\n"
        );
        assert!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result_1.yml",
                &Default::default()
            ))
            .is_err()
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_assignment_retains_its_output_cardinality() {
    for (expression, expected) in [
        (".a = (2, 3)", "{\"a\":2}\n{\"a\":3}\n"),
        (".a |= (2, 3)", "{\"a\":2}\n"),
        (".a = empty", ""),
        (".a |= empty", "{}\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{expression}'"),
                ExecOptions {
                    stdin: Some("{\"a\":1}".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
