use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_fsdir_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/fsdir-cases.json"),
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
        let command = format!(
            "sqlite3 :memory: '{}'",
            string(item.get("sql").unwrap()).replace('\'', "'\\''")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("mkdir -p /work/data/sub; printf 'row\\n' > /work/data/row.txt; printf '\\000\\377' > /work/data/sub/bin; ln -s sub /work/data/link; cd /work").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&command).unwrap();
        let expected = string(item.get("stdout").unwrap());
        let code = if let Some(Value::Number(code)) = item.get("exitCode") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let error = string(item.get("error").unwrap());
        let message = error
            .split_once(": ")
            .map_or(error.as_str(), |(_, message)| message);
        if result.exit_code != code || !result.stderr.contains(message) || result.stdout != expected
        {
            failures.push(format!(
                "{command}: {result:?}, expected {expected:?} and {message:?}"
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn fsdir_traversal_and_input_are_bounded() {
    for (input, loops, expected) in [(8, 100, "maxInputBytes"), (1024, 2, "maxLoopIterations")] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell
            .exec("mkdir -p /data/a /data/b; printf 'contents' > /data/file")
            .unwrap();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: input,
            max_loop_iterations: loops,
            ..Default::default()
        });
        let result = shell.exec("sqlite3 :memory: \"SELECT count(*) FROM fsdir('/data');\"");
        let error = match result {
            Ok(result) => result.stderr,
            Err(error) => error.to_string(),
        };
        assert!(error.contains(expected), "{error}");
    }
}
