use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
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
fn join_dictionary_preserves_rows_and_argument_streams() {
    // Recorded jq 1.7 controls, including the jq 1.8.2 reported reproduction.
    // Tests use only the Rust runtime and in-memory input, never native jq.
    for (input, filter, expected) in [
        (r#"["a"]"#, r#"JOIN({"a":2};.)"#, "[[\"a\",2]]\n"),
        (
            r#"["a","missing"]"#,
            r#"JOIN({"a":2};.)"#,
            "[[\"a\",2],[\"missing\",null]]\n",
        ),
        (
            r#"["a"]"#,
            r#"JOIN({"a":2,"b":3};.,"b")"#,
            "[[\"a\",2,3]]\n",
        ),
        (r#"["a"]"#, "JOIN({};empty)", "[[\"a\"]]\n"),
        (
            r#"["a"]"#,
            r#"JOIN(({"a":2},{"a":3});.)"#,
            "[[\"a\",2]]\n[[\"a\",3]]\n",
        ),
        (r#"["a"]"#, "JOIN(empty;.)", ""),
        ("[]", r#"JOIN({};error("unused"))"#, "[]\n"),
        (
            r#"{"x":"a","y":"b"}"#,
            r#"JOIN({"a":2};.)"#,
            "[[\"a\",2],[\"b\",null]]\n",
        ),
        (
            r#"[{"id":"a"}]"#,
            r#"JOIN({"a":2};.id)"#,
            "[[{\"id\":\"a\"},2]]\n",
        ),
        (
            r#"["a"]"#,
            r#"first(JOIN(({"a":2},error("later"));.))"#,
            "[[\"a\",2]]\n",
        ),
        (
            r#"["a"]"#,
            r#""a" as $key | def key: $key; JOIN({"a":2};key)"#,
            "[[\"a\",2]]\n",
        ),
        (r#"["a"]"#, "def JOIN(a;b): 42; JOIN({};.)", "42\n"),
    ] {
        let result = shell()
            .exec(&format!("jq -c '{filter}' <<<'{input}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn join_dictionary_preserves_lookup_and_iteration_errors() {
    // jq 1.8.2 includes the offending number, as in jq_index_errors.rs.
    for (input, filter, expected) in [
        ("null", "JOIN({};.)", "Cannot iterate over null (null)"),
        (
            "[1]",
            r#"JOIN({"1":2};.)"#,
            "Cannot index object with number (1)",
        ),
    ] {
        let result = shell()
            .exec(&format!("jq -c '{filter}' <<<'{input}'"))
            .unwrap();
        assert_eq!(result.exit_code, 5, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("jq: error (at <stdin>:1): {expected}\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn join_dictionary_cannot_catch_stream_budget_exhaustion() {
    for filter in [
        r#"["a"] | try JOIN({};while(true;.)) catch "caught""#,
        r#"[] | try JOIN(while(true;.);.) catch "caught""#,
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_loop_iterations: 3,
            ..ShellLimits::default()
        });
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 5, "{filter}: {result:?}");
        assert_eq!(
            result.stdout,
            if filter.starts_with("[]") {
                "[]\n[]\n[]\n[]\n"
            } else {
                ""
            }
        );
        assert_eq!(result.stderr, "jq: maxLoopIterations limit exceeded\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn join_dictionary_respects_cancellation_and_output_limits() {
    let mut shell = shell();
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable("jq -nc '[] | JOIN({};.)'", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..ShellLimits::default()
    });
    assert_eq!(
        shell
            .exec(r#"jq -nc '["a"] | JOIN({"a":2};.)'"#)
            .unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (8)"
    );
}
