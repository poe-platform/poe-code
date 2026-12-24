use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    )
}

#[test]
fn add_filter_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded with jq 1.8.2; no reference process runs in tests.
    for (filter, expected) in [
        (
            r#"[add(null), add(range(range(10))), add(empty), add(10,range(10))]"#,
            "[null,120,null,55]\n",
        ),
        (
            r#"[[],[1,null,2],["a","b"],[[1],[2]],[{"a":1},{"a":2,"b":3}]] | map(add)"#,
            "[null,3,\"ab\",[1,2],{\"a\":2,\"b\":3}]\n",
        ),
        (
            r#"{items:[1,2,3],offset:10} | add(.offset, .items[])"#,
            "16\n",
        ),
        (
            r#"[add("a","b"), add([1],[2,3]), add({a:1,nested:{x:1}},{a:2,b:3,nested:{y:2}})]"#,
            "[\"ab\",[1,2,3],{\"a\":2,\"nested\":{\"y\":2},\"b\":3}]\n",
        ),
        (
            r#"[add(null,null), add(null,3,null), add(false), add(empty)]"#,
            "[null,3,false,null]\n",
        ),
        (r#"def total(f): add(f); {a:2,b:3} | total(.[])"#, "5\n"),
        (
            r#"[try add(1,"x",error("tail")) catch .]"#,
            "[\"number (1) and string (\\\"x\\\") cannot be added\"]\n",
        ),
        (r#"[try add(1,error("stream")) catch .]"#, "[\"stream\"]\n"),
        (r#"[label $out | add(1,break $out,2)]"#, "[]\n"),
        (r#"add(limit(3; range(1000000)))"#, "3\n"),
        (r#"[add(range(3)),add(range(4))]"#, "[3,6]\n"),
        (r#"def add(f): [f]; add(1,2)"#, "[1,2]\n"),
    ] {
        let result = shell().exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn add_filter_shares_the_loop_budget_and_cannot_catch_exhaustion() {
    for filter in [
        "try add(range(100)) catch 42",
        "try (add(range(2)),add(range(2))) catch 42",
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_loop_iterations: 3,
            ..ShellLimits::default()
        });
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 5, "{result:?}");
        assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn add_filter_respects_cancelled_execution() {
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell()
            .exec_cancellable("jq -nc 'add(range(100))'", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}
