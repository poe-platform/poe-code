use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn expr_whitespace_classes_match_gnu_bre() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The first three cases are recorded GNU 9.7 C-locale results.
    // No native reference process runs in the maintained tests.
    for (subject, pattern, code, stdout) in [
        (" \t\n", r"\s\+", 0, "3\n"),
        ("abc_09", r"\S\+", 0, "6\n"),
        (" \t", r"[[:space:]]\+", 0, "2\n"),
        ("\t\n\x0b\x0c\r !", r"\s\+", 0, "6\n"),
        ("\t\n\x0b\x0c\r ", r"\S\+", 1, "0\n"),
        ("abc", r"\s\+", 1, "0\n"),
        ("!_09\t", r"\S\+", 0, "4\n"),
        ("", r"\s*", 1, "0\n"),
        ("", r"\S*", 1, "0\n"),
        ("a", r"\s\?\S", 0, "1\n"),
        (" a", r"\s\?\S", 0, "2\n"),
        (" \t\nx", r"\s\{2,3\}\S", 0, "4\n"),
        ("abc ", r"\S\{2,3\}\s", 0, "4\n"),
        (" \t ", r"\(\s\+\)", 0, " \t \n"),
        ("a_a_", r"\(\S\{2\}\)\1", 0, "a_\n"),
        (" \t \t", r"\(\s\{2\}\)\1", 0, " \t\n"),
        ("s", r"[\s]", 0, "1\n"),
        (" ", r"[\s]", 1, "0\n"),
        (r"\s", r"\\s", 0, "2\n"),
    ] {
        let source = format!("LC_ALL=C expr '{subject}' : '{pattern}'");
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, ""),
            "{source:?}"
        );
        assert!(!result.used_typescript_bridge, "{source:?}");
    }
}

#[test]
fn whitespace_classes_preserve_resource_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::coreutils::try_run_coreutil};

    for (subject, pattern) in [(" \t\n \t\nx", r"\s\+\S"), ("abc_09 ", r"\S\+\s")] {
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
                &[subject.into(), ":".into(), pattern.into()],
                "",
                "/",
                &Default::default(),
                &MemoryVfs::new().fuse(),
                &budget,
            )
            .unwrap();
            if failure == "none" {
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, "7\n", "")
                );
            } else {
                let message = match failure {
                    "work" => "maxLoopIterations",
                    "memory" => "Memory budget exceeded",
                    _ => "cancelled",
                };
                assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
                assert_eq!(result.stdout, "", "{failure}");
                assert!(result.stderr.contains(message), "{failure}: {result:?}");
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
        }
    }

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
            .exec(r"expr abc : '\S\+'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
