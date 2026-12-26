use safe_bash_rust::Shell;

#[test]
fn localvar_inherit_reports_and_toggles_the_option() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, code, stdout) in [
        ("shopt -q localvar_inherit", 1, ""),
        (
            "shopt -p localvar_inherit",
            1,
            "shopt -u localvar_inherit\n",
        ),
        ("shopt localvar_inherit", 1, "localvar_inherit    \toff\n"),
        ("shopt -s localvar_inherit", 0, ""),
        ("shopt -q localvar_inherit", 0, ""),
        (
            "shopt -p localvar_inherit",
            0,
            "shopt -s localvar_inherit\n",
        ),
        ("shopt localvar_inherit", 0, "localvar_inherit    \ton\n"),
        ("[[ :$BASHOPTS: == *:localvar_inherit:* ]]", 0, ""),
        ("shopt -u localvar_inherit", 0, ""),
        ("shopt -q localvar_inherit", 1, ""),
        ("[[ :$BASHOPTS: == *:localvar_inherit:* ]]", 1, ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn localvar_inherit_copies_values_and_restores_outer_bindings() {
    for (script, stdout) in [
        (
            r#"value=outer; f() { local value; printf '%s' "${value-unset}"; }; f"#,
            "unset",
        ),
        (
            r#"shopt -s localvar_inherit; value=outer; f() { local value; printf '%s' "$value"; }; f"#,
            "outer",
        ),
        (
            r#"shopt -s localvar_inherit; shopt -u localvar_inherit; value=outer; f() { local value; printf '%s' "${value-unset}"; }; f"#,
            "unset",
        ),
        (
            r#"shopt -s localvar_inherit; f() { local missing; printf '%s' "${missing-unset}"; }; f"#,
            "unset",
        ),
        (
            r#"shopt -s localvar_inherit; value=outer; f() { local value=inner; local value; printf '%s:' "$value"; }; f; printf '%s' "$value""#,
            "inner:outer",
        ),
        (
            r#"shopt -s localvar_inherit; value=outer; g() { local value; printf '%s:' "$value"; value=changed; }; f() { local value=inner; g; printf '%s:' "$value"; }; f; printf '%s' "$value""#,
            "inner:inner:outer",
        ),
        (
            r#"shopt -s localvar_inherit; value=outer; f() { declare value; printf '%s:' "$value"; }; g() { typeset value; printf '%s' "$value"; }; f; g"#,
            "outer:outer",
        ),
        (
            r#"shopt -s localvar_inherit; value=outer; f() { local value; printf '%s:' "${value-unset}"; }; (shopt -u localvar_inherit; f); f"#,
            "unset:outer:",
        ),
        (
            r#"value=outer; f() { local -I value; printf '%s' "$value"; }; f"#,
            "outer",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn localvar_inherit_copies_attributes_and_arrays_but_not_nameref() {
    for (script, stdout) in [
        (
            r#"declare -i value=4; f() { local value; value+=2; printf '%s:' "$value"; }; f; printf '%s' "$value""#,
            "6:4",
        ),
        (
            r#"declare -i value=4; f() { local value=1+2; printf '%s:' "$value"; }; f; printf '%s' "$value""#,
            "3:4",
        ),
        (
            r#"declare -a value=([2]=two [5]=five); f() { local value; printf '%s:' "${value[2]}" "${value[5]}"; value[2]=changed; }; f; printf '%s' "${value[2]}""#,
            "two:five:two",
        ),
        (
            r#"declare -A value=([key]=outer); f() { local value; printf '%s:' "${value[key]}"; value[key]=inner; }; f; printf '%s' "${value[key]}""#,
            "outer:outer",
        ),
        (
            r#"target=outer; declare -n value=target; f() { local value; declare -p value; value=inner; }; f; printf '%s:%s' "$value" "$target""#,
            "declare -- value=\"target\"\nouter:outer",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("shopt -s localvar_inherit; {script}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
