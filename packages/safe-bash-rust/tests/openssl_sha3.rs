use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn openssl_sha3_matches_recorded_openssl_text_and_binary_digests() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // OpenSSL reference outputs for the exact bytes abc\x00\xff\n.
    for (algorithm, expected) in [
        (
            "sha3-256",
            "56a5811fec335cabce2fccb9a2d9b9b9d2bd83fc1c323dc995e3eb1cae9da828",
        ),
        (
            "sha3-512",
            "cade4f4d5e46c3ea5e19278ba2319850d93f6e21a44abb77228ef2af2b6926e67bd16661e3b01a896ddf265a670182bc55c1fcbbf327f9be47a0b9f893de40c8",
        ),
    ] {
        for flags in ["", "-binary", "-r", "-binary -hex"] {
            let result = shell
                .exec(&format!(
                    r"printf 'abc\000\377\n' | openssl dgst -{algorithm} {flags}"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{algorithm} {flags}: {}",
                result.stderr
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            if flags == "-binary" {
                let expected: Vec<u8> = (0..expected.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&expected[i..i + 2], 16).unwrap())
                    .collect();
                assert_eq!(stream_string_to_bytes(&result.stdout), expected);
            } else {
                let stdout = if flags == "-r" {
                    format!("{expected} *stdin\n")
                } else {
                    format!("{}(stdin)= {expected}\n", algorithm.to_uppercase())
                };
                assert_eq!(result.stdout, stdout, "{algorithm} {flags}");
            }
        }
    }
    let invalid = shell.exec("openssl dgst -sha3-256 -unknown").unwrap();
    assert_eq!(invalid.exit_code, 1);
    assert_eq!(invalid.stdout, "");
    assert_eq!(invalid.stderr, "openssl: unknown option: -unknown\n");
    assert!(!invalid.used_typescript_bridge);
}
