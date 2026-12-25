use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::Value;
use std::sync::Arc;

fn derive(private: &str, options: &str) -> safe_bash_rust::ExecOutput {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key",
        private.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key.pub",
        b"keep public key",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(storage.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("ssh-keygen -y -f /key {options}"))
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
        private.as_bytes()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/key.pub", &Default::default())).unwrap(),
        b"keep public key"
    );
    result
}

#[test]
fn derives_recorded_rsa_and_all_ecdsa_public_keys() {
    // Synthetic OpenSSH records shared with the software-key signature tests.
    // No host reference command or host filesystem is used by this test.
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/sshsig-software-keys.json"
    ))
    .unwrap();
    for (kind, record) in records.as_object().unwrap() {
        let result = derive(record["privateKey"].as_str().unwrap(), "");
        assert_eq!(result.exit_code, 0, "{kind}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{kind}");
        assert_eq!(
            result.stdout,
            record["publicKey"].as_str().unwrap(),
            "{kind}"
        );
    }
}

#[test]
fn derives_recorded_ed25519_public_key() {
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-inspection.json"
    ))
    .unwrap();
    let result = derive(records["files"]["ca"].as_str().unwrap(), "");
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, records["files"]["ed.pub"].as_str().unwrap());
    assert_eq!(result.stderr, "");
}

#[test]
fn derives_encrypted_software_keys_only_with_the_correct_passphrase() {
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-lifecycle.json"
    ))
    .unwrap();
    for record in records["cases"].as_array().unwrap() {
        let private = record["privateKey"].as_str().unwrap();
        for options in ["", "-P wrong"] {
            let result = derive(private, options);
            assert_ne!(result.exit_code, 0);
            assert_eq!(result.stdout, "");
        }
        let result = derive(
            private,
            &format!("-P {}", records["password"].as_str().unwrap()),
        );
        assert_eq!(result.exit_code, 0, "{}: {}", record["type"], result.stderr);
        assert_eq!(result.stdout, record["publicKey"].as_str().unwrap());
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn rejects_corrupted_private_key_records() {
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-inspection.json"
    ))
    .unwrap();
    let (_, original) = safe_bash_byte_codec_engine::pem::decode(
        records["files"]["ca"].as_str().unwrap().as_bytes(),
    )
    .unwrap();
    // Ed25519 record: outer public key, checkints, inner public key, private
    // field length, private seed, repeated public key, and padding must agree.
    for offset in [70, 98, 126, 160, 170, 195, original.len() - 1] {
        let mut bytes = original.clone();
        bytes[offset] ^= 1;
        let encoded = safe_bash_byte_codec_engine::base::base64_encode(&bytes);
        let private = format!(
            "-----BEGIN OPENSSH PRIVATE KEY-----\n{encoded}\n-----END OPENSSH PRIVATE KEY-----\n"
        );
        let result = derive(&private, "");
        assert_ne!(result.exit_code, 0, "corruption at {offset}");
        assert_eq!(result.stdout, "", "corruption at {offset}");
    }
}

#[test]
fn rejects_excessive_bcrypt_work_before_decryption() {
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-lifecycle.json"
    ))
    .unwrap();
    let (_, mut bytes) = safe_bash_byte_codec_engine::pem::decode(
        records["cases"][0]["privateKey"]
            .as_str()
            .unwrap()
            .as_bytes(),
    )
    .unwrap();
    // The recorded key has a 16-byte bcrypt salt, followed by its round count.
    bytes[63..67].copy_from_slice(&65_u32.to_be_bytes());
    let encoded = safe_bash_byte_codec_engine::base::base64_encode(&bytes);
    let private = format!(
        "-----BEGIN OPENSSH PRIVATE KEY-----\n{encoded}\n-----END OPENSSH PRIVATE KEY-----\n"
    );
    let result = derive(&private, "-P fixture-password");
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert!(
        result.stderr.contains("bcrypt limit of 64 rounds"),
        "{}",
        result.stderr
    );
}

#[test]
fn private_key_reads_preserve_cancellation_and_resource_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    let records: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/sshsig-software-keys.json"
    ))
    .unwrap();
    let private = records["rsa"]["privateKey"].as_str().unwrap().as_bytes();
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(&fs, b"/key", private, &Default::default())).unwrap();
    let mut shell = Shell::new(
        Arc::new(storage.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for scenario in ["cancel", "input", "memory", "filesystem", "permission"] {
        if scenario == "permission" {
            assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
        }
        let mut limits = ShellLimits::default();
        match scenario {
            "input" => limits.max_input_bytes = private.len() - 1,
            "memory" => limits.max_memory_bytes = 1,
            "filesystem" => limits.max_filesystem_operations = 0,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if scenario == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = safe_bash_rust::commands::archive::try_run_archive_command(
            "ssh-keygen",
            &["-y".into(), "-f".into(), "/key".into()],
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{scenario}");
        assert_eq!(result.stdout, "", "{scenario}");
        assert!(!result.stderr.is_empty(), "{scenario}");
        if scenario == "permission" {
            assert!(result.stderr.contains("EACCES"), "{}", result.stderr);
            assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
            private
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
