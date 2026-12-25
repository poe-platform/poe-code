use safe_bash_rust::Shell;

#[test]
fn whole_array_alternate_field_presence() {
    // Recorded GNU Bash expectations; no reference processes run in this suite.
    for operator in ["+", ":+"] {
        for (initialize, operand, expected) in [
            ("unset a", r#""${a[@]OPx}""#, "0"),
            ("a=()", r#""${a[@]OPx}""#, "0"),
            ("declare -A a=()", r#""${a[@]OPx}""#, "0"),
            ("a=()", r#""pre${a[@]OPx}post""#, "1<prepost>"),
            ("a=()", r#""""${a[@]OPx}""#, "1<>"),
            ("a=()", r#""${a[@]OPx}""""#, "1<>"),
            ("a=()", r#""${a[*]OPx}""#, "1<>"),
            ("unset a", r#""${aOPx}""#, "1<>"),
            ("a=(value)", r#""${a[@]OPx}""#, "1<x>"),
            ("a=([8]=value)", r#""${a[@]OPx}""#, "1<x>"),
            (
                r#"a=("")"#,
                r#""${a[@]OPx}""#,
                if operator == "+" { "1<x>" } else { "1<>" },
            ),
            ("a=(one two)", r#""${a[@]OPx}""#, "1<x>"),
            ("a=()", r#""${a[@]OP${bad:?wrong}}""#, "0"),
            ("unset u; a=()", r#"${u:-"${a[@]}"}"#, "0"),
        ] {
            let source = format!(
                "{initialize}; set -- {}; printf '%s' \"$#\"; for arg do printf '<%s>' \"$arg\"; done",
                operand.replace("OP", operator)
            );
            let (mut shell, _) = Shell::with_memory_fs();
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
