use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn buffer_assertions_match_recorded_gnu_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU 9.4 results; GNU 9.7 also verifies the first three cases.
    // Maintained tests execute only the native implementation.
    let mut failures = Vec::new();
    for (subject, pattern, code, stdout) in [
        ("ab", r"\`ab", 0, "2\n"),
        ("ab", r"ab\'", 0, "2\n"),
        ("ab\n", r"ab\'", 1, "0\n"),
        ("ab", r"\`ab\'", 0, "2\n"),
        ("xab", r"\`ab", 1, "0\n"),
        ("abx", r"ab\'", 1, "0\n"),
        ("ab", r"a\`b", 1, "0\n"),
        ("ab", r"a\'b", 1, "0\n"),
        ("a\nb", "a\n\\`b", 1, "0\n"),
        ("a\nb", "a\\'\nb", 1, "0\n"),
        ("", r"\`\'", 1, "0\n"),
        ("ab", r"\`\(ab\)\'", 0, "ab\n"),
        ("abab", r"\`\(ab\)\1\'", 0, "ab\n"),
        ("abab\n", r"\`\(ab\)\1\'", 1, "\n"),
        ("ab", r"x\|\`ab\'", 0, "2\n"),
        ("ab\n", "\\`ab\n\\'", 0, "3\n"),
        ("ab", "^ab$", 0, "2\n"),
        ("ab\n", "ab$", 1, "0\n"),
    ] {
        let source = format!(
            "LC_ALL=C expr '{}' : '{}'",
            subject.replace('\'', "'\"'\"'"),
            pattern.replace('\'', "'\"'\"'")
        );
        let result = shell.exec(&source).unwrap();
        assert!(!result.used_typescript_bridge, "{source}");
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (code, stdout, "")
        {
            failures.push(format!(
                "{source}: {result:?}; expected ({code}, {stdout:?})"
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn buffer_assertions_preserve_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::coreutils::try_run_coreutil};

    for failure in ["work", "memory", "cancel", "none"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 1,
            "memory" => limits.max_memory_bytes = 1,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "expr",
            &["ab".into(), ":".into(), r"\`ab\'".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "2\n");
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
fn buffer_assertions_preserve_shell_output_limits() {
    use safe_bash_rust::ShellLimits;

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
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
            .exec(r"expr ab : '\`ab'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
