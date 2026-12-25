use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn awk_ignorecase_field_splitting_matches_recorded_gnu_results() {
    // GNU Awk 5.2.1, LC_ALL=C, TZ=UTC. Reference commands run only during capture.
    for (program, input, expected) in [
        (
            r#"BEGIN{IGNORECASE=1;FS="x+"}{print NF,$1,$2}"#,
            "AXXb\n",
            "2 A b\n",
        ),
        (r#"BEGIN{FS="x+"}{print NF,$1,$2}"#, "AXXb\n", "1 AXXb \n"),
        (
            r#"BEGIN{IGNORECASE=1;FS="x"}{print NF,$1,$2}"#,
            "AXXb\n",
            "1 AXXb \n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="[x]+"}{print NF,$1,$2}"#,
            "AxXb\n",
            "2 A b\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="xx"}{print NF,$1,$2}"#,
            "AXXb\n",
            "2 A b\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="X+|Y+"}{print NF,$1,$2,$3}"#,
            "axxbYYc\n",
            "3 a b c\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="[^a-b]+"}{print NF,$1,$2}"#,
            "AxxB\n",
            "2 A B\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="x+"}{print NF,$1,$2;IGNORECASE=0}"#,
            "AXXb\nAXXb\n",
            "2 A b\n1 AXXb \n",
        ),
        (
            r#"BEGIN{FS="x+";IGNORECASE="0";$0="AXXb";print NF,$1,$2;IGNORECASE="";$0=$0;print NF,$1,$2}"#,
            "",
            "2 A b\n1 AXXb \n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="x+";getline;print NF,$1,$2}"#,
            "AXXb\n",
            "2 A b\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;FS="x+";print split("AXXb",a),a[1],a[2];print split("AXXb",a,"x+",s),a[1],a[2],s[1];print split("AXXb",a,/x+/),a[1],a[2];print split("AXXb",a,"x"),a[1],a[2]}"#,
            "",
            "2 A b\n2 A b XX\n2 A b\n1 AXXb \n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;a["x"]=1;a["X"]=2;print length(a),a["x"],a["X"];FS=" ";$0=" A X ";print NF,$1,$2;FS="";$0="aX";print NF,$1,$2}"#,
            "",
            "2 1 2\n2 A X\n2 a X\n",
        ),
        (
            r#"BEGIN{IGNORECASE=1;print split("AXXb",a,/x/),a[1],a[2],a[3]}"#,
            "",
            "3 A  b\n",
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
fn awk_ignorecase_field_splitting_retains_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell.exec("printf 'AXXb\\n' > /records").unwrap().exit_code,
        0
    );
    for program in [
        r#"awk 'BEGIN{IGNORECASE=1;FS="x+"}{print NF,$1,$2}' /records"#,
        r#"awk 'BEGIN{IGNORECASE=1}{n=split($0,a,"x+");print n,a[1],a[2]}' /records"#,
    ] {
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        assert_eq!(
            shell
                .exec_cancellable(program, ExecOptions::default(), cancellation)
                .unwrap_err(),
            "Execution aborted: cancelled"
        );
        for (limits, expected) in [
            (
                ShellLimits {
                    max_input_bytes: 2,
                    ..Default::default()
                },
                "maxInputBytes",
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
                    max_memory_bytes: 1,
                    ..Default::default()
                },
                "Memory budget exceeded",
            ),
            (
                ShellLimits {
                    max_output_bytes: 2,
                    ..Default::default()
                },
                "maxOutputBytes",
            ),
        ] {
            shell.set_limits(limits);
            let result = shell.exec(program);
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
}

#[test]
fn awk_ignorecase_field_splitting_releases_temporary_memory() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell.exec(
        r#"awk 'BEGIN{IGNORECASE=1;FS="x+";for(i=0;i<100;i++){$0="AXXb";n=split($0,a)}print NF,$1,$2,n,a[1],a[2]}'"#,
    ).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "2 A b 2 A b\n");
    assert!(!result.used_typescript_bridge);
}
