use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_pow_matches_recorded_native_results_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Numeric results use jq 1.8.2, including its literal and computed zero signs.
    // Type and stream diagnostics retain jq 1.7 recordings; no host jq runs in tests.
    for (input, filter, status, stdout, stderr) in [
        ("null", "pow(2;3)", 0, "8\n", ""),
        (
            "null",
            "[pow(-(0+0);3),pow(-(0+0);2),pow(-(0+0);-3)]",
            0,
            "[-0,0,-1.7976931348623157e+308]\n",
            "",
        ),
        (
            "null",
            "builtins | index(\"pow/2\") != null",
            0,
            "true\n",
            "",
        ),
        ("null", "[pow(2,3;2,3)]", 0, "[4,9,8,27]\n", ""),
        ("{\"base\":2,\"exp\":3}", "pow(.base;.exp)", 0, "8\n", ""),
        (
            "null",
            "[pow(2;-3),pow(9;0.5),pow(-2;3),pow(-2;0.5),pow(0;0),pow(-0;3)]",
            0,
            "[0.125,3,-8,null,1,0]\n",
            "",
        ),
        (
            "null",
            "[pow(1e308;2),pow(-1e308;3),pow(1e-300;2),pow(nan;0),pow(1;nan),pow(2;nan)]",
            0,
            "[1.7976931348623157e+308,-1.7976931348623157e+308,0,1,1,null]\n",
            "",
        ),
        (
            "null",
            "[pow(0;-1),pow(-0;-3),pow(2;infinite),pow(2;-infinite)]",
            0,
            "[1.7976931348623157e+308,1.7976931348623157e+308,1.7976931348623157e+308,0]\n",
            "",
        ),
        (
            "null",
            "[null,true,\"x\",[],{}] | map(try pow(.;2) catch .)",
            0,
            "[\"null (null) number required\",\"boolean (true) number required\",\"string (\\\"x\\\") number required\",\"array ([]) number required\",\"object ({}) number required\"]\n",
            "",
        ),
        (
            "null",
            "[null,true,\"x\",[],{}] | map(try pow(2;.) catch .)",
            0,
            "[\"null (null) number required\",\"boolean (true) number required\",\"string (\\\"x\\\") number required\",\"array ([]) number required\",\"object ({}) number required\"]\n",
            "",
        ),
        (
            "null",
            "try pow(\"x\";false) catch .",
            0,
            "\"string (\\\"x\\\") number required\"\n",
            "",
        ),
        (
            "null",
            "pow(2,\"x\";3)",
            5,
            "8\n",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        (
            "null",
            "pow(2;3,\"x\")",
            5,
            "8\n",
            "jq: error (at <stdin>:0): string (\"x\") number required\n",
        ),
        ("null", "[pow(2,\"x\",3;2)?]", 0, "[4]\n", ""),
        (
            "null",
            "[pow(empty;2),pow(2;empty),pow(\"x\";empty)]",
            0,
            "[]\n",
            "",
        ),
        ("null", "first(pow((2,error(\"later\"));3))", 0, "8\n", ""),
        ("null", "first(pow(2;(3,error(\"later\"))))", 0, "8\n", ""),
        ("null\n2\n3\n", "[pow(input;input)]", 0, "[9]\n", ""),
        ("null", "def apply(f): f; apply(pow(2;3))", 0, "8\n", ""),
        (
            "null",
            "pow(2)",
            3,
            "",
            "jq: error: pow/1 is not defined at <top-level>, line 1:\npow(2)\njq: 1 compile error\n",
        ),
        (
            "null",
            "pow(2;3;4)",
            3,
            "",
            "jq: error: pow/3 is not defined at <top-level>, line 1:\npow(2;3;4)\njq: 1 compile error\n",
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
fn jq_pow_argument_streams_cannot_catch_budget_exhaustion() {
    for (filter, stdout) in [
        ("try pow(2; 0 | while(true; .)) catch 42", "1\n1\n1\n1\n"),
        ("try pow(0 | while(true; .); 2) catch 42", "0\n0\n0\n0\n"),
    ] {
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
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 5, "{filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{filter}");
        assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
        assert!(!result.used_typescript_bridge);
    }
}
