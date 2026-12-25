use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn classic_mac_and_neighboring_modes_match_recorded_dos2unix_7_5_1() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded dos2unix/unix2dos 7.5.1 results, LC_ALL=C.UTF-8.
    // Reference executables are never invoked by these tests.
    for (command, input, expected) in [
        ("dos2unix -c mac", r"a\rb\rc\r", "a\nb\nc\n"),
        ("dos2unix -c mac", r"a\nb\n", "a\nb\n"),
        ("unix2dos -c mac", r"a\rb\rc\r", "a\rb\rc\r"),
        ("unix2dos -c mac", r"a\nb\n", "a\rb\r"),
        ("dos2unix", r"A\r\nB\n", "A\nB\n"),
        ("unix2dos", r"A\r\nB\n", "A\r\nB\r\n"),
        ("dos2unix -7", "é\\r\\n", "  \n"),
        ("unix2dos -7", "é\\r\\n", "  \r\n"),
    ] {
        let script = format!("printf '{input}' | LC_ALL=C.UTF-8 {command}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn mac_mode_preserves_pairs_and_combines_with_existing_options() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, options, input, expected) in [
        (
            "dos2unix",
            "--convmode MAC",
            r"a\rb\r\nc\nd\r\ré",
            "a\nb\r\nc\nd\n\né",
        ),
        (
            "unix2dos",
            "--convmode MAC",
            r"a\rb\r\nc\nd\r\ré",
            "a\rb\r\nc\rd\r\ré",
        ),
        (
            "dos2unix",
            "-c mac -l",
            r"a\rb\r\nc\nd\r",
            "a\n\nb\r\nc\nd\n\n",
        ),
        (
            "unix2dos",
            "-c mac -l",
            r"a\rb\r\nc\nd\r",
            "a\rb\r\nc\r\rd\r",
        ),
        ("dos2unix", "-c mac -c ascii", r"a\rb\n", "a\nb\n"),
        ("unix2dos", "-c mac -ascii", r"a\rb\n", "a\rb\r"),
        ("dos2unix", "-c 7bit -c mac", "é\\r", "  \n"),
        ("unix2dos", "-c mac -7", "é\\n", "  \r"),
        ("dos2unix", "-c mac -e", "", ""),
        ("unix2dos", "-c mac -e", "", ""),
    ] {
        let script = format!("printf '{input}' | {command} {options}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
    for ending in ["", r"\r", r"\n", r"\r\n"] {
        for (command, converted) in [("dos2unix", "a\n"), ("unix2dos", "a\r")] {
            let script = format!("printf 'a{ending}' | {command} -c mac -e");
            let result = shell.exec(&script).unwrap();
            let expected = if ending == r"\r\n" {
                "a\r\n"
            } else {
                converted
            };
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{script}"
            );
        }
    }
}

#[test]
fn mac_mode_uses_virtual_files_and_selects_files_needing_conversion() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (
            r"printf 'a\rb\r' > input; dos2unix -q -c mac input; cat input",
            "a\nb\n",
        ),
        (
            r"printf 'a\nb\n' > input; unix2dos -q -c mac -n input output; cat input output",
            "a\nb\na\rb\r",
        ),
        (
            r"printf 'a\r' > mac; printf 'a\r\n' > dos; printf 'a\n' > unix; dos2unix -c mac -ic mac dos unix",
            "mac\n",
        ),
        (r"unix2dos -c mac -ic mac dos unix", "unix\n"),
        (r"dos2unix -c mac -O mac", "a\n"),
        (r"unix2dos -c mac -O unix", "a\r"),
        (
            r"printf 'a\r\0' > binary; dos2unix -q -c mac binary; cat binary",
            "a\r\0",
        ),
        (r"dos2unix -q -f -c mac binary; cat binary", "a\n\0"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn mac_mode_obeys_shell_output_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};

    for (command, input) in [("dos2unix", "a\r"), ("unix2dos", "a\n")] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        });
        let options = ExecOptions {
            stdin: Some(input.into()),
            ..Default::default()
        };
        let script = format!("{command} -c mac");
        assert!(
            shell
                .exec_with_options(&script, options.clone())
                .unwrap_err()
                .contains("maxOutputBytes")
        );
        let token = CancellationToken::new();
        token.cancel();
        assert!(
            shell
                .exec_cancellable(&script, options, token)
                .unwrap_err()
                .contains("cancelled")
        );
    }
}
