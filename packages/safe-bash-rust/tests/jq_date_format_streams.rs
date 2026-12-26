use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            ..Default::default()
        },
    )
}

#[test]
fn date_formats_preserve_order_empty_streams_and_lazy_consumers() {
    // Compact jq 1.8.2 expectations; no native jq process is used by these tests.
    for name in ["strftime", "strflocaltime"] {
        for (filter, expected) in [
            (format!(r#"{name}("%Y","%m")"#), "\"1970\"\n\"01\"\n"),
            (format!("{name}(empty)"), ""),
            (format!(r#"{name}("",empty,"%d")"#), "\"\"\n\"01\"\n"),
            (
                format!(r#"try {name}("%Y",error("later")) catch ."#),
                "\"1970\"\n\"later\"\n",
            ),
            (
                format!(r#"first({name}("%Y",error("unused")))"#),
                "\"1970\"\n",
            ),
            (
                format!(r#"first({name}(range(1000000000) | "%Y"))"#),
                "\"1970\"\n",
            ),
            (
                format!(r#"limit(2; {name}(repeat("%Y","%m")))"#),
                "\"1970\"\n\"01\"\n",
            ),
        ] {
            for input in ["0\n", "[1970,0,1,0,0,0,4,0]\n"] {
                let mut shell = shell();
                shell.set_limits(ShellLimits {
                    max_loop_iterations: 3,
                    ..Default::default()
                });
                let result = shell
                    .exec_with_options(
                        &format!("jq -c '{filter}'"),
                        ExecOptions {
                            stdin: Some(input.into()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
                assert_eq!(result.stdout, expected, "{input} | {filter}");
                assert_eq!(result.stderr, "", "{input} | {filter}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn date_formats_preserve_output_before_later_errors() {
    for name in ["strftime", "strflocaltime"] {
        for (argument, error) in [
            (r#"error("later")"#, "later".to_string()),
            ("null", format!("{name}/1 requires a string format")),
        ] {
            let filter = format!(r#"{name}("%Y",{argument},"%m")"#);
            let result = shell()
                .exec_with_options(
                    &format!("jq -c '{filter}'"),
                    ExecOptions {
                        stdin: Some("0\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 5, "{filter}: {result:?}");
            assert_eq!(result.stdout, "\"1970\"\n", "{filter}");
            assert_eq!(
                result.stderr,
                format!("jq: error (at <stdin>:1): {error}\n"),
                "{filter}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn date_format_streams_obey_output_limits() {
    for name in ["strftime", "strflocaltime"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes: 8,
            ..Default::default()
        });
        assert_eq!(
            shell
                .exec(&format!(r#"jq -nc '0 | {name}(repeat("%Y"))'"#))
                .unwrap_err(),
            "Execution aborted: Shell limit exceeded: maxOutputBytes (8)"
        );
    }
}

#[test]
fn date_format_streams_remain_cancellable_without_output() {
    for name in ["strftime", "strflocaltime"] {
        let token = safe_bash_rust::CancellationToken::new();
        let cancel = token.clone();
        let task = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            cancel.cancel();
        });
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_loop_iterations: usize::MAX,
            ..Default::default()
        });
        let result = shell.exec_cancellable(
            &format!("jq -nc '0 | try {name}(repeat(empty)) catch 42'"),
            ExecOptions::default(),
            token,
        );
        task.join().unwrap();
        assert_eq!(result.unwrap_err(), "Execution aborted: cancelled");
    }
}
