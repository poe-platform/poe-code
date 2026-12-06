use safe_bash_rust::Shell;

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
