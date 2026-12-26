use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_sin_matches_recorded_native_results_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The reported zero case is from jq 1.8.2; additional controls were
    // recorded with jq 1.7. Tests never invoke the reference executable.
    for (input, filter, status, stdout, stderr) in [
        ("0", "sin", 0, "0\n", ""),
        (
            "null",
            "builtins | index(\"sin/0\") != null",
            0,
            "true\n",
            "",
        ),
        (
            "0\n1\n-1",
            "sin",
            0,
            "0\n0.8414709848078965\n-0.8414709848078965\n",
            "",
        ),
        (
            "[0,-0,1,-1,3.141592653589793,1e300,1e-300]",
            "map(sin)",
            0,
            "[0,-0,0.8414709848078965,-0.8414709848078965,1.2246467991473532e-16,-0.8178819121159085,1e-300]\n",
            "",
        ),
        (
            "null",
            "[nan,infinite,-infinite] | map(sin)",
            0,
            "[null,null,null]\n",
            "",
        ),
        (
            "null",
            "def apply(f): f; [apply((0,1,-1)|sin)]",
            0,
            "[0,0.8414709848078965,-0.8414709848078965]\n",
            "",
        ),
        ("null", "first((0,error(\"later\")) | sin)", 0, "0\n", ""),
        (
            r#"[null,true,"x",[],{}]"#,
            "map(try sin catch .)",
            0,
            "[\"null (null) number required\",\"boolean (true) number required\",\"string (\\\"x\\\") number required\",\"array ([]) number required\",\"object ({}) number required\"]\n",
            "",
        ),
        (r#"[0,"x",0]"#, "map(sin?)", 0, "[0,0]\n", ""),
        (
            r#"[0,"x",0]"#,
            ".[] | sin",
            5,
            "0\n",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        (
            r#""x""#,
            "sin",
            5,
            "",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        (
            "0",
            "sin(0)",
            3,
            "",
            "jq: error: sin/1 is not defined at <top-level>, line 1:\nsin(0)\njq: 1 compile error\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{input} | {filter}");
        assert_eq!(result.stderr, stderr, "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_sin_stream_cannot_catch_budget_exhaustion() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..Default::default()
    });
    let result = shell
        .exec("jq -nc 'try (0 | while(true; .) | sin) catch 42'")
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "0\n0\n0\n0\n");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
