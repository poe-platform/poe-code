use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn object_backend_flags_fail_only_when_a_request_reaches_the_backend() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    // Recorded published object-backend results, including validation precedence.
    for (command, status, output, error) in [
        (
            "op --debug account list",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        ("op --debug=false account list", 0, "", ""),
        (
            "OP_DEBUG=true op account list",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        ("OP_DEBUG=false op account list", 0, "", ""),
        ("OP_DEBUG=bad op --debug=false account list", 0, "", ""),
        (
            "op --cache account list",
            1,
            "",
            "op: --cache is not supported by the object backend\n",
        ),
        ("op --cache=false account list", 0, "", ""),
        (
            "op --config settings account list",
            1,
            "",
            "op: --config is not supported by the object backend\n",
        ),
        (
            "op --config '' account list",
            1,
            "",
            "op: --config is not supported by the object backend\n",
        ),
        (
            "OP_CONFIG_DIR=settings op account list",
            1,
            "",
            "op: --config is not supported by the object backend\n",
        ),
        (
            "op --debug --cache --config settings account list",
            1,
            "",
            "op: --config is not supported by the object backend\n",
        ),
        (
            "op --debug account list --bogus",
            1,
            "",
            "op: unknown flag: --bogus\n",
        ),
        (
            "op --debug --format=bad account list",
            1,
            "",
            "op: format must be json or human-readable\n",
        ),
        ("op --debug --version", 0, "0.0.1\n", ""),
        ("op --debug run -- echo ok", 0, "ok\n", ""),
        ("op --debug inject <<< 'plain'", 0, "plain\n", ""),
        (
            "op --debug read bad",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug read op://v/i/f",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug item get missing",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug vault create Demo",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        ("op vault list", 0, "", ""),
        (
            "op --debug whoami",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug signin",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug environment snapshot create s --vars A",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
        (
            "op --debug environment snapshot restore s -- echo ok",
            1,
            "",
            "op: --debug is not supported by the object backend\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (status, output, error)
        {
            failures.push(format!(
                "{command}: {result:?}; expected {status} {output:?} {error:?}"
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    let help = shell.exec("op completion bash").unwrap();
    let flagged = shell.exec("op --debug completion bash").unwrap();
    assert_eq!(
        (flagged.exit_code, flagged.stdout, flagged.stderr),
        (help.exit_code, help.stdout, help.stderr)
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
