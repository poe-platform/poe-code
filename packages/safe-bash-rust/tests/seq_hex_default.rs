use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn seq_hex_default_format_matches_recorded_gnu_output() {
    // GNU coreutils 9.7, LC_ALL=C: recorded output, no host oracle in tests.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for (args, expected) in [
        ("0x1p-2 0x1p-2 0x1p0", "0.25\n0.5\n0.75\n1\n"),
        ("0x1p20 0x1p20", "1.04858e+06\n"),
        ("0.001 0x1p-10 0.003", "0.001\n0.00197656\n0.00295313\n"),
        ("0x1p-32 1 1.1", "2.32831e-10\n1\n"),
        ("0 0.5 0x1p0", "0\n0.5\n1\n"),
        ("-w 0x1p-2 0x1p-2 0x1p0", "0.25\n0.5\n0.75\n1\n"),
        // Hex fractions and lowercase p select general format in any operand.
        ("0x1.8p0 0x.8 0x2.8", "1.5\n2\n2.5\n"),
        ("1.00 0x1.0 3", "1\n2\n3\n"),
        ("1.00 1 0x3.0", "1\n2\n3\n"),
        ("0X1p20 0X1p20", "1.04858e+06\n"),
        ("' +0x1p20' 0x1p20", "1.04858e+06\n"),
        ("-0x1p20 -0x1p20", "-1.04858e+06\n"),
        ("-0x0p0 1 1", "-0\n1\n"),
        ("-s : 0x1p-1 1 2", "0.5:1.5\n"),
        ("0x1p0 -0x1p-1 0", "1\n0.5\n0\n"),
        ("0x1p1 0x1p0", ""),
        // Plain hex integers and uppercase P retain fixed default precision.
        ("0x100000 0x100000", "1048576\n"),
        ("0x1P20 0x1P20", "1048576\n"),
        ("1.00 0x1 0x3", "1.00\n2.00\n3.00\n"),
        ("0 0.5 1", "0.0\n0.5\n1.0\n"),
        ("-w 0.25 0.25 1", "0.25\n0.50\n0.75\n1.00\n"),
        ("-f '%.2f' 0x1p-2 0x1p-2 0x1p0", "0.25\n0.50\n0.75\n1.00\n"),
        (
            "-f '%g' 0.001 0x1p-10 0.003",
            "0.001\n0.00197656\n0.00295313\n",
        ),
    ] {
        let result = shell.exec(&format!("seq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
            failures.push(format!("{args}: {result:?}; expected {expected:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn seq_hex_default_respects_output_limits_and_cancellation() {
    let expected = "0.25::0.5::0.75::1\n";
    for limit in [expected.len() - 1, expected.len()] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("seq -s :: 0x1p-2 0x1p-2 0x1p0");
        if limit == expected.len() {
            let result = result.unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, "")
            );
        } else {
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains("maxOutputBytes"), "{error}");
        }
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable("seq 0x1p-2 0x1p-2 0x1p0", Default::default(), token)
        .unwrap_err();
    assert_eq!(error, "Execution aborted: cancelled");
}

#[test]
fn seq_hex_default_uses_virtual_redirection() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("seq 0x1p-2 0x1p-2 0x1p0 > /range && cat /range && rm /range")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "0.25\n0.5\n0.75\n1\n", "")
    );
}
