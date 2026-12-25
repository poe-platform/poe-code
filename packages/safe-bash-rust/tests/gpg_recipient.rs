use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{Shell, ShellLimits};
use serde_json::Value;

fn fixture() -> Value {
    // Recorded GnuPG 2.4.4 / libgcrypt 1.10.3 results, using synthetic keys.
    serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/recipient.json"
    ))
    .unwrap()
}

fn decode(value: &Value) -> Vec<u8> {
    value
        .as_str()
        .unwrap()
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn gpg_decrypts_recorded_recipient_messages() {
    let fixture = fixture();
    let (mut shell, fs) = Shell::with_memory_fs();
    for name in ["public", "secret", "message", "seipdMessage"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
            &decode(&fixture[name]),
            &Default::default(),
        ))
        .unwrap();
    }
    assert_eq!(
        shell
            .exec("gpg --batch --import /public")
            .unwrap()
            .exit_code,
        0
    );
    let missing = shell.exec("gpg --batch --decrypt /message").unwrap();
    assert_eq!(missing.exit_code, 2);
    assert!(missing.stdout.is_empty());
    let imported = shell.exec("gpg --batch --import /secret").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    // Public updates and repeated private imports retain the decryption key.
    for path in ["/secret", "/public"] {
        assert_eq!(
            shell
                .exec(&format!("gpg --import {path}"))
                .unwrap()
                .exit_code,
            0
        );
    }
    for (message, plaintext) in [("message", "plaintext"), ("seipdMessage", "seipdPlaintext")] {
        for command in [
            format!("gpg --batch --decrypt /{message}"),
            format!("gpg --batch -d < /{message}"),
        ] {
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{message}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.stdout, fixture[plaintext].as_str().unwrap());
        }
        assert_eq!(
            shell
                .exec(&format!("gpg -d -o /output /{message}"))
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            fixture[plaintext].as_str().unwrap().as_bytes()
        );
    }
}

#[test]
fn gpg_recipient_authentication_precedes_output() {
    let fixture = fixture();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/secret",
        &decode(&fixture["secret"]),
        &Default::default(),
    ))
    .unwrap();
    let imported = shell.exec("gpg --import /secret").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    for name in ["message", "seipdMessage"] {
        let bytes = decode(&fixture[name]);
        let mut tampered = bytes.clone();
        *tampered.last_mut().unwrap() ^= 1;
        for bad in [tampered, bytes[..bytes.len() - 1].to_vec()] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/message",
                &bad,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output",
                b"keep",
                &Default::default(),
            ))
            .unwrap();
            for command in ["gpg -d /message", "gpg --yes -d -o /output /message"] {
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 2, "{name}");
                assert!(result.stdout.is_empty());
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                        .unwrap(),
                    b"keep"
                );
            }
        }
    }
}

#[test]
fn gpg_recipient_obeys_byte_limits_and_filesystem_permissions() {
    let fixture = fixture();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/secret",
        &decode(&fixture["secret"]),
        &Default::default(),
    ))
    .unwrap();
    let imported = shell.exec("gpg --homedir /keys --import /secret").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/message",
        &decode(&fixture["compressedMessage"]),
        &Default::default(),
    ))
    .unwrap();
    let good = shell.exec("gpg --homedir /keys -d /message").unwrap();
    assert_eq!(good.exit_code, 0, "{}", good.stderr);
    assert_eq!(good.stdout, "expanded message\n".repeat(1024));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/output",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        ShellLimits {
            max_output_bytes: 4096,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: 4096,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        for command in [
            "gpg --homedir /keys -d /message",
            "gpg --homedir /keys -d -o /output /message",
        ] {
            let bounded = shell.exec(command).unwrap();
            assert_eq!(bounded.exit_code, 2, "{}", bounded.stderr);
            assert!(bounded.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                    .unwrap(),
                b"keep"
            );
        }
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("gpg --homedir /keys -d /message")
            .unwrap_err()
            .contains("maxInputBytes")
    );
    shell.set_limits(ShellLimits::default());
    for path in [b"/message".as_slice(), b"/keys/keyring.json", b"/output"] {
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            path,
            &FuseAttributes {
                mode: Some(0),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let denied = shell
            .exec("gpg --homedir /keys -d -o /output /message")
            .unwrap();
        assert_eq!(denied.exit_code, 2);
        assert!(denied.stderr.contains("EACCES"), "{}", denied.stderr);
        assert!(denied.stdout.is_empty());
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            path,
            &FuseAttributes {
                mode: Some(0o600),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
    }
}

#[test]
fn gpg_recipient_import_rejects_invalid_secrets_without_changing_keyring() {
    let fixture = fixture();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/public",
        &decode(&fixture["public"]),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        shell
            .exec("gpg --homedir /keys --import /public")
            .unwrap()
            .exit_code,
        0
    );
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/keys/keyring.json",
        &Default::default(),
    ))
    .unwrap();
    let valid = decode(&fixture["secret"]);
    let mut invalid = valid.clone();
    // Alter the primary key's unprotected secret MPI without updating its checksum.
    invalid[60] ^= 1;
    for secret in [invalid, valid[..valid.len() - 1].to_vec()] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/secret",
            &secret,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("gpg --homedir /keys --import /secret").unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/keys/keyring.json",
                &Default::default()
            ))
            .unwrap(),
            original
        );
    }
}

#[test]
fn gpg_recipient_accepts_armor_and_preserves_symmetric_decryption() {
    let fixture = fixture();
    let (mut shell, fs) = Shell::with_memory_fs();
    for (name, label) in [("secret", "PRIVATE KEY BLOCK"), ("message", "MESSAGE")] {
        let bytes = decode(&fixture[name]);
        let armor = format!(
            "-----BEGIN PGP {label}-----\nVersion: fixture\n\n{}\n-----END PGP {label}-----\n",
            safe_bash_byte_codec_engine::base::base64_encode(&bytes)
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
            armor.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let imported = shell.exec("gpg --import < /secret").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    let decrypted = shell.exec("gpg -d /message").unwrap();
    assert_eq!(decrypted.exit_code, 0, "{}", decrypted.stderr);
    assert_eq!(decrypted.stdout, fixture["plaintext"].as_str().unwrap());
    assert_eq!(
        shell
            .exec("printf neighbor | gpg --symmetric --passphrase test -o /symmetric")
            .unwrap()
            .exit_code,
        0
    );
    let symmetric = shell
        .exec("gpg --decrypt --passphrase test /symmetric")
        .unwrap();
    assert_eq!(symmetric.exit_code, 0, "{}", symmetric.stderr);
    assert_eq!(symmetric.stdout, "neighbor");
    let wrong = shell
        .exec("gpg --decrypt --passphrase wrong /symmetric")
        .unwrap();
    assert_eq!(wrong.exit_code, 2);
    assert!(wrong.stdout.is_empty());
}
