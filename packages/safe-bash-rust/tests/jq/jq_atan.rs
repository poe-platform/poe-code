use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_atan_matches_recorded_native_results_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The reported `1 | atan` result is from jq 1.8.2; additional controls
    // were recorded with jq 1.7. Tests never invoke the reference executable.
    for (input, filter, status, stdout, stderr) in [
        ("1", "atan", 0, "0.7853981633974483\n", ""),
        (
            "null",
            "builtins | index(\"atan/0\") != null",
            0,
            "true\n",
            "",
        ),
        (
            "0\n1\n-1",
            "atan",
            0,
            "0\n0.7853981633974483\n-0.7853981633974483\n",
            "",
        ),
        (
            "[0,-0,1,-1,1e300,-1e300,1e-300,-1e-300]",
            "map(atan)",
            0,
            "[0,-0,0.7853981633974483,-0.7853981633974483,1.5707963267948966,-1.5707963267948966,1e-300,-1e-300]\n",
            "",
        ),
        (
            "null",
            "[nan,infinite,-infinite] | map(atan)",
            0,
            "[null,1.5707963267948966,-1.5707963267948966]\n",
            "",
        ),
        (
            "null",
            "def apply(f): f; [apply((0,1,-1)|atan)]",
            0,
            "[0,0.7853981633974483,-0.7853981633974483]\n",
            "",
        ),
        (
            "null",
            "first((1,error(\"later\")) | atan)",
            0,
            "0.7853981633974483\n",
            "",
        ),
        (
            r#"[null,true,"x",[],{}]"#,
            "map(try atan catch .)",
            0,
            "[\"null (null) number required\",\"boolean (true) number required\",\"string (\\\"x\\\") number required\",\"array ([]) number required\",\"object ({}) number required\"]\n",
            "",
        ),
        (
            r#"[0,"x",1]"#,
            "map(atan?)",
            0,
            "[0,0.7853981633974483]\n",
            "",
        ),
        (
            r#"[0,"x",1]"#,
            ".[] | atan",
            5,
            "0\n",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        (
            "1",
            "atan(1)",
            3,
            "",
            "jq: error: atan/1 is not defined at <top-level>, line 1:\natan(1)\njq: 1 compile error\n",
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
fn jq_atan_stream_cannot_catch_budget_exhaustion() {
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
        .exec("jq -nc 'try (0 | while(true; .) | atan) catch 42'")
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "0\n0\n0\n0\n");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
