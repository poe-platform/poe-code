use safe_bash_rust::{CancellationToken, CommandResult, ExecOptions, Shell, ShellLimits};
use std::sync::Arc;

#[test]
fn unquoted_positional_words_preserve_argument_boundaries() {
    // Recorded Bash results; no reference process is needed at test time.
    for (setup, word, expected) in [
        (
            "IFS=:; set -- 'a:b' 'c:d'",
            "pre$@post",
            "<prea>\n<b>\n<c>\n<dpost>\n",
        ),
        (
            "IFS=:; set -- 'a:b' 'c:d'",
            "pre${@}post",
            "<prea>\n<b>\n<c>\n<dpost>\n",
        ),
        (
            "IFS=; set -- 'a:b' 'c:d'",
            "pre$@post",
            "<prea:b>\n<c:dpost>\n",
        ),
        ("IFS=:; set -- 'a:b' 'c:d'", "$@", "<a>\n<b>\n<c>\n<d>\n"),
        (
            "IFS=:; set -- 'a:b' 'c:d'",
            "pre\"$@\"post",
            "<prea:b>\n<c:dpost>\n",
        ),
        (
            "unset IFS; set -- 'a b' 'c d'",
            "pre$@post",
            "<prea>\n<b>\n<c>\n<dpost>\n",
        ),
        (
            "IFS=' '; set -- 'a b' 'c d'",
            "pre$@post",
            "<prea>\n<b>\n<c>\n<dpost>\n",
        ),
        (
            "IFS=:; set -- 'a:b' 'c:d'",
            "pre$@",
            "<prea>\n<b>\n<c>\n<d>\n",
        ),
        (
            "IFS=:; set -- 'a:b' 'c:d'",
            "$@post",
            "<a>\n<b>\n<c>\n<dpost>\n",
        ),
        ("IFS=; set --", "pre$@post", "<prepost>\n"),
        ("IFS=; set -- '' ''", "pre$@post", "<pre>\n<post>\n"),
        ("IFS=; set -- a '' b", "pre$@post", "<prea>\n<bpost>\n"),
        ("IFS=:; set -- a '' b", "pre$@post", "<prea>\n<>\n<bpost>\n"),
        ("IFS=:; set -- 'a:' b", "pre$@post", "<prea>\n<>\n<bpost>\n"),
        (
            "IFS=:; set -- a b; unset v",
            "pre${v:-$@}post",
            "<prea bpost>\n",
        ),
        (
            "IFS=:; set -- a b; unset v",
            "pre${v:-\"$@\"}post",
            "<prea>\n<bpost>\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let source = format!("{setup}; printf '<%s>\\n' {word}");
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stderr.as_str(),
                result.stdout.as_str()
            ),
            (0, "", expected),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn unquoted_positional_words_respect_expansion_limits() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_expansion_fields: 3,
                ..Default::default()
            },
            "maxExpansionFields",
        ),
        (
            ShellLimits {
                max_expansion_bytes: 12,
                ..Default::default()
            },
            "maxExpansionBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec("IFS=:; set -- 'a:b' 'c:d'").unwrap();
        shell.set_limits(limits);
        let error = shell
            .exec("for value in pre$@post; do :; done")
            .unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}

#[test]
fn unquoted_positional_words_stop_on_cancellation() {
    let (mut shell, _) = Shell::with_memory_fs();
    let token = CancellationToken::new();
    let stop = token.clone();
    shell.register_command(
        "stop",
        Arc::new(move |ctx| {
            stop.cancel();
            Ok(CommandResult {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
                cwd: ctx.cwd.clone(),
                env: Default::default(),
            })
        }),
    );
    let error = shell
        .exec_cancellable(
            "IFS=; set -- a b; printf '%s' pre$(stop)$@post; printf later",
            ExecOptions::default(),
            token,
        )
        .unwrap_err();
    assert_eq!(error, "Execution aborted: cancelled");
}
