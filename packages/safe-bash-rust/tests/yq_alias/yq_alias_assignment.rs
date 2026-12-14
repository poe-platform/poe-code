use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

// Expected outputs were captured with Mike yq 4.54.3.
#[test]
fn yq_alias_assignment_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-alias-assignment.json"),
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
fn alias_assignment_survives_inplace_save_and_reload() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/rates.yaml",
        b"rates: &standard {amount: 7}\ninvoice: *standard\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i '.invoice.amount = 11' /rates.yaml && yq -o=json -I=0 '[.rates.amount, .invoice.amount]' /rates.yaml").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "[11,11]\n", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/rates.yaml",
            &Default::default()
        ))
        .unwrap(),
        b"rates: &standard {amount: 11}\ninvoice: *standard\n"
    );
}

#[test]
fn alias_updates_obey_work_and_expanded_memory_limits() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_loop_iterations: 12,
                ..Default::default()
            },
            "maxSteps",
        ),
        (
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let mut input = "base: &base {amount: 7}\n".to_owned();
        for index in 0..20 {
            input.push_str(&format!("ref{index}: *base\n"));
        }
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/rates.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let unchanged = shell.exec("yq . /rates.yaml").unwrap();
        assert_eq!(unchanged.exit_code, 0, "{unchanged:?}");
        let result = shell
            .exec("yq -i '.ref0.amount = (\"x\" * 4096)' /rates.yaml")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rates.yaml",
                &Default::default()
            ))
            .unwrap(),
            input.as_bytes()
        );
    }
}
