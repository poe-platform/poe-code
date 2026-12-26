use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_log2_matches_recorded_native_results_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The reported `8 | log2` case is from jq 1.8.2; additional controls
    // were recorded with jq 1.7. Tests never invoke the reference executable.
    for (input, filter, status, stdout, stderr) in [
        ("8", "log2", 0, "3\n", ""),
        (
            "null",
            "builtins | index(\"log2/0\") != null",
            0,
            "true\n",
            "",
        ),
        ("1\n2\n8\n0.5", "log2", 0, "0\n1\n3\n-1\n", ""),
        (
            "[1,2,8,0.5,3,1e300,1e-300]",
            "map(log2)",
            0,
            "[0,1,3,-1,1.584962500721156,996.5784284662087,-996.5784284662087]\n",
            "",
        ),
        (
            "[0,-0,-1]",
            "map(log2)",
            0,
            "[-1.7976931348623157e+308,-1.7976931348623157e+308,null]\n",
            "",
        ),
        (
            "null",
            "[nan,infinite,-infinite] | map(log2)",
            0,
            "[null,1.7976931348623157e+308,null]\n",
            "",
        ),
        (
            "null",
            "def apply(f): f; [apply((1,2,8)|log2)]",
            0,
            "[0,1,3]\n",
            "",
        ),
        ("null", "first((8,error(\"later\")) | log2)", 0, "3\n", ""),
        (
            r#"[null,true,"x",[],{}]"#,
            "map(try log2 catch .)",
            0,
            "[\"null (null) number required\",\"boolean (true) number required\",\"string (\\\"x\\\") number required\",\"array ([]) number required\",\"object ({}) number required\"]\n",
            "",
        ),
        (r#"[1,"x",8]"#, "map(log2?)", 0, "[0,3]\n", ""),
        (
            r#"[1,"x",8]"#,
            ".[] | log2",
            5,
            "0\n",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        (
            "8",
            "log2(1)",
            3,
            "",
            "jq: error: log2/1 is not defined at <top-level>, line 1:\nlog2(1)\njq: 1 compile error\n",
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
fn jq_log2_stream_cannot_catch_budget_exhaustion() {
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
        .exec("jq -nc 'try (8 | while(true; .) | log2) catch 42'")
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "3\n3\n3\n3\n");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
