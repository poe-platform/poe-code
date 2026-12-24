use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn blake2b512_matches_recorded_openssl_outputs() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded OpenSSL outputs; maintained tests never invoke external tools.
    for (input, digest) in [
        (
            b"abc\x00\xff\n".as_slice(),
            "f2610989a6c121f5e1b2aad604dea8808abe112ebd55b387ed513ed382fe6a709048317badfa982588e4e993516b4a6520b682c2ec0e526f58c58db6bb799a4d",
        ),
        (
            b"".as_slice(),
            "786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce",
        ),
    ] {
        for flags in ["", "-r", "-binary", "-binary -hex"] {
            let result = shell
                .exec_with_options(
                    &format!("openssl dgst -blake2b512 {flags}"),
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(input)),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
            assert_eq!(result.stderr, "");
            if flags == "-binary" {
                let expected: Vec<u8> = (0..digest.len())
                    .step_by(2)
                    .map(|index| u8::from_str_radix(&digest[index..index + 2], 16).unwrap())
                    .collect();
                assert_eq!(expected.len(), 64);
                assert_eq!(stream_string_to_bytes(&result.stdout), expected);
            } else {
                let expected = if flags == "-r" {
                    format!("{digest} *stdin\n")
                } else {
                    format!("BLAKE2B-512(stdin)= {digest}\n")
                };
                assert_eq!(result.stdout, expected, "{flags}");
            }
        }
    }
    let sha256 = shell
        .exec_with_options(
            "openssl dgst -sha256",
            ExecOptions {
                stdin: Some(bytes_to_stream_string(b"abc\x00\xff\n")),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(sha256.exit_code, 0, "{}", sha256.stderr);
    assert_eq!(sha256.stderr, "");
    assert_eq!(
        sha256.stdout,
        "SHA2-256(stdin)= de33ba99666d0edea7bbebc3ea6c15a2e08f42d307a70372cb7fa7112737ce31\n"
    );
    assert!(!sha256.used_typescript_bridge);
    let invalid = shell.exec("openssl dgst -blake2b512 -unknown").unwrap();
    assert_eq!(invalid.exit_code, 1);
    assert_eq!(invalid.stdout, "");
    assert_eq!(invalid.stderr, "openssl: unknown option: -unknown\n");
    assert!(!invalid.used_typescript_bridge);
}
