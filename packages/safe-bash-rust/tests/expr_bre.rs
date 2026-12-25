use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded GNU expr 9.4 expectations; the two reported pairs also match GNU 9.7.
// No reference process is run by these tests.
#[test]
fn leading_brace_text_in_capture_is_literal() {
    let result = shell()
        .exec(r"LC_ALL=C expr '{1}a' : '\(\{1\}a\)'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "{1}a\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn brace_text_after_begin_anchor_is_literal() {
    let result = shell().exec(r"LC_ALL=C expr '{1}' : '^\{1\}'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "3\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn bre_literals_repetition_and_backreference_controls() {
    let mut shell = shell();
    for (expression, code, stdout, stderr) in [
        (r"'{1}' : '\{1\}'", 0, "3\n", ""),
        (r"'{1}' : 'x\|\{1\}'", 0, "3\n", ""),
        (r"'{1}a' : '\(^\{1\}a\)'", 0, "{1}a\n", ""),
        (r"'{2}a' : '\(\{1\}a\)'", 1, "\n", ""),
        (r"'x{1}' : '^\{1\}'", 1, "0\n", ""),
        (r"'aaa' : 'a\{2\}'", 0, "2\n", ""),
        (r"'a' : 'a\{2\}'", 1, "0\n", ""),
        (r"'abc' : '\(ab\).*'", 0, "ab\n", ""),
        (r"'abab' : '\(ab\)\1'", 0, "ab\n", ""),
        (r"'a' : '\1'", 2, "", "expr: Invalid back reference\n"),
        (
            r"'a' : 'a\{2,1\}'",
            2,
            "",
            "expr: Invalid content of \\{\\}\n",
        ),
    ] {
        let source = format!("LC_ALL=C expr {expression}");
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
fn expr_literal_leading_stars_match_recorded_gnu_results() {
    let mut shell = shell();
    // Recorded GNU coreutils results in LC_ALL=C; no reference process runs in CI.
    let mut failures = Vec::new();
    for (expression, exit_code, stdout, stderr) in [
        (r"'X*' : 'X\(*\)' : '^*'", 0, "1\n", ""),
        (r"ab : 'a\(***\)b'", 1, "\n", ""),
        (r"a : '***a'", 0, "1\n", ""),
        (r"'*' : '*'", 0, "1\n", ""),
        (r"a : '*a'", 1, "0\n", ""),
        (r"'*' : '^*'", 0, "1\n", ""),
        (r"a : '^*'", 1, "0\n", ""),
        (r"'**a' : '^***a'", 0, "3\n", ""),
        (r"a : '^***a'", 0, "1\n", ""),
        (r"a : 'x\|***a'", 0, "1\n", ""),
        (r"a : '****a'", 0, "1\n", ""),
        (r"'a***b' : 'a\(***\)b'", 0, "***\n", ""),
        (r"'a*b' : 'a\(*\)b'", 0, "*\n", ""),
        (r"ab : 'a\(*\)b'", 1, "\n", ""),
        (r"ab : 'a**b'", 0, "2\n", ""),
        (r"aaab : 'a*b'", 0, "4\n", ""),
        (r"ac : 'a*b'", 1, "0\n", ""),
        (r"abab : '\(ab\)\1'", 0, "ab\n", ""),
        (r"ab : '\1'", 2, "", "expr: Invalid back reference\n"),
        (r"ab : '\(a\1\)'", 2, "", "expr: Invalid back reference\n"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C expr {expression}")).unwrap();
        assert!(!result.used_typescript_bridge);
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (exit_code, stdout, stderr)
        {
            failures.push(format!(
                "{expression}: {result:?}; expected {:?}",
                (exit_code, stdout, stderr)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn expr_literal_stars_preserve_output_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ShellLimits};

    let mut shell = shell();
    let script = "LC_ALL=C expr a : '***a'";
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(shell.exec(script).unwrap_err().contains("maxOutputBytes"));
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(script, Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    let result = shell.exec(script).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn expr_word_classes_match_recorded_gnu_results() {
    let mut shell = shell();
    // GNU 9.7 C-locale regressions and the equivalent POSIX-class control.
    // The remaining cases exercise the same classes with existing BRE operators.
    for (expression, code, stdout) in [
        (r"abc_09 : '\w\+'", 0, "6\n"),
        (r"abc_09 : '[[:alnum:]_]\+'", 0, "6\n"),
        (r"'! +' : '\W\+'", 0, "3\n"),
        (r"abc : '\W\+'", 1, "0\n"),
        (r"AZaz09_ : '\w\+'", 0, "7\n"),
        (r"'!abc' : '\w\+'", 1, "0\n"),
        (r"'abc!' : '\w\+'", 0, "3\n"),
        (r"'!_A' : '\W\+'", 0, "1\n"),
        (r"'' : '\w*'", 1, "0\n"),
        (r"'a!' : '\w\?\W'", 0, "2\n"),
        (r"'!' : '\w\?\W'", 0, "1\n"),
        (r"ab_9 : '\w\{2,3\}'", 0, "3\n"),
        (r"'! +a' : '\W\{2,3\}'", 0, "3\n"),
        (r"'a_9!' : '\(\w\+\)\W'", 0, "a_9\n"),
        (r"'a_a_' : '\(\w\{2\}\)\1'", 0, "a_\n"),
        (r"'!!' : '\(\W\)\1'", 0, "!\n"),
        (r"w : '[\w]'", 0, "1\n"),
        (r"a : '[\w]'", 1, "0\n"),
        (r"'\w' : '\\w'", 0, "2\n"),
        ("'\t\n' : '\\W\\+'", 0, "2\n"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C expr {expression}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge, "{expression}");
    }
}

#[test]
fn expr_word_classes_preserve_matcher_budgets() {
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
            &["abc_09! +".into(), ":".into(), r"\w\+\W\+".into()],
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
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec(r"LC_ALL=C expr abc_09 : '\w\+'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
