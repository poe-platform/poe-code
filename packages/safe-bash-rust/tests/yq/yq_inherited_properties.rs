use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn inherited_properties_match_native_yq() {
    // Captured from Mike yq 4.54.3, including default/false compatibility mode.
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-inherited-properties.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let text = |value: &Value| {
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
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| { format!("'{}'", text(arg).replace('\'', "'\\''")) })
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(text(case.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let warning = case.get("warning") == Some(&Value::Bool(true));
        if result.exit_code != 0
            || result.stdout != text(case.get("stdout").unwrap())
            || result
                .stderr
                .matches("--yaml-fix-merge-anchor-to-spec is false")
                .count()
                != usize::from(warning)
            || (!warning && !result.stderr.is_empty())
        {
            failures.push(format!("{}: {result:?}", text(case.get("name").unwrap())));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn merge_lookup_limits_leave_inplace_input_intact() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = "a: &x {n: 1}\nb: {<<: [*x, *x, *x, *x, *x, *x, *x, *x]}\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.yaml",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(ShellLimits {
        max_loop_iterations: 12,
        ..Default::default()
    });
    let result = shell.exec("yq -i '.b.absent = 7' /input.yaml").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("maxSteps"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.yaml",
            &Default::default()
        ))
        .unwrap(),
        input.as_bytes()
    );
    assert!(!result.used_typescript_bridge);
}
