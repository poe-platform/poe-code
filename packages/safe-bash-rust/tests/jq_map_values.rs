use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(max_loop_iterations: usize) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: Default::default(),
            mode: BackendMode::NativeOnly,
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations,
        ..Default::default()
    });
    shell
}

#[test]
fn map_values_preserves_container_order_and_first_results() {
    // Recorded jq 1.7 results; no reference process is needed at test time.
    for (input, filter, expected) in [
        ("[]", "error(\"unused\")", "[]"),
        ("{}", "error(\"unused\")", "{}"),
        ("[1,2,3]", ".+1", "[2,3,4]"),
        (r#"{"z":1,"a":2,"m":3}"#, ".+1", r#"{"z":2,"a":3,"m":4}"#),
        ("[null,false,0,\"\"]", ".", "[null,false,0,\"\"]"),
        (r#"{"z":null,"a":false}"#, ".", r#"{"z":null,"a":false}"#),
        ("[1,2,3]", "empty", "[]"),
        (r#"{"z":1,"a":2}"#, "empty", "{}"),
        ("[1,2,3]", "select(.!=2)", "[1,3]"),
        (r#"{"z":1,"a":2,"m":3}"#, "select(.!=2)", r#"{"z":1,"m":3}"#),
        ("[1,2]", "(.,.+10)", "[1,2]"),
        (r#"{"z":1,"a":2}"#, "(.,.+10)", r#"{"z":1,"a":2}"#),
        ("[1,2]", "(empty,null,false)", "[null,null]"),
        (
            r#"{"z":1,"a":2}"#,
            "(empty,false,null)",
            r#"{"z":false,"a":false}"#,
        ),
        ("[1,2]", "(.,error(\"later\"))", "[1,2]"),
        (
            r#"{"z":1,"a":2}"#,
            "(.,error(\"later\"))",
            r#"{"z":1,"a":2}"#,
        ),
        ("[[1,2],[],[3]]", "map_values(.+1)", "[[2,3],[],[4]]"),
        (
            r#"{"z":{"b":1},"a":{}}"#,
            "map_values(.+1)",
            r#"{"z":{"b":2},"a":{}}"#,
        ),
        (
            "[null,false,1,\"s\",[],{}]",
            "type",
            "[\"null\",\"boolean\",\"number\",\"string\",\"array\",\"object\"]",
        ),
    ] {
        let result = shell(100)
            .exec_with_options(
                &format!("jq -ce 'map_values({filter})'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {filter}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}: {filter}");
        assert_eq!(result.stderr, "", "{input}: {filter}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn map_values_keeps_variable_and_function_scope() {
    for (filter, expected) in [
        ("10 as $x | [1,2] | map_values(.+$x)", "[11,12]\n"),
        ("def apply(f): map_values(f); [1,2] | apply(.+1)", "[2,3]\n"),
        ("[1,2] | map_values(. as $x | $x+1,$x+2)", "[2,3]\n"),
        ("{a:1,b:2} | map_values(false) | .a", "false\n"),
    ] {
        let result = shell(100)
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn map_values_reports_first_errors_and_scalar_diagnostics() {
    for (input, filter, error) in [
        ("[1,2]", "error(\"first\"),.", "first"),
        (r#"{"a":1}"#, "error(\"first\"),.", "first"),
        ("null", ".", "Cannot iterate over null (null)"),
        ("false", "empty", "Cannot iterate over boolean (false)"),
        ("true", ".", "Cannot iterate over boolean (true)"),
        ("42", ".", "Cannot iterate over number (42)"),
        ("\"abc\"", ".", "Cannot iterate over string (\"abc\")"),
    ] {
        let result = shell(100)
            .exec_with_options(
                &format!("jq -ce 'map_values({filter})'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 5, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("jq: error (at <stdin>:0): {error}\n"),
            "{input}: {filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn map_values_shares_loop_budget_and_skips_later_work() {
    for (filter, status, stdout) in [
        ("[0,0] | map_values(until(.==2;.+1))", 5, ""),
        (
            "{a:0,b:0} | try map_values(until(.==2;.+1)) catch 42",
            5,
            "",
        ),
        ("[0] | map_values(until(false;.))", 5, ""),
        ("[0,0] | map_values(.,until(false;.))", 0, "[0,0]\n"),
        (
            "[0,0] | map_values(while(true;error(\"later\")))",
            0,
            "[0,0]\n",
        ),
        (
            "{a:0,b:0} | map_values(while(true;.+1))",
            0,
            "{\"a\":0,\"b\":0}\n",
        ),
    ] {
        let result = shell(3)
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, status, "{filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{filter}");
        assert_eq!(
            result.stderr,
            if status == 5 {
                "jq: maxLoopIterations limit exceeded\n"
            } else {
                ""
            },
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn map_values_respects_cancelled_execution_and_zero_timeout() {
    let mut shell = shell(100);
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    let command = "jq -nc '[1,2] | map_values(.+1)'";
    assert_eq!(
        shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    let result = shell.exec_with_options(
        command,
        ExecOptions {
            timeout_ms: Some(0),
            ..Default::default()
        },
    );
    assert!(result.is_err() || result.unwrap().exit_code != 0);
    assert_eq!(shell.exec(command).unwrap().stdout, "[2,3]\n");
}

#[test]
fn map_values_exit_status_uses_the_final_output() {
    for (filter, status, stdout) in [
        ("[1] | map_values(false)", 0, "[false]\n"),
        ("[1] | map_values(null) | .[0]", 1, "null\n"),
        ("{a:1} | map_values(false) | .a", 1, "false\n"),
        ("[1] | map_values(empty) | .[]", 4, ""),
        (
            "[1,2] | map_values(if .==2 then error(\"second\") else . end)",
            5,
            "",
        ),
    ] {
        let result = shell(100)
            .exec_with_options(&format!("jq -nce '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (status, stdout),
            "{filter}: {result:?}"
        );
        assert_eq!(
            result.stderr,
            if status == 5 {
                "jq: error (at <unknown>): second\n"
            } else {
                ""
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}
