use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn yq_error_candidate_messages() {
    for mode in ["eval", "eval-all"] {
        for (expression, input, message) in [
            ("error", None, "'error' expects 1 arg but received none"),
            ("error()", None, "'error' expects 1 arg but received none"),
            ("error([])", None, ""),
            ("error({\"a\":1})", None, ""),
            ("error(select(false))", None, "aborted"),
            ("select(false) | error(\"oops\")", None, "oops"),
            ("select(false) | error(.)", None, "aborted"),
            ("error(.)", Some("1.20"), "1.20"),
            ("error(.)", Some("{}"), ""),
            ("error(.)", Some("[]"), ""),
            ("error(.)", Some("NULL"), "NULL"),
            ("error(\"oops\")", None, "oops"),
            ("error(null)", None, "null"),
            ("error(true)", None, "true"),
            ("error(1.20)", None, "1.20"),
            ("error({})", None, "{}"),
            ("error((\"first\",\"second\"))", None, "first"),
        ] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let prefix = input.map_or(String::new(), |input| format!("printf %s '{input}' | "));
            let null = if input.is_none() { "-n" } else { "" };
            let result = shell
                .exec(&format!(
                    "{prefix}yq {mode} {null} -ojson -I0 '{expression}'"
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", format!("Error: {message}\n").as_str()),
                "{mode} {expression} {input:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_error_preserves_short_circuiting_and_jq_behavior() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for mode in ["eval", "eval-all"] {
        for (expression, stdout) in [
            ("false and error(\"oops\")", "false\n"),
            ("true or error(\"oops\")", "true\n"),
            ("select(false) | [error(\"oops\")]", "[]\n"),
        ] {
            let result = shell
                .exec(&format!("yq {mode} -n -ojson -I0 '{expression}'"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, stdout, ""),
                "{mode} {expression}"
            );
        }
    }
    for expression in ["error(empty)", "empty | error(\"oops\")"] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
    }
    for (expression, message) in [
        ("error", "null"),
        ("error([])", "[]"),
        ("error({\"a\":1})", "{\"a\":1}"),
    ] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_eq!(result.exit_code, 5);
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.ends_with(&format!(": {message}\n")),
            "{}",
            result.stderr
        );
    }
}
