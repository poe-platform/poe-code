use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn array_default_and_alternate_distinguish_null_from_unset() {
    // Recorded GNU Bash expectations; no reference process is needed at runtime.
    for (setup, expected) in [
        ("unset a", "<fallback>\n<>\n<fallback>\n<>\n"),
        ("a=()", "<fallback>\n<>\n<fallback>\n<>\n"),
        ("a=('')", "<fallback>\n<>\n<>\n<yes>\n"),
        ("a=([7]='')", "<fallback>\n<>\n<>\n<yes>\n"),
        ("a=(value)", "<value>\n<yes>\n<value>\n<yes>\n"),
        ("a=([7]=value)", "<value>\n<yes>\n<value>\n<yes>\n"),
    ] {
        for member in ["@", "*"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!(
                "{setup}; printf '<%s>\\n' \"${{a[{member}]:-fallback}}\"; printf '<%s>\\n' \"${{a[{member}]:+yes}}\"; printf '<%s>\\n' \"${{a[{member}]-fallback}}\"; printf '<%s>\\n' \"${{a[{member}]+yes}}\""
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
}

#[test]
fn array_colon_operators_preserve_multiple_empty_fields() {
    for setup in ["a=('' '')", "a=([3]='' [7]='')"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "{setup}; IFS=; printf '<%s>\\n' \"${{a[@]:-fallback}}\" \"${{a[@]:+yes}}\""
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "<>\n<>\n<yes>\n", ""),
            "{setup}"
        );
    }
}

#[test]
fn array_colon_operators_use_nullness_in_scalar_and_nested_expansions() {
    for (source, expected) in [
        (
            r#"a=(""); printf "<%s>\n" "${a[@]:-fallback}|${a[@]:+yes}""#,
            "<fallback|>\n",
        ),
        (
            r#"a=(""); value="${a[@]:-fallback}"; printf '%s|%s' "$value" "${unset:-${a[@]:+yes}}""#,
            "fallback|",
        ),
        (
            r#"a=(""); value=${a[@]:-fallback}; alternate=${a[@]:+yes}; printf '%s|%s' "$value" "$alternate""#,
            "|yes",
        ),
        (
            r#"a=(""); declare -n ref=a; printf '%s|%s' "${ref[@]:-fallback}" "${ref[@]:+yes}""#,
            "fallback|",
        ),
        (
            r#"declare -A a=([key]=''); printf '%s|%s' "${a[@]:-fallback}" "${a[@]:+yes}""#,
            "fallback|",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{source}"
        );
    }
}

#[test]
fn array_default_expansions_retain_byte_and_field_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell
        .exec("a=(''); fallback=abcdefghijklmnopqrstuvwxyz0123456789")
        .unwrap();
    shell.set_limits(ShellLimits {
        max_expansion_bytes: 32,
        ..Default::default()
    });
    let error = shell.exec(r#"value="${a[@]:-$fallback}""#).unwrap_err();
    assert!(error.contains("maxExpansionBytes"), "{error}");

    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("a=('' '')").unwrap();
    shell.set_limits(ShellLimits {
        max_expansion_fields: 2,
        ..Default::default()
    });
    let error = shell
        .exec(r#"printf '%s' "${a[@]:-fallback}""#)
        .unwrap_err();
    assert!(error.contains("maxExpansionFields"), "{error}");
}

#[test]
fn array_default_and_alternate_only_run_the_selected_operand() {
    for (setup, expected, side_effects) in [
        (
            "a=('')",
            "<fallback>\n<>\n<>\n<yes>\n",
            "defaultplain-alternate",
        ),
        (
            "a=(value)",
            "<value>\n<yes>\n<value>\n<yes>\n",
            "alternateplain-alternate",
        ),
    ] {
        for member in ["@", "*"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!(
                "{setup}; d=\"${{a[{member}]:-$(printf default >&2; printf fallback)}}\"; c=\"${{a[{member}]:+$(printf alternate >&2; printf yes)}}\"; p=\"${{a[{member}]-$(printf plain-default >&2; printf fallback)}}\"; q=\"${{a[{member}]+$(printf plain-alternate >&2; printf yes)}}\"; printf '<%s>\\n' \"$d\" \"$c\" \"$p\" \"$q\""
            );
            let result = shell.exec(&source).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, side_effects),
                "{source}"
            );
        }
    }
}
