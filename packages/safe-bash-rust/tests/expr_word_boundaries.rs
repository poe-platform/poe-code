use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn word_boundaries_match_recorded_gnu_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU expr 9.4 expectations in LC_ALL=C; the four reported cases also
    // match GNU 9.7. No reference process runs in CI.
    for (subject, pattern, code, stdout, stderr) in [
        ("abc", r"\<abc\>", 0, "3\n", ""),
        ("abc", r"\babc\b", 0, "3\n", ""),
        ("abc", r"a\Bbc", 0, "3\n", ""),
        ("a-b", r"a\Bb", 1, "0\n", ""),
        ("abc", r"a\bbc", 1, "0\n", ""),
        ("abc", r"\Babc", 1, "0\n", ""),
        ("abc", r"abc\B", 1, "0\n", ""),
        ("abc", r"a\<bc", 1, "0\n", ""),
        ("abc", r"ab\>c", 1, "0\n", ""),
        ("a-b", r"a\b-\bb", 0, "3\n", ""),
        ("a-b", r"a\>-\<b", 0, "3\n", ""),
        ("!!", r"\B!\B!\B", 0, "2\n", ""),
        ("_9!", r"\<_\B9\>!", 0, "3\n", ""),
        ("!abc", r"\<abc\>", 1, "0\n", ""),
        ("!abc", r".\<abc\>", 0, "4\n", ""),
        ("abc", r"\<\(abc\)\>", 0, "abc\n", ""),
        ("abcd", r"\<\(abc\)\>", 1, "\n", ""),
        ("abc abc", r"\<\(abc\)\> \<\1\>", 0, "abc\n", ""),
        ("abc", r"\<a\|\<abc\>", 0, "3\n", ""),
        ("", r"\b", 1, "0\n", ""),
        ("", r"\B", 1, "0\n", ""),
        ("a", r"\b\1", 2, "", "expr: Invalid back reference\n"),
        ("abab", r"\(ab\)\1", 0, "ab\n", ""),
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
fn word_boundaries_obey_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::coreutils::try_run_coreutil};

    for failure in ["work", "memory", "cancel", "none"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 1,
            "memory" => limits.max_memory_bytes = 4096,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "expr",
            &["abc".into(), ":".into(), r"\<\(a\Bbc\)\>".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "abc\n");
            assert_eq!(result.stderr, "");
        } else {
            assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
            assert_eq!(result.stdout, "", "{failure}");
            let message = match failure {
                "work" => "maxLoopIterations",
                "memory" => "Memory budget exceeded",
                _ => "cancelled",
            };
            assert!(result.stderr.contains(message), "{failure}: {result:?}");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}

#[test]
fn word_boundary_captures_obey_output_limits() {
    use safe_bash_rust::ShellLimits;

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec(r"LC_ALL=C expr abc : '\<\(abc\)\>'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
