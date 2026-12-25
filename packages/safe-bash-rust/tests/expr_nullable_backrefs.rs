use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU expr 9.4 expectations; the reported pair also matches GNU 9.7.
// Maintained tests run only the native matcher.
#[test]
fn nullable_repetition_backreferences_and_bre_controls() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (subject, pattern, code, stdout, stderr) in [
        ("abbbd", r"a\(\(b\)*\2\)*d", 0, "bbb\n", ""),
        ("ad", r"a\(\(b\)*\2\)*d", 1, "\n", ""),
        ("abd", r"a\(\(b\)*\2\)*d", 1, "\n", ""),
        ("abbd", r"a\(\(b\)*\2\)*d", 0, "bb\n", ""),
        ("abbbbe", r"a\(\(b\)*\2\)*d", 1, "\n", ""),
        ("bbb", r"\(\(b\)*\2\)*", 0, "bbb\n", ""),
        ("", r"\(\(b\)*\2\)*", 1, "\n", ""),
        ("abbbd", r"a\(\(b*\)\2\)*d", 1, "\n", ""),
        ("abbbbd", r"a\(\(b*\)\2\)*d", 0, "bbbb\n", ""),
        ("bb", r"\(b*\)*\1", 0, "b\n", ""),
        ("bbbb", r"\(\(b\)*\2\)\{1,2\}", 0, "bbbb\n", ""),
        ("bbb", r"\(\(b\)*\2\)\+", 0, "bbb\n", ""),
        ("a", r"\(a*\)*\1", 1, "\n", ""),
        ("", r"\(a*\)*\1", 1, "\n", ""),
        ("a", r"\(a\)\2", 2, "", "expr: Invalid back reference\n"),
        ("a", r"\(a\1\)", 2, "", "expr: Invalid back reference\n"),
        ("abab", r"\(ab\)\1", 0, "ab\n", ""),
        ("abac", r"\(ab\)\1", 1, "\n", ""),
        ("a", r"\1", 2, "", "expr: Invalid back reference\n"),
    ] {
        let source = format!("LC_ALL=C expr '{subject}' : '{pattern}'");
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{source}"
        );
        assert!(!result.used_typescript_bridge, "{source}");
    }
}

#[test]
fn nullable_backreferences_obey_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::coreutils::try_run_coreutil};

    for failure in ["work", "memory", "cancel", "none"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 20,
            "memory" => limits.max_memory_bytes = 4096,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "expr",
            &["abbbd".into(), ":".into(), r"a\(\(b\)*\2\)*d".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "bbb\n");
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
