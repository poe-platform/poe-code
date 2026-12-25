use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn awk_ignorecase_regex_matches_recorded_gnu_results() {
    // GNU Awk 5.2.1, LC_ALL=C, TZ=UTC. No native reference command runs in tests.
    for (program, input, expected) in [
        (
            r#"BEGIN{IGNORECASE=1;print ("A"~/a/);IGNORECASE=0;print ("A"~/a/)}"#,
            "",
            "1\n0\n",
        ),
        (
            r#"BEGIN{p="^a+$";print ("AA"~p),("AA"!~p);IGNORECASE=1;print ("AA"~p),("AA"!~p);IGNORECASE=0;print ("AA"~p),("AA"!~p)}"#,
            "",
            "0 1\n1 0\n0 1\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;print ("Ab"~/^[a-z]+$/),("AB"~/^(a|b)+$/),("A"~/[^a]/),("A\nB"~/^a.b$/),("abc"~/^b/),("ab"~/^a$/)}"#,
            "",
            "1 1 0 1 0 0\n",
        ),
        (
            r#"BEGIN{IGNORECASE="0";print ("A"~/a/);IGNORECASE="";print ("A"~/a/);IGNORECASE=-1;print ("A"~/a/)}"#,
            "",
            "1\n0\n1\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1} /^a$/ {print NR,$0;IGNORECASE=0}"#,
            "A\nA\na\n",
            "1 A\n3 a\n",
        ),
        (
            r#"{IGNORECASE=1;print /a/;if(/a/)print "yes";IGNORECASE=0;print /a/;if(/a/)print "no"}"#,
            "A\n",
            "1\nyes\n0\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("awk '{program}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{program}"
        );
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn awk_ignorecase_regex_retains_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf 'A\\nA\\n' > /records")
            .unwrap()
            .exit_code,
        0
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
                max_input_bytes: 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec(r#"awk 'BEGIN{IGNORECASE=1;RS="\n+"}{print ($0~/a/)}' /records"#);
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
