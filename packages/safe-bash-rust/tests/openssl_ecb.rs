use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn aes_128_ecb_matches_recorded_openssl_ciphertext_and_decryption() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded OpenSSL output with a fixed synthetic key and binary stdin.
    let plaintext = b"synthetic plaintext\x00\xff";
    let ciphertext = b"\x98\xbd6\xee\x1d\x14\x12\xf6\x11\x84\x80b\xa2Ox-\x149\\\x96_\xc8\xb7V\xd3\x8d\n\xc7\x84\"=U";
    let padding_block = b"\x68\x43\x4d\x37\xd7\xf6\x9f\x0e\x03\xb7\x5b\xb1\x5b\xc9\x4b\x6c";
    let aligned_ciphertext = [&ciphertext[..16], padding_block.as_slice()].concat();
    for (flags, input, encrypted) in [
        ("", plaintext.as_slice(), ciphertext.as_slice()),
        ("", b"".as_slice(), padding_block.as_slice()),
        ("", &plaintext[..16], aligned_ciphertext.as_slice()),
        ("-nopad", &plaintext[..16], &ciphertext[..16]),
        ("-nopad", b"".as_slice(), b"".as_slice()),
    ] {
        for (direction, input, expected) in [("-e", input, encrypted), ("-d", encrypted, input)] {
            let result = shell
                .exec_with_options(
                    &format!(
                        "openssl enc -aes-128-ecb {direction} {flags} -K {}",
                        "01".repeat(16)
                    ),
                    ExecOptions {
                        stdin: Some(safe_bash_rust::vfs::bytes_to_stream_string(input)),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                expected
            );
        }
    }
}

#[test]
fn aes_128_ecb_rejects_invalid_blocks_padding_and_keys_as_command_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, key, input, message) in [
        (
            "-nopad",
            "01".repeat(16),
            vec![0; 15],
            "wrong final block length",
        ),
        (
            "-nopad -d",
            "01".repeat(16),
            vec![0; 17],
            "wrong final block length",
        ),
        ("-d", "01".repeat(16), vec![], "bad decrypt"),
        ("-d", "01".repeat(16), vec![0; 16], "bad decrypt"),
        ("", "01".repeat(15), vec![], "key must contain 16 bytes"),
        ("", "01".repeat(24), vec![], "key must contain 16 bytes"),
        ("", "01".repeat(32), vec![], "key must contain 16 bytes"),
        ("", "gg".repeat(16), vec![], "invalid hex value"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("openssl enc -aes-128-ecb {flags} -K {key}"),
                ExecOptions {
                    stdin: Some(safe_bash_rust::vfs::bytes_to_stream_string(&input)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.starts_with(&format!("openssl: {message}")),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
    // A malformed invocation must leave the native shell usable.
    assert_eq!(shell.exec("printf recovered").unwrap().stdout, "recovered");
}

#[test]
fn aes_128_ecb_honors_execution_budgets() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = format!("openssl enc -aes-128-ecb -K {}", "01".repeat(16));
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 15,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 0,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        shell.set_limits(limits);
        let error = match shell.exec(&command) {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{diagnostic}: {result:?}");
                assert_eq!(result.stdout, "");
                result.stderr
            }
        };
        assert!(error.contains(diagnostic), "{error}");
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert_eq!(shell.exec(&command).unwrap().exit_code, 0);
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(&command, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}
