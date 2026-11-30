use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_merge_flags_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/merge-flags-cases.json"),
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
        let code = if let Some(Value::Number(code)) = item.get("exitCode") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let stderr = item.get("stderr").map(string).unwrap_or_default();
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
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
fn yq_merge_flags_preserve_files_on_errors_and_bound_work() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell
        .exec("printf 'a: [1]\\nb: [2]\\n' > /data.yaml")
        .unwrap();
    let original = shell.exec("cat /data.yaml").unwrap().stdout;
    let result = shell.exec("yq -i '.a = (.a *+ true)' /data.yaml").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.is_empty());
    assert_eq!(shell.exec("cat /data.yaml").unwrap().stdout, original);
    let result = shell.exec("yq -i '.a = (.a *+ .b)' /data.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        shell.exec("cat /data.yaml").unwrap().stdout,
        "a: [1, 2]\nb: [2]\n"
    );
    for expression in ["2 *+ 3", "{} *d {}", "{} *? {}", "{} *n {}"] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
    }
    let result = shell.exec("jq -n '2 * 3 + 1'").unwrap();
    assert_eq!(result.stdout, "7\n");
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let items = (0..16).map(|_| "0").collect::<Vec<_>>().join(",");
    let result = shell
        .exec(&format!("yq -n '[{items}] *+d [{items}]'"))
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(
        result.stderr.contains("maxMemoryBytes") || result.stderr.contains("maxValueBytes"),
        "{result:?}"
    );
}

#[test]
fn yq_flagged_merge_accounts_for_member_work() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_loop_iterations: 24,
        ..Default::default()
    });
    let result = shell.exec("yq -ojson -I0 '.a *+ .b' <<'EOF'\n{\"a\":[1],\"b\":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30]}\nEOF").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("maxSteps"), "{result:?}");
}
