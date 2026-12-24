use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_grep_backreferences_preserve_selection_and_byte_offsets() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep 3.11 results; inputs and execution stay in memory.
    for (flags, pattern, input, stdout, status) in [
        ("", r"\(a\)\1", "aa\nab\n", "aa\n", 0),
        ("-G", r"\(a\)\1", "ab\n", "", 1),
        ("-o", r"\(a\)\1", "aaa ab aa\n", "aa\naa\n", 0),
        (
            "-bo",
            r"\(a\)\1",
            "éaa ab aa\naa\n",
            "2:aa\n8:aa\n11:aa\n",
            0,
        ),
        ("-bo", r"\(é\)\1", "xéé aé\n", "1:éé\n", 0),
        ("-i", r"\(a\)\1", "aA\nAb\n", "aA\n", 0),
        ("-v", r"\(a\)\1", "aa\nab\n", "ab\n", 0),
        ("-x", r"\(a*\)\1", "\naaaa\naaa\n", "\naaaa\n", 0),
        ("-o", r"\(a\|ab\)\1", "abab aa\n", "abab\naa\n", 0),
        ("-x", r"\(a\)\(b\)\2\1", "abba\nabab\n", "abba\n", 0),
        ("-Eo", r"(a)\1", "aa\nab\n", "aa\n", 0),
        ("-F", r"\(a\)\1", "aa\n\\(a\\)\\1\n", "\\(a\\)\\1\n", 0),
    ] {
        let script = format!("grep {flags} '{pattern}'");
        let result = shell
            .exec_with_options(
                &script,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn native_grep_rejects_undefined_open_and_forward_backreferences() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for pattern in [r"\1", r"\1\(a\)", r"\(a\1\)", r"\(a\)\2"] {
        let result = shell
            .exec_with_options(
                &format!("grep '{pattern}'"),
                ExecOptions {
                    stdin: Some("aa\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 2, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "grep: pattern references an undefined or open capture group\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_grep_backreferences_obey_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::search::try_run_search_command};

    for failure in ["work", "memory", "cancel", "none"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 2,
            "memory" => limits.max_memory_bytes = 128,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_search_command(
            "grep",
            &["-o".into(), r"\(a*\)\1".into()],
            "aaaa\n",
            &mut "/".into(),
            &mut Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
            |_, _, _, _| panic!("grep must not delegate execution"),
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "aaaa\n");
            assert_eq!(result.stderr, "");
        } else {
            assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
            assert_eq!(result.stdout, "", "{failure}");
            let message = match failure {
                "work" => "maxLoopIterations",
                "memory" => "Memory budget exceeded",
                _ => "cancelled",
            };
            assert!(
                result.stderr.contains(message),
                "{failure}: {}",
                result.stderr
            );
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}
