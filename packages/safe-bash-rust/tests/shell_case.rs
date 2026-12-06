use safe_bash_rust::Shell;

#[test]
fn case_attributes_share_locale_mappings_across_assignment_paths() {
    for locale in ["C", "C.UTF-8"] {
        for flag in ["u", "l"] {
            let expected = if locale == "C" { "ᾀßİΣé" } else if flag == "u" { "ᾈßİΣÉ" } else { "ᾀßiσé" };
            for (source, output) in [
                (format!("declare -{flag} value=\"$input\""), "$value"),
                (format!("declare -{flag} value; for i in a b; do value=\"$input\"; done"), "$value"),
                (format!("declare -{flag} value; read -r value <<< \"$input\""), "$value"),
                (format!("declare -{flag} value; printf -v value %s \"$input\""), "$value"),
                (format!("declare -{flag} value; declare -n ref=value; ref=\"$input\""), "$value"),
                (format!("declare -{flag} value; : \"${{value:=$input}}\""), "$value"),
                (format!("declare -a{flag} value; value[2]=\"$input\""), "${value[2]}"),
                (format!("declare -A{flag} value; value[key]=\"$input\""), "${value[key]}"),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell.exec(&format!("LC_ALL={locale}; input='ᾀßİΣé'; {source}; printf '%s' \"{output}\"")).unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{locale}: {source}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn printf_assignment_applies_integer_attributes_before_publishing() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -i value=7; printf -v value %s '2+3'; printf '%s' \"$value\"").unwrap();
    assert_eq!(result.stdout, "5");
    assert_eq!(result.exit_code, 0);
    assert!(result.stderr.is_empty());
    assert!(!result.used_typescript_bridge);
    let rejected = shell.exec("printf -v value %s '1+'").unwrap();
    assert_eq!(rejected.exit_code, 1);
    assert!(rejected.stderr.contains("printf:"));
    assert_eq!(shell.exec("printf '%s' \"$value\"").unwrap().stdout, "5");
}

#[test]
fn shell_case_uses_simple_mappings_and_the_active_locale() {
    for locale in ["C", "C.UTF-8"] {
        for (operator, expected) in [
            ("@U", "ᾈßİΣÉ"), ("@u", "ᾈßİΣé"), ("@L", "ᾀßiσé"),
            ("^^", "ᾈßİΣÉ"), ("^", "ᾈßİΣé"), (",,", "ᾀßiσé"),
            ("^^?", "ᾈßİΣÉ"), (",,?", "ᾀßiσé"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("LC_ALL={locale}; value='ᾀßİΣé'; printf '%s\\n' \"${{value{operator}}}\"")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, format!("{}\n", if locale == "C" { "ᾀßİΣé" } else { expected }), "{locale}: {operator}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
