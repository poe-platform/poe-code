use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn check_keys(kind: &str) {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-fingerprints.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let key = case["key"].as_str().unwrap();
        if !key.starts_with(kind) {
            continue;
        }
        let (mut shell, storage) = Shell::with_memory_fs();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/key.pub",
            key.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssh-keygen -l -f /key.pub").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap());
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key.pub", &Default::default())).unwrap(),
            key.as_bytes()
        );
    }
}

#[test]
fn rsa_fingerprints_match_openssh() {
    check_keys("ssh-rsa");
}

#[test]
fn ecdsa_fingerprints_match_openssh() {
    check_keys("ecdsa-");
}

#[test]
fn ed25519_fingerprints_match_openssh() {
    check_keys("ssh-ed25519");
}

#[test]
fn malformed_public_keys_are_rejected_without_writes() {
    use safe_bash_byte_codec_engine::base::base64_encode;
    let field = |value: &[u8]| [(value.len() as u32).to_be_bytes().as_slice(), value].concat();
    let rsa = field(b"ssh-rsa");
    let ec = field(b"ecdsa-sha2-nistp256");
    let ed = field(b"ssh-ed25519");
    for (kind, blob) in [
        ("ssh-rsa", [rsa.clone(), field(&[1, 0, 1])].concat()),
        (
            "ssh-rsa",
            [rsa.clone(), field(&[0x80]), field(&[1])].concat(),
        ),
        (
            "ssh-rsa",
            [rsa.clone(), field(&[1, 0, 1]), field(&[])].concat(),
        ),
        ("ssh-rsa", [rsa, field(&[1, 0, 1]), field(&[0x80])].concat()),
        (
            "ecdsa-sha2-nistp256",
            [ec.clone(), field(b"nistp384"), field(&[4; 65])].concat(),
        ),
        (
            "ecdsa-sha2-nistp256",
            [ec.clone(), field(b"nistp256"), field(&[4; 64])].concat(),
        ),
        (
            "ecdsa-sha2-nistp256",
            [ec, field(b"nistp256"), field(&[4; 65])].concat(),
        ),
        ("ssh-ed25519", [ed.clone(), field(&[7; 31])].concat()),
        (
            "ssh-ed25519",
            [ed.clone(), field(&[7; 32]), vec![0]].concat(),
        ),
        ("ssh-rsa", [ed, field(&[7; 32])].concat()),
        ("ssh-rsa", vec![255; 4]),
    ] {
        let key = format!("{kind} {} malformed\n", base64_encode(&blob).trim());
        let (mut shell, storage) = Shell::with_memory_fs();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/key.pub",
            key.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssh-keygen -l -f /key.pub").unwrap();
        assert_eq!(result.exit_code, 255, "{kind}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "ssh-keygen: not a public key file: /key.pub\n"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key.pub", &Default::default())).unwrap(),
            key.as_bytes()
        );
    }
}

#[test]
fn fingerprint_reads_preserve_cancellation_and_input_limits() {
    use safe_bash_rust::commands::archive::try_run_archive_command;
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-fingerprints.json")).unwrap();
    let key = fixture["cases"][1]["key"].as_str().unwrap();
    let (_, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key.pub",
        key.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for cancelled in [false, true] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: key.len() - 1,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "ssh-keygen",
            &["-l".into(), "-f".into(), "/key.pub".into()],
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(
            result.stderr.contains(if cancelled {
                "cancelled"
            } else {
                "maxInputBytes"
            }),
            "{}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key.pub", &Default::default())).unwrap(),
            key.as_bytes()
        );
    }
}

#[test]
fn fingerprint_reads_require_filesystem_authorization() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-fingerprints.json")).unwrap();
    let key = fixture["cases"][1]["key"].as_str().unwrap();
    let (mut shell, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key.pub",
        key.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(shell.exec("chmod 000 /key.pub").unwrap().exit_code, 0);
    let result = shell.exec("ssh-keygen -l -f /key.pub").unwrap();
    assert_eq!(result.exit_code, 255, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("EACCES"), "{}", result.stderr);
    assert_eq!(shell.exec("chmod 600 /key.pub").unwrap().exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/key.pub", &Default::default())).unwrap(),
        key.as_bytes()
    );
}
