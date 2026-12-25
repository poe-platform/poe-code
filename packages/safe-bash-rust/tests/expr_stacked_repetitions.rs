use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU expr 9.4 expectations (the reported cases also match GNU 9.7).
// Tests execute only the native implementation, without reference processes.
#[test]
fn stacked_repetitions_and_bre_controls() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (subject, pattern, code, stdout, stderr) in [
        ("aa", r"a\{1\}\{1\}", 0, "1\n", ""),
        ("aa", r"a*\{1\}", 0, "2\n", ""),
        ("aa", r"a\{1\}*", 0, "2\n", ""),
        ("aaab", r"a**b", 0, "4\n", ""),
        ("aaaaaaa", r"a\{2\}\{3\}", 0, "6\n", ""),
        ("aaaaa", r"a\{2\}*", 0, "4\n", ""),
        ("aaaaa", r"a\{2\}\?", 0, "2\n", ""),
        ("aaaaa", r"a\{2\}\+", 0, "4\n", ""),
        ("aaaaa", r"a\{2\}*a", 0, "5\n", ""),
        ("aa", r"a*\{0\}", 1, "0\n", ""),
        ("aaaaaa", r"\(a\{2\}\{3\}\)", 0, "aaaaaa\n", ""),
        ("aaaaaa", r"\(a\)\{2\}\{3\}", 0, "a\n", ""),
        ("aaaaa", r"a\{2\}\{2,3\}", 0, "4\n", ""),
        ("b", r"a\{0\}*b", 0, "1\n", ""),
        ("aab", r"a\{2\}*\(b\)\1", 1, "\n", ""),
        ("aabb", r"a\{2\}*\(b\)\1", 0, "b\n", ""),
        ("aab", r"\(a\)**b", 0, "a\n", ""),
        ("aaac", r"a**b", 1, "0\n", ""),
        ("aaab", r"a*b", 0, "4\n", ""),
        ("aaac", r"a*b", 1, "0\n", ""),
        ("abab", r"\(ab\)\1", 0, "ab\n", ""),
        ("abac", r"\(ab\)\1", 1, "\n", ""),
        ("a", r"\1", 2, "", "expr: Invalid back reference\n"),
        ("aa", r"a**\1", 2, "", "expr: Invalid back reference\n"),
        (
            "a",
            r"a*\{2,1\}",
            2,
            "",
            "expr: Invalid content of \\{\\}\n",
        ),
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
fn stacked_repetitions_obey_work_memory_and_cancellation_limits() {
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
            &["aaaaaab".into(), ":".into(), r"a\{2\}*b".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "7\n");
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
