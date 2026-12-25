use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn bare_unquoted_at_preserves_empty_fields_for_nonwhitespace_ifs() {
    // Recorded Bash expectations; reference processes are not needed at test time.
    for expansion in ["$@", "${@}"] {
        for (setup, arguments, expected) in [
            ("IFS=:", "one \"\" two", "3<one><><two>"),
            ("IFS=:", "\"\" one \"\" two \"\"", "4<><one><><two>"),
            ("IFS=:", "\"\" \"\"", "1<>"),
            ("IFS=:", "\"\"", "0<>"),
            ("IFS=:", "", "0<>"),
            ("IFS=': '", "one \"\" two", "3<one><><two>"),
            ("IFS=': '", "one ' ' two", "3<one><><two>"),
            ("IFS=:", "'one:' two", "3<one><><two>"),
            ("IFS=:", "one ':two'", "3<one><><two>"),
            ("IFS=:", "'one::two' three", "4<one><><two><three>"),
            ("IFS=' :'", "one \"\" two", "2<one><two>"),
            ("unset IFS", "one \"\" two", "2<one><two>"),
            ("IFS=$' \\t\\n'", "one \"\" two", "2<one><two>"),
            ("IFS=", "one \"\" two", "2<one><two>"),
            ("IFS=", "'one two' three", "2<one two><three>"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!(
                "{setup}; set -- {arguments}; set -- {expansion}; printf %s \"$#\"; printf '<%s>' \"$@\""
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
fn bare_unquoted_at_keeps_expansion_limits() {
    for expansion in ["$@", "${@}"] {
        for (limits, expected) in [
            (
                ShellLimits {
                    max_expansion_fields: 2,
                    ..Default::default()
                },
                "maxExpansionFields (2)",
            ),
            (
                ShellLimits {
                    max_expansion_bytes: 7,
                    ..Default::default()
                },
                "maxExpansionBytes (7)",
            ),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.exec("IFS=:; set -- one '' two").unwrap();
            shell.set_limits(limits);
            let error = shell.exec(&format!(": {expansion}")).unwrap_err();
            assert!(error.contains(expected), "{expansion}: {error}");
        }
    }
}
