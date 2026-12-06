use safe_bash_rust::Shell;

#[test]
fn nameref_element_assignments_use_array_attributes_and_subscripts() {
    for (source, expected) in [
        ("declare -au values; declare -n ref='values[2]'; ref=café; printf '%s' \"${values[2]}\"", "CAFÉ"),
        ("declare -Al values; declare -n ref='values[key]'; ref=CAFÉ; printf '%s' \"${values[key]}\"", "café"),
        ("declare -ai values; values[2]=5; declare -n ref='values[1+1]'; ref+='2+3'; printf '%s' \"${values[2]}\"", "10"),
        ("declare -ai values; n=0; declare -n ref='values[n++]'; ref='2+3'; printf '%s:%s' \"${values[0]}\" \"$n\"", "5:1"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("LC_ALL=C.UTF-8; {source}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
        assert!(!result.used_typescript_bridge);
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("declare -ar values=(keep); declare -n ref='values[0]'; ref=changed").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("readonly variable"));
    assert_eq!(shell.exec("printf '%s' \"${values[0]}\"").unwrap().stdout, "keep");
}

#[test]
fn nameref_element_rejects_compound_array_assignment() {
    for assignment in ["ref=(one two)", "declare ref=(one two)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("values=(keep old); declare -n ref='values[1]'; {assignment}; printf after")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("not a valid identifier"), "{result:?}");
        assert!(result.stdout.is_empty(), "{result:?}");
        assert_eq!(shell.exec("printf '%s:%s' \"${values[0]}\" \"${values[1]}\"").unwrap().stdout, "keep:old");
    }
}

#[test]
fn nameref_prefixes_and_for_bindings_do_not_evaluate_the_old_target() {
    for (source, expected) in [
        ("ref=changed true; printf '%s:%s' \"${values[0]}\" \"$n\"", "keep:0"),
        ("f() { printf '%s:%s:' \"$ref\" \"$n\"; }; ref=changed f; printf '%s:%s' \"${values[0]}\" \"$n\"", "changed:0:keep:0"),
        ("f() { printf '%s:%s:' \"$ref\" \"$n\"; }; ref+=changed f; printf '%s:%s' \"${values[0]}\" \"$n\"", "values[n++]changed:0:keep:0"),
        ("declare -nu ref; f() { printf '%s:%s:' \"$ref\" \"$n\"; }; ref=abc f; printf '%s:%s' \"${values[0]}\" \"$n\"", "abc:0:keep:0"),
        ("for ref in one two; do ref=changed; done; printf '%s:%s:%s:%s' \"${values[0]}\" \"$one\" \"$two\" \"$n\"", "keep:changed:changed:0"),
        ("declare -n outer=ref; for outer in one two; do outer=changed; done; printf '%s:%s:%s:%s' \"${!ref}\" \"$one\" \"$two\" \"$n\"", "two:changed:changed:0"),
        ("declare -nu ref; for ref in one; do :; done; printf '%s:%s' \"${!ref}\" \"$n\"", "ONE:0"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("values=(keep); n=0; declare -n ref='values[n++]'; {source}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn nameref_loop_rejects_direct_self_reference_after_conversion() {
    let (mut shell, _) = Shell::with_memory_fs();
    let rejected = shell.exec("declare -n ref=original; for ref in ref; do printf body; done; printf '%s' \"${!ref}\"").unwrap();
    assert_eq!(rejected.stdout, "original");
    assert!(rejected.stderr.contains("self references not allowed"));
    assert_eq!(rejected.exit_code, 0);
    let converted = shell.exec("declare -nu ref; for ref in ref; do printf '%s' \"${!ref}\"; done").unwrap();
    assert_eq!((converted.exit_code, converted.stderr.as_str(), converted.stdout.as_str()), (0, "", "REF"));
}

#[test]
fn scalar_nameref_prefixes_bind_the_resolved_name() {
    for (source, expected) in [
        ("f() { printf '%s:%s:' \"$ref\" \"$value\"; }; ref=new f", "new:new:"),
        ("ref=new bash -c 'printf %s:%s: \"$ref\" \"$value\"'", ":new:"),
        ("declare -n outer=ref; outer+=new bash -c 'printf %s: \"$value\"'", "oldnew:"),
        ("ref=new bash -c 'printf %s: \"$value\"; cat' <<<\"$value:$(echo $value):$(echo $ref)\"", "new:old:old:old\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("value=old; declare -n ref=value; {source}; printf '%s' \"$value\"")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout), (0, "", format!("{expected}old")), "{source}");
        assert!(!result.used_typescript_bridge);
    }
}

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
