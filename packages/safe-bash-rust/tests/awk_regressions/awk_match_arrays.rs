use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn match_arrays_include_capture_positions_and_lengths() {
    // Recorded GNU Awk 5.2.1 results under LC_ALL=C, without --bignum.
    for (program, expected) in [
        (
            r#"BEGIN{match("abc123",/([a-z]+)([0-9]+)/,a);print a[1,"start"],a[1,"length"],a[2,"start"],a[2,"length"]}"#,
            "1 3 4 3\n",
        ),
        (
            r#"BEGIN{print match("abc123",/([a-z]+)([0-9]+)/,a),RSTART,RLENGTH;print a[1],a[2],a[2,"start"],a[2,"length"]}"#,
            "1 1 6\nabc 123 4 3\n",
        ),
        (
            r#"BEGIN{SUBSEP=":";match("--abc123",/([a-z]+)([0-9]+)/,a);print a[0],a[0,"start"],a[0,"length"],a["1:start"],a["2:length"],length(a)}"#,
            "abc123 3 6 3 3 9\n",
        ),
        (
            r#"BEGIN{SUBSEP="";match("ab",/(b)/,a);print a[1,"start"],a[1,"length"],a["1start"],a["1length"]}"#,
            "2 1 2 1\n",
        ),
        (
            r#"BEGIN{match("b",/(a)?(b)(c*)/,a);print (1 in a),((1,"start") in a),((1,"length") in a);print a[2],a[2,"start"],a[2,"length"],a[3,"start"],a[3,"length"],length(a);print match("z",/b/,a),RSTART,RLENGTH,length(a)}"#,
            "0 0 0\nb 1 1 2 0 9\n0 0 -1 0\n",
        ),
        (
            r#"BEGIN{print match("abc",/$/,a),RSTART,RLENGTH;print a[0,"start"],a[0,"length"],length(a);print match("abc",/b/),RSTART,RLENGTH}"#,
            "4 4 0\n4 0 3\n2 2 1\n",
        ),
        (
            r#"BEGIN{match("\377ab",/(ab)/,a);print a[1],a[0,"start"],a[0,"length"],a[1,"start"],a[1,"length"]}"#,
            "ab 2 2 2 2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("LC_ALL=C awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn match_arrays_preserve_memory_work_and_output_limits() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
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
        let result = shell.exec_with_options(
            r#"awk '{match($0,/([a-z]+)([0-9]+)/,a);print a[2,"start"],a[2,"length"]}'"#,
            ExecOptions {
                stdin: Some("abc123\n".into()),
                ..Default::default()
            },
        );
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
