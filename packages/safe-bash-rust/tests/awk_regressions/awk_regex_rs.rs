use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn awk_regex_record_separators_and_rt() {
    // Recorded GNU awk behavior; no reference executable is needed by the tests.
    for (program, input, expected) in [
        (
            r#"BEGIN{RS="[|]+"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "a||b|c",
            "[a]|[||]\n[b]|[|]\n[c]|[]\n",
        ),
        (
            r#"BEGIN{RS="[|]+"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "||a|||",
            "[]|[||]\n[a]|[|||]\n",
        ),
        (r#"BEGIN{RS="[|]+"}{print} END{print NR}"#, "", "0\n"),
        (
            r#"BEGIN{RS="x*"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "abxxcd",
            "[ab]|[xx]\n[cd]|[]\n",
        ),
        (
            r#"BEGIN{RS="::|:"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "a::b:c",
            "[a]|[::]\n[b]|[:]\n[c]|[]\n",
        ),
        (
            r#"BEGIN{RS="^[|]+"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "||a||b",
            "[]|[||]\n[a||b]|[]\n",
        ),
        (
            r#"BEGIN{RS="[|]+$"}{printf "[%s]|[%s]\n",$0,RT}"#,
            "a||b||",
            "[a||b]|[||]\n",
        ),
        (
            r#"BEGIN{RS="."}{printf "[%s]|[%s]\n",$0,RT}"#,
            "a.b.c",
            "[a]|[.]\n[b]|[.]\n[c]|[]\n",
        ),
        (
            r#"{printf "[%s]|[%s]\n",$0,RT}"#,
            "a\nb",
            "[a]|[\n]\n[b]|[]\n",
        ),
        (
            r#"BEGIN{RS=""}{printf "[%s]|[%s]\n",$0,RT}"#,
            "\n\na\nb\n\n\nc\n",
            "[a\nb]|[\n\n\n]\n[c]|[\n]\n",
        ),
        (
            r#"BEGIN{RS="[|]+";while((getline x)>0)printf "[%s]|[%s]\n",x,RT}"#,
            "a||b|c",
            "[a]|[||]\n[b]|[|]\n[c]|[]\n",
        ),
        (
            r#"BEGIN{RS="[|]+";while((getline x < "/dev/stdin")>0)printf "[%s]|[%s]\n",x,RT}"#,
            "a||b|c",
            "[a]|[||]\n[b]|[|]\n[c]|[]\n",
        ),
        (
            r#"BEGIN{RS="[|]+"}{printf "[%s]|[%s]\n",$0,RT;RS=":"}"#,
            "a||b:c",
            "[a]|[||]\n[b]|[:]\n[c]|[]\n",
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
fn awk_regex_rs_reads_named_files_and_retains_input_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell.exec("printf 'a||b|c' > /records").unwrap().exit_code,
        0
    );
    for command in [
        r#"awk 'BEGIN{RS="[|]+"}{printf "[%s]|[%s]\n",$0,RT}' /records"#,
        r#"awk 'BEGIN{RS="[|]+";while((getline x < "/records")>0)printf "[%s]|[%s]\n",x,RT}'"#,
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "[a]|[||]\n[b]|[|]\n[c]|[]\n");
        assert!(!result.used_typescript_bridge);
        shell.set_limits(ShellLimits {
            max_input_bytes: 5,
            ..Default::default()
        });
        let result = shell.exec(command);
        let error = match result {
            Ok(result) => result.stderr,
            Err(error) => error,
        };
        assert!(error.contains("maxInputBytes"), "{error}");
        shell.set_limits(ShellLimits::default());
    }
}
