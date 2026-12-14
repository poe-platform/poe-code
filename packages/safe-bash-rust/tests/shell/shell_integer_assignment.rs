use safe_bash_rust::Shell;

#[test]
fn integer_append_captures_previous_value_before_evaluating_rhs() {
    for (source, expected) in [
        ("declare -i v=2; v+='v++'; printf '%s' \"$v\"", "4"),
        ("declare -i v=2; v+='v=9'; printf '%s' \"$v\"", "11"),
        ("v='n++'; declare -i v; n=1; v+='n=9'; printf '%s:%s' \"$v\" \"$n\"", "10:9"),
        ("declare -ai v=(2); v[0]+='v[0]++'; printf '%s' \"${v[0]}\"", "4"),
        ("declare -Ai v=([key]=2); v[key]+='v[key]++'; printf '%s' \"${v[key]}\"", "4"),
        ("declare -ai v=(2); v+=([0]+='v[0]++'); printf '%s' \"${v[0]}\"", "4"),
        ("declare -ai v=(2); declare -n ref='v[0]'; ref+='v[0]++'; printf '%s' \"${v[0]}\"", "4"),
        ("declare -i v=2; v+=$((v++)); printf '%s' \"$v\"", "5"),
        ("declare -ai v=(2); v+=([0]+=$((v[0]++))); printf '%s' \"${v[0]}\"", "5"),
        ("declare -i v; v=' '; v+=''; printf '%s' \"$v\"", "0"),
        ("declare -i v=9223372036854775807; v+=1; printf '%s' \"$v\"", "-9223372036854775808"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn integer_assignment_preserves_fatal_nounset_status() {
    for source in [
        "declare -i v; v=missing",
        "declare -i v=2; v+=missing",
        "declare -ai v; v[0]=missing",
        "declare -ai v=(2); v[0]+=missing",
        "declare -ai v=(2); v+=([0]+=missing)",
    ] {
        for (script, status) in [(format!("set -u; {source}; printf after"), 127), (format!("set -u; ({source}; printf after)"), 1)] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&script).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str()), (status, ""), "{script}: {result:?}");
            assert!(result.stderr.contains("missing: unbound variable"), "{result:?}");
        }
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("n=1; v=missing; declare -i v; set -u; v+='n=9'").unwrap();
    assert_eq!(result.exit_code, 127, "{result:?}");
    assert_eq!(shell.exec("set +u; printf '%s' \"$n\"").unwrap().stdout, "1");
}
