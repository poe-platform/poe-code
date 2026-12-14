use safe_bash_rust::Shell;

#[test]
fn integer_prefixes_preserve_rhs_effects_when_restoring_the_binding() {
    for (source, expected) in [
        ("v+='v++' f; printf '%s' \"$v\"", "4:3"),
        ("v+='v=9' f; printf '%s' \"$v\"", "11:9"),
        ("v+='v++' true; printf '%s' \"$v\"", "3"),
        ("declare -n ref=v; ref+='v++' f; printf '%s' \"$v\"", "4:3"),
        ("v+='v++' bash -c 'printf %s: \"$v\"'; printf '%s' \"$v\"", "4:3"),
        ("v+=$((v++)) f; printf '%s' \"$v\"", "5:3"),
        ("v='v++' true; printf '%s' \"$v\"", "2"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("declare -i v=2; f() {{ printf '%s:' \"$v\"; }}; {source}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
    }
}

#[test]
fn integer_prefix_restores_arrays_created_by_its_rhs() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -i v=2; f() { printf '%s|%s|' \"${v[0]}\" \"${v[1]}\"; }; v+='v[1]=9' f; printf '%s|%s' \"${v[0]}\" \"${v[1]}\"").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", "11||2|9"));
}

#[test]
fn integer_prefix_effects_survive_inline_redirects() {
    for command in ["f", "bash -c 'printf \"%s:\" \"$v\"; cat'"] {
        for (assignment, expected) in [("v+='v++'", "4:3:3\n3"), ("v+=$((v++))", "5:3:3\n3")] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!("declare -i v=2; f() {{ printf '%s:' \"$v\"; cat; }}; {assignment} {command} <<<\"$v:$(echo $v)\"; printf '%s' \"$v\"");
            let result = shell.exec(&source).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
        }
    }
}

#[test]
fn failed_integer_prefix_preserves_completed_rhs_effects() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -i v=2; v+='v=9,1/0' true; printf after").unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
    assert!(result.stderr.contains("division by 0"), "{result:?}");
    assert_eq!(shell.exec("printf '%s' \"$v\"").unwrap().stdout, "9");
}

#[test]
fn readonly_integer_prefix_does_not_evaluate_arithmetic_rhs() {
    for operand in ["'n=9'", "$((n=9))"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("declare -ir v=2; n=1; v+={operand} true; printf '%s:%s' \"$v\" \"$n\"")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (0, "2:1"));
        assert!(result.stderr.contains("readonly variable"), "{result:?}");
    }
}
