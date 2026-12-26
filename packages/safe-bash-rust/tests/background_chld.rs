use safe_bash_rust::Shell;

#[test]
fn background_chld_matches_recorded_bash() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/background-chld.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        let (mut shell, _) = Shell::with_memory_fs();
        let out = shell.exec(case["script"].as_str().unwrap()).unwrap();
        assert_eq!(
            serde_json::json!({"exitCode": out.exit_code, "stdout": out.stdout, "stderr": out.stderr}),
            serde_json::json!({"exitCode": case["exitCode"], "stdout": case["stdout"], "stderr": case["stderr"]}),
            "{}",
            case["name"],
        );
    }
}

#[test]
fn chld_handlers_preserve_status_and_defer_nested_notifications() {
    for (script, expected) in [
        (
            r#"trap 'printf "trap:%s:" "$?"; false' CHLD; (sleep 0.02; exit 7) & p=$!; false; wait "$p"; printf 'wait:%s' "$?""#,
            "trap:1:wait:7",
        ),
        (
            r#"n=0; trap 'n=$((n+1)); false' CHLD; (sleep 0.02; exit 7) & p=$!; wait "$p"; printf '%s:' "$?"; wait "$p"; printf '%s:%s' "$?" "$n""#,
            "7:7:1",
        ),
        (
            r#"n=0; active=0; trap 'test "$active" = 0 || printf recursive; active=1; n=$((n+1)); wait "$b"; active=0; false' CHLD; (sleep 0.01; exit 3) & a=$!; (sleep 0.02; exit 7) & b=$!; wait "$a"; printf '%s:' "$?"; wait "$b"; printf '%s:%s' "$?" "$n""#,
            "3:7:2",
        ),
        (
            r#"n=0; trap 'n=$((n+1))' CHLD; (exit 7) & p=$!; wait -n; printf '%s:' "$?"; wait "$p"; printf '%s:%s' "$?" "$n""#,
            "7:7:1",
        ),
        (
            r#"trap '' CHLD; (exit 7) & p=$!; wait "$p"; printf '%s:' "$?"; trap 'printf unexpected' CHLD; wait "$p"; printf '%s' "$?""#,
            "7:7",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let out = shell.exec(script).unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (0, expected, ""),
            "{script}"
        );
    }
}

#[test]
fn chld_handlers_preserve_background_isolation_and_shared_input() {
    for (setup, fd) in [("", "0"), ("exec 3<&0;", "3")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let script = format!(
            r#"mkdir /parent; cd /parent; v=parent; n=0; trap 'n=$((n+1))' CHLD; {{ {setup} {{ read -r first; printf '%s;' "$first"; v=child; cd /; touch /shared; }} <&{fd} & wait $!; read -r second; printf '%s:%s:%s:%s' "$second" "$v" "$PWD" "$n"; test -e /shared; }} <<< $'one\ntwo'"#
        );
        let out = shell.exec(&script).unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (0, "one;two:parent:/parent:1", "")
        );
    }
}
