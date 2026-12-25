use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

#[test]
fn ignorecase_scalar_comparisons_match_recorded_gnu_results() {
    // GNU Awk 5.2.1, LC_ALL=C. Native references are not run by this test.
    for (program, input, expected) in [
        (
            r#"BEGIN{IGNORECASE=1;print ("A"=="a"),("B"<"a")}"#,
            "",
            "1 0\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;print ("A"!="a"),("A"<="a"),("A">="a"),("B">"a"),("a"<"B"),("ab"<"ABC"),("["<"a")}"#,
            "",
            "0 1 1 1 1 1 1\n",
        ),
        (
            r#"BEGIN{print ("A"=="a"),("B"<"a");IGNORECASE=1;print ("A"=="a");IGNORECASE=0;print ("A"=="a");IGNORECASE="yes";print ("A"=="a");IGNORECASE="";print ("A"=="a")}"#,
            "",
            "0 1\n1\n0\n1\n0\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1}{print ($1==$2),($3==$4),($3<$4),($3=="02"),($3=="2"),("10"<"2"),($3==2),typeof($3)}"#,
            "A a 02 2\n",
            "1 1 0 1 0 1 1 strnum\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;a["A"]=7;a["a"]=9;print length(a),a["A"],a["a"],("B" in a);print ("A"=="a"),length(a)}"#,
            "",
            "2 7 9 0\n1 2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C awk '{program}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn ignorecase_comparisons_retain_shell_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(
                r#"awk 'BEGIN{IGNORECASE=1;print ("A"=="a")}'"#,
                ExecOptions::default(),
                token,
            )
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    for (limits, expected) in [
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let result =
            shell.exec(r#"for item in A a; do awk 'BEGIN{IGNORECASE=1;print ("A"=="a")}'; done"#);
        let error = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{expected}: {result:?}");
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(expected), "{expected}: {error}");
    }
}
