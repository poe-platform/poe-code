use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ordinary_escapes_match_recorded_gnu_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU 9.7, LC_ALL=C: four reported escapes and the a*b passing control.
    // Also distinguish literal escapes from PCRE classes and control characters,
    // and exercise their composition with existing GNU BRE operators.
    let mut failures = Vec::new();
    for (expression, code, stdout, stderr) in [
        (r"q : '\q'", 0, "1\n", ""),
        (r"n : '\n'", 0, "1\n", ""),
        (r"d : '\d'", 0, "1\n", ""),
        (r"0 : '\0'", 0, "1\n", ""),
        (r"aaab : 'a*b'", 0, "4\n", ""),
        ("'\n' : '\\n'", 1, "0\n", ""),
        (r"7 : '\d'", 1, "0\n", ""),
        (r"'' : '\0'", 1, "0\n", ""),
        (r"QNTDx : '\Q\N\T\D\x'", 0, "5\n", ""),
        (r"qqq : '\q\+'", 0, "3\n", ""),
        (r"000 : '\0\{2,3\}'", 0, "3\n", ""),
        (r"n : '\q\|\n'", 0, "1\n", ""),
        (r"q0q0 : '\(\q\0\)\1'", 0, "q0\n", ""),
        (r"q : '\1'", 2, "", "expr: Invalid back reference\n"),
        (r"q : '\9'", 2, "", "expr: Invalid back reference\n"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C expr {expression}")).unwrap();
        assert!(!result.used_typescript_bridge, "{expression}");
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (code, stdout, stderr)
        {
            failures.push(format!("{expression}: {result:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn literal_escapes_preserve_matcher_budgets() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::coreutils::try_run_coreutil};

    for (work, memory, cancel, message) in [
        (1, usize::MAX, false, "maxLoopIterations"),
        (usize::MAX, 1, false, "Memory budget exceeded"),
        (usize::MAX, usize::MAX, true, "cancelled"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_loop_iterations: work,
                max_memory_bytes: memory,
                ..Default::default()
            },
            None,
        );
        if cancel {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "expr",
            &["qqq".into(), ":".into(), r"\q\+".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (2, ""));
        assert!(result.stderr.contains(message), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn literal_escape_captures_preserve_output_limits() {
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
        max_output_bytes: 2,
        ..Default::default()
    });
    assert!(
        shell
            .exec(r"LC_ALL=C expr qqq : '\(\q\+\)'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
