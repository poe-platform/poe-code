use safe_bash_rust::vfs::bytes_to_stream_string;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sha224_matches_recorded_openssl_outputs() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = b"abc\x00\xff\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();

    // Recorded OpenSSL outputs; maintained tests do not invoke external tools.
    let digest = "1239a84fb0a8d253db5f77b93d7ca65fe85d368fdd8f8221d00f00e5";
    let binary = b"\x12\x39\xa8\x4f\xb0\xa8\xd2\x53\xdb\x5f\x77\xb9\x3d\x7c\xa6\x5f\xe8\x5d\x36\x8f\xdd\x8f\x82\x21\xd0\x0f\x00\xe5";
    for (command, expected) in [
        (
            "openssl dgst -sha224",
            format!("SHA2-224(stdin)= {digest}\n"),
        ),
        ("openssl sha224 -r", format!("{digest} *stdin\n")),
        (
            "openssl dgst -sha224 -binary",
            bytes_to_stream_string(binary),
        ),
        (
            "openssl sha224 -binary -hex",
            format!("SHA2-224(stdin)= {digest}\n"),
        ),
        (
            "openssl dgst -sha224 /input",
            format!("SHA2-224(/input)= {digest}\n"),
        ),
        (
            "openssl dgst -sha224 -hmac key",
            "SHA2-224(stdin)= e767d62b5e6ece3dabe1d3e96c88f51f827dc9521f424171c795c5f4\n".into(),
        ),
        (
            "openssl dgst -sha256",
            "SHA2-256(stdin)= de33ba99666d0edea7bbebc3ea6c15a2e08f42d307a70372cb7fa7112737ce31\n"
                .into(),
        ),
        ("openssl sha224 -binary -out /digest /input", String::new()),
    ] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/digest", &Default::default())).unwrap(),
        binary
    );

    let invalid = shell.exec("openssl dgst -sha224 -unknown").unwrap();
    assert_eq!(invalid.exit_code, 1);
    assert_eq!(invalid.stdout, "");
    assert_eq!(invalid.stderr, "openssl: unknown option: -unknown\n");
}
