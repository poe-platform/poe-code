use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn trimstr_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded with jq 1.8.2; no reference process runs in tests.
    for (filter, expected) in [
        (
            r#"["fo","foo","barfoo","foobarfoo","foob"] | [.[] | trimstr("foo")]"#,
            "[\"fo\",\"\",\"bar\",\"bar\",\"b\"]\n",
        ),
        (
            r#"["foofooXfoofoo","fofoo","","foobar","barfoo","unchanged"] | [.[] | trimstr("foo")]"#,
            "[\"fooXfoo\",\"fo\",\"\",\"bar\",\"bar\",\"unchanged\"]\n",
        ),
        (
            r#""foobarfoo" | [trimstr(("foo","bar","",.))]"#,
            "[\"bar\",\"foobarfoo\",\"foobarfoo\",\"\"]\n",
        ),
        (r#""😀é😀" | [trimstr(("😀","é"))]"#, "[\"é\",\"😀é😀\"]\n"),
        (r#""abc" | [trimstr(empty)]"#, "[]\n"),
        (
            r#""foobarfoo" | first(trimstr(("foo",error("unused"))))"#,
            "\"bar\"\n",
        ),
        (
            r#""foobarfoo" | [try trimstr(("foo",error("tail"))) catch .]"#,
            "[\"bar\",\"tail\"]\n",
        ),
        (
            r#"[null,false,42,[],{}] | [.[] | try trimstr("foo") catch .]"#,
            "[\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\"]\n",
        ),
        (
            r#""foo" | [(null,false,42,[],{}) as $p | try trimstr($p) catch .]"#,
            "[\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\"]\n",
        ),
        (r#""ababa" | trimstr("aba")"#, "\"ba\"\n"),
        (r#""abc" | trimstr(.[0:1])"#, "\"bc\"\n"),
        (r#""" | [trimstr(("","foo"))]"#, "[\"\",\"\"]\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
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
fn trimstr_charges_argument_values_and_cannot_catch_budget_exhaustion() {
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
            "jq -nc '[try (\"xxx\" | trimstr(range(100) | tostring)) catch 42]'",
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
    assert!(!result.used_typescript_bridge);
}
