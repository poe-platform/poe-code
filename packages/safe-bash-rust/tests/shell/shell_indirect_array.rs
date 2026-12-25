use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

#[test]
fn quoted_indirect_array_preserves_argument_boundaries() {
    // Recorded GNU Bash expectations; no reference process is needed at runtime.
    for (setup, word, expected) in [
        ("a=(one two); ref='a[@]'", "${!ref}", "2\n<one>\n<two>\n"),
        (
            "a=('one two' '' three); ref='a[@]'",
            "${!ref}",
            "3\n<one two>\n<>\n<three>\n",
        ),
        ("a=(); ref='a[@]'", "${!ref}", "0\n"),
        ("a=(''); ref='a[@]'", "${!ref}", "1\n<>\n"),
        (
            "a=([2]='one two' [7]=''); ref='a[@]'",
            "${!ref}",
            "2\n<one two>\n<>\n",
        ),
        (
            "a=(one two); ref='a[@]'",
            "pre${!ref}post",
            "2\n<preone>\n<twopost>\n",
        ),
        ("a=(); ref='a[@]'", "pre${!ref}post", "1\n<prepost>\n"),
        (
            "a=('one two' '' three); ref='a[2]'",
            "${!ref}",
            "1\n<three>\n",
        ),
        (
            "a=('one two' '' three); ref='a[*]'",
            "${!ref}",
            "1\n<one two  three>\n",
        ),
        (
            "a=(one two); ref='a[*]'; IFS=:",
            "${!ref}",
            "1\n<one:two>\n",
        ),
        ("a=(one two); declare -n ref=a", "${!ref}", "1\n<a>\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let source = format!(
            "{setup}; set -- \"{word}\"; printf '%s\\n' \"$#\"; for arg; do printf '<%s>\\n' \"$arg\"; done"
        );
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn quoted_indirect_array_keeps_expansion_limits_and_cancellation() {
    for (limits, name, maximum) in [
        (
            ShellLimits {
                max_expansion_fields: 2,
                ..Default::default()
            },
            "maxExpansionFields",
            2,
        ),
        (
            ShellLimits {
                max_expansion_bytes: 8,
                ..Default::default()
            },
            "maxExpansionBytes",
            8,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec("a=(aaaa bbbb cccc); ref='a[@]'").unwrap();
        shell.set_limits(limits);
        assert_eq!(
            shell.exec(": \"${!ref}\"").unwrap_err(),
            ShellLimits::limit_error(name, maximum)
        );
    }
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("a=(one two); ref='a[@]'").unwrap();
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(": \"${!ref}\"", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}

#[test]
fn quoted_indirect_array_element_reference_preserves_target_shape() {
    for (target, expected) in [
        ("a[@]", "2\n<one>\n<two>\n"),
        ("a[*]", "1\n<one two>\n"),
        ("a[1]", "1\n<two>\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let source = format!(
            "a=(one two); refs=('{target}'); set -- \"${{!refs[0]}}\"; printf '%s\\n' \"$#\"; printf '<%s>\\n' \"$@\""
        );
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
