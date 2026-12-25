use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn base64url_rejects_standard_alphabet_before_publishing_the_block() {
    // Recorded GNU coreutils 9.7 basenc/b64u_7 and neighboring cases.
    for (encoding, input, flags, expected, status) in [
        ("base64url", "VA/c8A+vSg==", "-d", b"".as_slice(), 1),
        (
            "base64url",
            "VA_c8A-vSg==",
            "-d",
            b"\x54\x0f\xdc\xf0\x0f\xaf\x4a",
            0,
        ),
        (
            "base64",
            "VA/c8A+vSg==",
            "-d",
            b"\x54\x0f\xdc\xf0\x0f\xaf\x4a",
            0,
        ),
        ("base64url", "Zg==+", "-d", b"", 1),
        ("base64url", "Zg==/", "-d", b"", 1),
        ("base64url", "Zg==+/", "-di", b"f", 0),
        ("base64url", "Zg==!", "-d", b"f", 1),
        ("base64", "Zg==_", "-d", b"f", 1),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf %s '{input}' | basenc --{encoding} {flags}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, status, "{encoding} {flags} {input}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{encoding} {flags} {input}"
        );
        assert_eq!(
            result.stderr,
            if status == 0 {
                ""
            } else {
                "basenc: invalid input\n"
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn base64url_rejection_uses_gnu_blocks_instead_of_source_chunks() {
    // GNU basenc fills 5600 raw input bytes per Base64url decode block.
    for forbidden in ['+', '/'] {
        for (prefix, expected) in [
            ("Zg==".repeat(1399), String::new()),
            ("Zg==".repeat(1400), "f".repeat(1400)),
            ("Zg==".repeat(1401), "f".repeat(1400)),
            ("Zg==".repeat(2801), "f".repeat(2800)),
            (format!("Zg=={}", "\n".repeat(5595)), String::new()),
            (format!("Zg=={}", "\n".repeat(5596)), "f".into()),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input",
                format!("{prefix}{forbidden}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for source in [
                "basenc --base64url -d /input",
                "cat /input | basenc --base64url -d",
            ] {
                let result = shell.exec(source).unwrap();
                assert_eq!(result.exit_code, 1);
                assert_eq!(
                    result.stdout,
                    expected,
                    "prefix={}, forbidden={forbidden}, {source}",
                    prefix.len()
                );
                assert_eq!(result.stderr, "basenc: invalid input\n");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn base64url_retains_input_admission_before_filtering_or_buffering() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"Zg==+/",
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 5,
        ..Default::default()
    });
    for flags in ["-d", "-di"] {
        assert!(
            shell
                .exec(&format!("basenc --base64url {flags} /input"))
                .unwrap_err()
                .contains("maxInputBytes")
        );
    }
}
