use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn jq_returns_last_error_when_all_destructuring_patterns_fail() {
    // Recorded jq 1.8.2 expectation; execute only Rust with in-memory stdin.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "jq -c '. as {x:$x} ?// {y:$y} | [$x,$y]'",
            ExecOptions {
                stdin: Some("[1]".into()),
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
        (
            5,
            "",
            "jq: error (at <stdin>:0): Cannot index array with string (\"y\")\n"
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn jq_retries_destructuring_alternative_after_body_error() {
    // The reduced case was recorded with jq 1.8.2; companion cases with jq 1.7.
    // Tests execute only the Rust implementation, with in-memory stdin.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    for (filter, exit_code, stdout, stderr) in [
        (
            r#". as [$a] ?// [$b] | if $a != null then error("retry") else {$a,$b} end"#,
            0,
            "{\"a\":null,\"b\":3}\n",
            "",
        ),
        (
            r#"99 as $a | 88 as $b | . as [$a] ?// [$b] | if $a != null then error("retry") else {$a,$b} end"#,
            0,
            "{\"a\":null,\"b\":3}\n",
            "",
        ),
        (
            r#". as [$a] ?// [$b] ?// [$c] | if $c == null then error("retry") else [$a,$b,$c] end"#,
            0,
            "[null,null,3]\n",
            "",
        ),
        (
            r#". as [$a] ?// [$b] | if $a != null then 1,error("retry") else {$a,$b} end"#,
            0,
            "1\n{\"a\":null,\"b\":3}\n",
            "",
        ),
        (
            r#"(. as [$a] ?// [$b] | [$a,$b]) | if .[0] != null then error("outside") else . end"#,
            0,
            "[null,3]\n",
            "",
        ),
        (
            r#". as [$a] ?// [$b] | if $a != null then error("first") else error("last") end"#,
            5,
            "",
            "jq: error (at <stdin>:0): last\n",
        ),
        (
            r#". as [$a] ?// [$b] | if $a != null then empty else error("unused") end"#,
            0,
            "",
            "",
        ),
        (
            ". as [$a] ?// [$b] | if $a != null then input else {$a,$b} end",
            0,
            "{\"a\":null,\"b\":3}\n",
            "",
        ),
        (
            r#". as [$a] ?// [$b] | if $a != null then "stop" | halt_error(7) else 2 end"#,
            7,
            "",
            "stop",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some("[3]".into()),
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
            (exit_code, stdout, stderr),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_destructuring_alternatives_preserve_resource_faults() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..ShellLimits::default()
    });
    let command = "jq -nc '[3] as [$a] ?// [$b] | if $a != null then until(false; .) else $b end'";
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (5, "", "jq: maxLoopIterations limit exceeded\n")
    );
    assert!(!result.used_typescript_bridge);

    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}

#[test]
fn jq_keeps_first_successful_destructuring_alternative() {
    // Recorded native jq expectations; execute only the Rust runtime here.
    for (input, filter, expected) in [
        ("[1]", ". as $x ?// {y:$y} | $x", "[1]\n"),
        (
            "[1]",
            ". as $x ?// {y: $y} ?// [$z] | [$x,$y,$z]",
            "[[1],null,null]\n",
        ),
        (
            r#"{"y":2}"#,
            ". as $x?//{y:$y} | [$x,$y]",
            "[{\"y\":2},null]\n",
        ),
        (
            "[null,false,7]",
            "[.[] as $x ?// {y:$y} | [$x,$y]]",
            "[[null,null],[false,null],[7,null]]\n",
        ),
        (
            "[1]",
            "99 as $y | . as $x ?// {y:$y} | [$x,$y]",
            "[[1],null]\n",
        ),
        ("[1]", ".[0] as $x | [.,$x]", "[[1],1]\n"),
        (
            "[{\"a\":7},{\"b\":3}]\n",
            "[.[] as {$a} ?// {$b} | [$a,$b]]",
            "[[7,null],[null,null]]\n",
        ),
        (
            r#"[{"a":7},{"b":3},{"a":null,"b":3},{"a":false,"b":3}]"#,
            "[.[] as {a: $a} ?// {b: $b} | [$a,$b]]",
            "[[7,null],[null,null],[null,null],[false,null]]\n",
        ),
        (
            r#"[{"a":7,"b":3}]"#,
            "[.[] as {$a, $missing} ?// {$b} | [$a,$missing,$b]]",
            "[[7,null,null]]\n",
        ),
        (
            r#"[[7],{"b":3}]"#,
            "[.[] as [$a] ?// {$b} | [$a,$b]]",
            "[[7,null],[null,3]]\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | jq -c '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{input}: {filter}");
        assert!(!result.used_typescript_bridge);
    }
}
