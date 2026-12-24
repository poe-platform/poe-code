use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_xpm_matches_recorded_qrencode_4_1_1_pixels_and_rendering() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Complete output hashes from libqrencode 4.1.1 cover the encoded matrix,
    // scaling, quiet zone, RGB colors (alpha is ignored), and row terminators.
    // Reference commands are never run by this test.
    for (args, expected) in [
        (
            "-m 1 'HELLO 123'",
            "46e36d56ec9ffbd0d737f06e36c24ae037eb8e828c8f8596317eec0d0de15182",
        ),
        (
            "hello",
            "341562cf8a5fb162e45fbf9521a81467acf8b763949341fe5296eebbc721b521",
        ),
        (
            "-s 2 -m 1 --foreground=A1B2C300 --background=12345680 hello",
            "63035b98433e8505d4bdfb1405186f3c7ce5477e6e916c03c0cedf2650790fd9",
        ),
        (
            "--micro -s 1 -m 1 12345",
            "8254b6e8858c661bbc57bfe77963c11397333461e079358440fe34cfc1922465",
        ),
        (
            "--micro -s 1 -m 0 12345",
            "7d774198d9ba7688d5974d2ca0528bc11ab6af8480e9342295687247fb1c960c",
        ),
    ] {
        let result = shell.exec(&format!("qrencode -t xpm {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let hash: String = sha256_bytes(result.stdout.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(hash, expected, "{args}");
    }
    assert!(
        shell
            .exec("qrencode --help")
            .unwrap()
            .stdout
            .contains("XPM")
    );
}

#[test]
fn native_xpm_writes_single_and_numbered_structured_files() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, files) in [
        (
            "qrencode --type=XPM -o /qr.xpm hello".to_owned(),
            vec![(
                "/qr.xpm",
                "341562cf8a5fb162e45fbf9521a81467acf8b763949341fe5296eebbc721b521",
            )],
        ),
        (
            format!(
                "printf '{}' | qrencode -t XPM -S -v 1 -8 -s 1 -m 1 -o /parts.XPM",
                "x".repeat(40)
            ),
            vec![
                (
                    "/parts-01.XPM",
                    "3ce0f69ee8146a2fe2a2059104e3ceb47379fde8eabcb7740ae02ec22de127ed",
                ),
                (
                    "/parts-02.XPM",
                    "867765164a8d1581b61a9914e9d419a2b65c38b889b635156d83ca4a2947e90d",
                ),
                (
                    "/parts-03.XPM",
                    "a19c0271acebde8bda1a9fe59c7219251e5ea09334bfec095b36e31830396b54",
                ),
            ],
        ),
    ] {
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        for (path, expected) in files {
            let bytes = run_fuse_future(read_fuse_file(
                fs.as_ref(),
                path.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let hash: String = sha256_bytes(&bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            assert_eq!(hash, expected, "{path}");
        }
    }
    for absent in ["/parts.XPM", "/parts-04.XPM"] {
        assert!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                absent.as_bytes(),
                &Default::default()
            ))
            .is_err()
        );
    }
}

#[test]
fn native_xpm_bounds_scaled_output_before_writing() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for options in [
        "-s 1000000",
        "-m 2147483647",
        "-s 2147483647 -m 2147483647",
        "-s 200",
    ] {
        for destination in ["-", "/large.xpm"] {
            let result = shell
                .exec(&format!("qrencode -t XPM {options} -o {destination} hello"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{options}");
            assert_eq!(result.stderr, "qrencode: QR output exceeds memory budget\n");
            assert!(result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
            assert!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/large.xpm",
                    &Default::default()
                ))
                .is_err()
            );
        }
    }
}

#[test]
fn native_xpm_honors_shell_limits_and_preserves_existing_output() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf KEEP > /saved.xpm").unwrap().exit_code, 0);
    for (limits, args, message) in [
        (
            ShellLimits {
                max_memory_bytes: 3 * 1024 * 1024,
                ..Default::default()
            },
            "-s 30",
            "memory budget",
        ),
        (
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
            "",
            "byte limit",
        ),
    ] {
        shell.set_limits(limits);
        for destination in ["-", "/saved.xpm"] {
            let result = shell
                .exec(&format!("qrencode -t XPM {args} -o {destination} hello"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{}", result.stderr);
            assert_eq!(
                result.stderr,
                format!("qrencode: QR output exceeds {message}\n")
            );
            assert!(result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/saved.xpm",
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
        }
    }
}
