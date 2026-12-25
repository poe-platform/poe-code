use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn pkcs8_export_matches_recorded_openssh_public_keys() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-pkcs8.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for case in fixture["cases"].as_array().unwrap() {
        let bytes = case["publicKey"].as_str().unwrap().as_bytes();
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/key",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for flags in ["-e -m PKCS8", "-qe -m pkcs8"] {
            let result = shell.exec(&format!("ssh-keygen {flags} -f /key")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, case["stdout"].as_str().unwrap());
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn pkcs8_export_rejects_malformed_public_fields_and_private_input() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-pkcs8.json")).unwrap();
    let mut invalid = Vec::new();
    for case in fixture["cases"].as_array().unwrap() {
        let mut fields = case["publicKey"].as_str().unwrap().split_whitespace();
        let algorithm = fields.next().unwrap();
        let blob = mcp_protocol_rust::formats::base64_decode(fields.next().unwrap()).unwrap();
        let mut trailing = blob.clone();
        trailing.push(0);
        let mut length = blob.clone();
        length[4 + algorithm.len()..8 + algorithm.len()].copy_from_slice(&u32::MAX.to_be_bytes());
        let mut bad_value = blob.clone();
        if algorithm == "ssh-rsa" {
            bad_value[8 + algorithm.len()] = 0x80; // Negative exponent.
        } else {
            // Preserve the SEC1 tag but make both point coordinates zero.
            bad_value[21 + algorithm.len()..].fill(0);
        }
        for bytes in [&blob[..blob.len() - 1], &trailing, &length, &bad_value] {
            invalid.push(format!(
                "{algorithm} {}",
                safe_bash_byte_codec_engine::base::base64_encode(bytes)
            ));
        }
        invalid.push(
            case["publicKey"]
                .as_str()
                .unwrap()
                .replacen(algorithm, "ssh-ed25519", 1),
        );
    }
    let ed: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-randomart.json")).unwrap();
    invalid.push(ed["privateKey"].as_str().unwrap().to_owned());
    invalid.push(ed["publicKey"].as_str().unwrap().to_owned());
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for content in invalid {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/key",
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssh-keygen -e -m PKCS8 -f /key").unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.stderr.contains("PRIVATE KEY"));
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
            content.as_bytes()
        );
    }
}

#[test]
fn pkcs8_export_preserves_errors_limits_permissions_and_files() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-pkcs8.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = fixture["cases"][0]["publicKey"]
        .as_str()
        .unwrap()
        .as_bytes();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/key",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/bad",
        b"ssh-rsa AAAA broken\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in [
        "-e -m PKCS8 -f /bad",
        "-e -m PKCS8 -f /missing",
        "-e -m PKCS8 -f /",
        "-e -m invalid -f /key",
        "-e -f /key -m",
    ] {
        let result = shell.exec(&format!("ssh-keygen {args}")).unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
    let denied = shell.exec("ssh-keygen -e -m PKCS8 -f /key").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 16,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        assert!(
            shell
                .exec("ssh-keygen -e -m PKCS8 -f /key")
                .unwrap_err()
                .contains(error)
        );
    }
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("ssh-keygen -e -m PKCS8 -f /key", Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
        bytes
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/bad", &Default::default())).unwrap(),
        b"ssh-rsa AAAA broken\n"
    );
    assert!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/key.pub",
            &Default::default()
        ))
        .is_err()
    );
}
