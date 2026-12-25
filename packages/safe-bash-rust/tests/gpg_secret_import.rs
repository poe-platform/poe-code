use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::Value;
use std::sync::Arc;

fn fixtures() -> Value {
    // Synthetic GnuPG 2.4.4 records; maintained tests never invoke a host GPG.
    serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap()
}

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn imports_recorded_secret_keys_signs_and_exports_only_public_packets() {
    for case in fixtures()["cases"].as_array().unwrap() {
        for armored in [false, true] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let secret = decode(case["secret"].as_str().unwrap());
            let public = decode(case["public"].as_str().unwrap());
            let payload = decode(case["payload"].as_str().unwrap());
            let input = if armored {
                format!("-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n{}\n-----END PGP PRIVATE KEY BLOCK-----\n",
                    safe_bash_byte_codec_engine::base::base64_encode(&secret)).into_bytes()
            } else {
                secret
            };
            for (path, bytes) in [
                (b"/secret".as_slice(), &input),
                (b"/public", &public),
                (b"/data", &payload),
            ] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            // Also exercise upgrading a previously imported public certificate.
            if armored {
                let result = shell
                    .exec("gpg --homedir /keys --batch --import /public")
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(
                    shell
                        .exec("gpg --homedir /keys --list-secret-keys")
                        .unwrap()
                        .stdout,
                    ""
                );
                assert_eq!(
                    shell
                        .exec("gpg --homedir /keys -b /data")
                        .unwrap()
                        .exit_code,
                    2
                );
            }
            let result = shell
                .exec("gpg --homedir /keys --batch --import /secret")
                .unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{} armored={armored}: {}",
                case["name"], result.stderr
            );
            assert!(!result.used_typescript_bridge);
            let fp = case["fingerprint"].as_str().unwrap();
            for command in [
                format!("gpg --homedir /keys --batch --output /export --export {fp}"),
                format!(
                    "gpg --homedir /keys --batch --status-fd 2 -u {fp} --output /sig --detach-sign /data"
                ),
                "gpg --homedir /verify --batch --import /export".into(),
                "gpg --homedir /verify --batch --verify /sig /data".into(),
            ] {
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert!(!result.used_typescript_bridge);
                if command.contains("--detach-sign") {
                    let algorithms = match case["name"].as_str().unwrap() {
                        "rsa" => "1 8",
                        "ecdsa" => "19 8",
                        "ecdsa384" => "19 9",
                        "ecdsa521" => "19 10",
                        "ed25519" => "22 8",
                        other => panic!("unexpected fixture: {other}"),
                    };
                    assert!(
                        result
                            .stderr
                            .starts_with(&format!("[GNUPG:] SIG_CREATED D {algorithms} 00 "))
                    );
                }
            }
            let exported =
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/export", &Default::default()))
                    .unwrap();
            // Packet framing may be normalized; certified public bodies must match.
            let expected = safe_bash_command_gpg::read_certificate(&mut public.as_slice()).unwrap();
            let mut rest = exported.as_slice();
            let actual = safe_bash_command_gpg::read_certificate(&mut rest).unwrap();
            assert!(rest.is_empty());
            assert_eq!(actual.public, expected.public);
            assert_eq!(actual.uid, expected.uid);
            assert_eq!(actual.fingerprint, expected.fingerprint);
            let signature =
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/sig", &Default::default())).unwrap();
            assert!(
                safe_bash_command_gpg::verify_message(
                    &signature,
                    &actual.fingerprint,
                    &actual.public,
                    |hash| hash.update(&payload)
                )
                .is_some()
            );
            // A later public import must never discard the secret material.
            assert_eq!(
                shell
                    .exec("gpg --homedir /keys --import /public")
                    .unwrap()
                    .exit_code,
                0
            );
            assert_eq!(
                shell
                    .exec("gpg --homedir /keys --output /sig2 -b /data")
                    .unwrap()
                    .exit_code,
                0
            );
            assert_eq!(
                shell
                    .exec("gpg --homedir /verify --output /forged -b /data")
                    .unwrap()
                    .exit_code,
                2
            );
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/data",
                b"tampered",
                &Default::default(),
            ))
            .unwrap();
            assert_ne!(
                shell
                    .exec("gpg --homedir /verify --verify /sig /data")
                    .unwrap()
                    .exit_code,
                0
            );
            let mode = shell.exec("stat -c %a /keys/keyring.json").unwrap();
            assert_eq!(mode.stdout.trim(), "600");
        }
    }
}

#[test]
fn rejects_protected_corrupt_and_truncated_secrets_without_changing_keyring() {
    let fixture = fixtures();
    let case = &fixture["cases"][2];
    let secret = decode(case["secret"].as_str().unwrap());
    let public = decode(case["public"].as_str().unwrap());
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/public",
        &public,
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
    let before = run_fuse_future(read_fuse_file(
        fs.as_ref(),
        b"/keys/keyring.json",
        &Default::default(),
    ))
    .unwrap();
    // This recorded Ed25519 primary packet has an old-format two-byte header
    // and 51 public-body bytes, followed by S2K usage, secret MPI, checksum.
    let mut protected = secret.clone();
    assert_eq!(protected[53], 0);
    protected[53] = 254;
    let mut corrupt = secret.clone();
    corrupt[60] ^= 1;
    for bytes in [&protected[..], &corrupt, &secret[..secret.len() - 1]] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/secret",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("gpg --homedir /keys --import /secret").unwrap();
        assert_eq!(result.exit_code, 2, "{}", result.stderr);
        assert!(result.stderr.contains("unsupported") || result.stderr.contains("invalid"));
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/keys/keyring.json",
                &Default::default()
            ))
            .unwrap(),
            before
        );
    }
}

#[test]
fn secret_import_preserves_permissions_and_resource_limits() {
    let secret = decode(fixtures()["cases"][2]["secret"].as_str().unwrap());
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/secret",
        &secret,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(shell.exec("chmod 000 /secret").unwrap().exit_code, 0);
    let denied = shell.exec("gpg --homedir /keys --import /secret").unwrap();
    assert_eq!(denied.exit_code, 2);
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /secret").unwrap().exit_code, 0);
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
                .exec("gpg --homedir /keys --import /secret")
                .unwrap_err()
                .contains(error)
        );
        assert!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/keys/keyring.json",
                &Default::default()
            ))
            .is_err()
        );
    }
}
