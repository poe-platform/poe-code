use safe_bash_rust::Shell;

#[test]
fn nounset_input_redirects_stop_before_the_next_command() {
    // Published JS 1.0.1109 preserves Bash's input-mode distinction:
    // command strings stop with status 127; script files stop with status 1.
    for source in [
        "set -u; printf begin; read -r v <<EOF\n$MISSING\nEOF\nprintf after",
        "set -u; printf begin; read -r v <<EOF\n${MISSING}\nEOF\nprintf after",
        "set -u; printf begin; read -r v <<< \"$MISSING\"; printf after",
        "set -u; printf begin; read -r v <<< \"${MISSING}\"; printf after",
        "set -u; printf begin; read -r v <<EOF\n$((MISSING))\nEOF\nprintf after",
        "set -u; printf begin; read -r v <<< \"$((MISSING))\"; printf after",
        "set -u; printf begin; printf %s \"$MISSING\"; printf after",
    ] {
        for file_mode in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let command = if file_mode {
                let setup = shell
                    .exec(&format!("printf %s '{source}' > input.sh"))
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                "bash input.sh"
            } else {
                source
            };
            let result = shell.exec(command).unwrap();
            assert_eq!(
                result.stdout, "begin",
                "{source}, file={file_mode}: {result:?}"
            );
            assert_eq!(
                result.exit_code, if file_mode { 1 } else { 127 },
                "{source}, file={file_mode}: {result:?}"
            );
            assert!(
                result.stderr.contains("MISSING: unbound variable"),
                "{result:?}"
            );
            assert!(!result.stderr.contains("__nounset__"), "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn default_and_quoted_input_redirects_remain_successful_under_nounset() {
    for (source, stdout) in [
        (
            "set -u; read -r v <<EOF\n${MISSING-default}\nEOF\nprintf '%s:after' \"$v\"",
            "default:after",
        ),
        (
            "set -u; read -r v <<< \"${MISSING-default}\"; printf '%s:after' \"$v\"",
            "default:after",
        ),
        (
            "set -u; read -r v <<'EOF'\n$MISSING\nEOF\nprintf '%s:after' \"$v\"",
            "$MISSING:after",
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
            (0, stdout, ""),
            "{source}"
        );
    }
}

#[test]
fn arithmetic_input_redirect_errors_remain_recoverable() {
    // Recorded Bash 5.3 behavior: failed input redirection reports status 1,
    // then the following command runs. Nounset must not change this behavior.
    for source in [
        "set -u; printf begin; read -r v <<EOF\n$((1/0))\nEOF\nprintf ':status=%s:after' \"$?\"",
        "set -u; printf begin; read -r v <<< \"$((1/0))\"; printf ':status=%s:after' \"$?\"",
        "set -u; printf begin; printf %s \"$((1/0))\"; printf skipped\nprintf ':status=%s:after' \"$?\"",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            result.stdout, "begin:status=1:after",
            "{source}: {result:?}"
        );
        assert_eq!(result.exit_code, 0, "{source}: {result:?}");
        assert!(result.stderr.contains("division by 0"), "{result:?}");
    }
}

#[test]
fn required_parameter_input_redirect_errors_remain_fatal() {
    for source in [
        "printf begin; read -r v <<EOF\n${MISSING:?required}\nEOF\nprintf after",
        "printf begin; read -r v <<< \"${MISSING:?required}\"; printf after",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(result.stdout, "begin", "{source}: {result:?}");
        assert_eq!(result.exit_code, 127, "{source}: {result:?}");
        assert!(result.stderr.contains("MISSING: required"), "{result:?}");
    }
}
