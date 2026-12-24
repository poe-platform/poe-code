use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_evaluates_fixed_width_lookbehind_in_selected_fields() {
    // csvkit 2.2.0 compatibility cases, including the recorded lookbehind regression.
    // No reference process runs in tests.
    for (options, input, expected) in [
        (
            "-c name -r '(?<=a)b'",
            "name,n\nab,2\ncb,4\n",
            "name,n\nab,2\n",
        ),
        (
            "-c name -r '(?i)(?<=a)b'",
            "name,n\nAb,2\ncb,4\n",
            "name,n\nAb,2\n",
        ),
        (
            "-c name -r '^a.*b$'",
            "name,n\nab,2\ncb,4\n",
            "name,n\nab,2\n",
        ),
        (
            "-c name -r '(?<={)a}'",
            "name,n\n{a},2\nab,4\n",
            "name,n\n{a},2\n",
        ),
        (
            "-c name -r '(?<!a)b'",
            "name,n\nab,2\ncb,4\nb,5\n",
            "name,n\ncb,4\nb,5\n",
        ),
        (
            "-c name -r '(?<=é)b'",
            "name,n\néb,2\nab,4\n",
            "name,n\néb,2\n",
        ),
        (
            "-c name -r '(?<=[ac]{2})b'",
            "name,n\naab,2\nccb,4\nab,6\n",
            "name,n\naab,2\nccb,4\n",
        ),
        (
            "-c name -r '(?<=(ab|cd))e'",
            "name,n\nabe,2\ncde,4\nace,6\n",
            "name,n\nabe,2\ncde,4\n",
        ),
        (
            "-c name -r '(?<=a)b' -i",
            "name,n\nab,2\ncb,4\n",
            "name,n\ncb,4\n",
        ),
        (
            "-c name -r '(?<=a)b'",
            "name,n\nb,ab\nab,4\n",
            "name,n\nab,4\n",
        ),
        (
            "-c name,n -r '(?<=a)b'",
            "name,n\nab,cb\nab,ab\n",
            "name,n\nab,ab\n",
        ),
        (
            "-c name,n -a -r '(?<=a)b'",
            "name,n\ncb,ab\ncb,cb\n",
            "name,n\ncb,ab\n",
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
                &format!("csvgrep {options}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_rejects_variable_width_lookbehind() {
    for pattern in ["(?<=a+)b", "(?<!a|bc)d", "(?<=a{1,2})b"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvgrep -c name -r '{pattern}'"),
                ExecOptions {
                    stdin: Some("name\nab\nbcd\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}: {result:?}");
        assert!(
            result
                .stderr
                .contains("look-behind requires fixed-width pattern")
        );
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_lookbehind_respects_shared_work_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 20,
        ..Default::default()
    });
    for input in [
        format!("name\n{}\n", "a".repeat(128)),
        format!("name\n{}", "ab\n".repeat(128)),
    ] {
        let result = shell
            .exec_with_options(
                "csvgrep -c name -r '(?<=a)b' -i",
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(result.contains("maxLoopIterations"), "{result}");
    }
}

#[test]
fn csvgrep_lookbehind_preserves_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, commands::structured::try_run_structured_command};

    for failure in ["memory", "cancelled"] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: if failure == "memory" {
                    128
                } else {
                    1024 * 1024
                },
                ..Default::default()
            },
            None,
        );
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvgrep",
            &[
                "-c".into(),
                "name".into(),
                "-r".into(),
                "(?<=a)b".into(),
                "-i".into(),
            ],
            "name\nab\n",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{failure}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.to_lowercase().contains(failure), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
