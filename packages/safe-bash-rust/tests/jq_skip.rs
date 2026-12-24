use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn skip_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded with jq 1.8.2; no reference process runs in tests.
    for (filter, expected) in [
        (r#"[1,2,3,4,5,6,7,8,9] | [skip(3; .[])]"#, "[4,5,6,7,8,9]\n"),
        (r#"[skip(0; 1,null,false,[],{})]"#, "[1,null,false,[],{}]\n"),
        (r#"[skip(2; empty)]"#, "[]\n"),
        (r#"[skip(9; range(3))]"#, "[]\n"),
        (r#"[skip((0,1,3); range(4))]"#, "[0,1,2,3,1,2,3,3]\n"),
        (r#"{n:2,items:[4,5,6]} | [skip(.n; .items[])]"#, "[6]\n"),
        (
            r#"[skip((0.5,1.5,2.9); range(4))]"#,
            "[0,1,2,3,1,2,3,2,3]\n",
        ),
        (r#"[skip(empty; error("unused"))]"#, "[]\n"),
        (
            r#"[try skip(-1; error("unused")) catch .]"#,
            "[\"skip doesn't support negative count\"]\n",
        ),
        (
            r#"[try skip(-0.5; empty) catch .]"#,
            "[\"skip doesn't support negative count\"]\n",
        ),
        (
            r#"[try skip((1,-1,0); range(3)) catch .]"#,
            "[1,2,\"skip doesn't support negative count\"]\n",
        ),
        (
            r#"[try skip(error("count"); error("unused")) catch .]"#,
            "[\"count\"]\n",
        ),
        (
            r#"[try skip(2; (1,error("stream"))) catch .]"#,
            "[\"stream\"]\n",
        ),
        (
            r#"[try skip(1; (1,2,error("after"))) catch .]"#,
            "[2,\"after\"]\n",
        ),
        (
            r#"first(skip((2,error("count tail")); (0,1,2,error("stream tail"))))"#,
            "2\n",
        ),
        (r#"[limit(2; skip(3; range(1000000)))]"#, "[3,4]\n"),
        (
            r#"[try skip((null,false,true); empty) catch .]"#,
            "[\"skip doesn't support negative count\"]\n",
        ),
        (
            r#"[try skip("x"; 1) catch .]"#,
            "[\"string (\\\"x\\\") and number (1) cannot be subtracted\"]\n",
        ),
        (r#"[skip("x"; empty)]"#, "[]\n"),
        (
            r#"[try skip([]; 1) catch .]"#,
            "[\"array ([]) and number (1) cannot be subtracted\"]\n",
        ),
        (
            r#"[try skip({}; 1) catch .]"#,
            "[\"object ({}) and number (1) cannot be subtracted\"]\n",
        ),
        (r#"[skip(9007199254740992; range(3))]"#, "[]\n"),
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
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn skip_charges_discarded_values_and_cannot_catch_budget_exhaustion() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..ShellLimits::default()
    });
    let result = shell
        .exec_with_options(
            "jq -nc 'try skip(100; range(100)) catch 42'",
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
