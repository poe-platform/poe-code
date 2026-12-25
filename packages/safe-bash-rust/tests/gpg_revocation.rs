use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::{ExecutionBudget, MemoryVfs, Shell, ShellLimits};
use std::sync::Arc;

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn write(fs: &MemoryVfs, path: &str, bytes: &[u8]) {
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        path.as_bytes(),
        bytes,
        &Default::default(),
    ))
    .unwrap();
}

fn fixtures() -> serde_json::Value {
    // GnuPG 2.4.4 recordings from synthetic keys; no host GPG or keyring.
    serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap()
}

fn verify(shell: &mut Shell, row: &serde_json::Value, status: &str) {
    let result = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let fingerprint = row["fingerprint"].as_str().unwrap();
    let uid = row["uid"].as_str().unwrap();
    let (algorithm, hash) = match row["name"].as_str().unwrap() {
        "rsa" => (1, 10),
        "ecdsa" => (19, 8),
        name => panic!("unrecorded signature status: {name}"),
    };
    assert_eq!(
        result.stdout,
        format!(
            "[GNUPG:] {status} {} {uid}\n[GNUPG:] VALIDSIG {fingerprint} 2025-01-01 1735689600 0 4 0 {algorithm} {hash} 00 {fingerprint}\n",
            &fingerprint[24..]
        )
    );
}

#[test]
fn gpg_imports_recorded_revocations_and_retains_them_on_reimport() {
    for row in fixtures()["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| matches!(row["name"].as_str(), Some("rsa" | "ecdsa")))
    {
        let (mut shell, fs) = Shell::with_memory_fs();
        for field in ["public", "signature", "payload", "revocation"] {
            write(
                &fs,
                &format!("/{field}"),
                &decode(row[field].as_str().unwrap()),
            );
        }
        let armored = format!(
            "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n{}\n-----END PGP PUBLIC KEY BLOCK-----\n",
            safe_bash_byte_codec_engine::base::base64_encode(&decode(
                row["revocation"].as_str().unwrap()
            ))
        );
        write(&fs, "/revocation.asc", armored.as_bytes());
        let result = shell.exec("gpg --batch --import /public").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        verify(&mut shell, row, "GOODSIG");

        for command in [
            "gpg --batch --import /revocation",
            "gpg --batch --import /revocation.asc",
            "gpg --batch --import /public",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            verify(&mut shell, row, "REVKEYSIG");
        }

        // The certificate itself carries the persisted revocation, including
        // after exporting it and importing into a separate virtual keyring.
        let result = shell.exec("gpg --export > /revoked-public").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell.exec("gpg --homedir /fresh --import /public").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell
            .exec("gpg --homedir /fresh --import /revoked-public")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell
            .exec("gpg --homedir /fresh --status-fd=1 --verify /signature /payload")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.starts_with("[GNUPG:] REVKEYSIG "));
    }
}

#[test]
fn gpg_rejects_unrelated_and_invalid_revocations_without_changing_the_keyring() {
    let fixture = fixtures();
    let rows = fixture["cases"].as_array().unwrap();
    let row = &rows[0];
    let (mut shell, fs) = Shell::with_memory_fs();
    for field in ["public", "signature", "payload", "revocation"] {
        write(
            &fs,
            &format!("/{field}"),
            &decode(row[field].as_str().unwrap()),
        );
    }
    assert_eq!(shell.exec("gpg --import /revocation").unwrap().exit_code, 2);
    assert_eq!(shell.exec("gpg --import /public").unwrap().exit_code, 0);
    let before = shell.exec("gpg --export").unwrap().stdout;
    let mut corrupt = decode(row["revocation"].as_str().unwrap());
    *corrupt.last_mut().unwrap() ^= 1;
    write(&fs, "/corrupt", &corrupt);
    write(
        &fs,
        "/unrelated",
        &decode(rows[1]["revocation"].as_str().unwrap()),
    );
    // A valid prefix must not allow a corrupt trailing signature to be saved.
    let mut mixed = decode(row["revocation"].as_str().unwrap());
    mixed.extend_from_slice(&corrupt);
    write(&fs, "/mixed", &mixed);
    for path in ["/corrupt", "/unrelated", "/mixed", "/signature"] {
        let result = shell.exec(&format!("gpg --import {path}")).unwrap();
        assert_eq!(result.exit_code, 2, "{path}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("gpg --export").unwrap().stdout, before);
        verify(&mut shell, row, "GOODSIG");
    }
}

#[test]
fn gpg_revocation_import_preserves_budgets_and_read_only_authorization() {
    let fixture = fixtures();
    let row = &fixture["cases"][1];
    let (mut shell, fs) = Shell::with_memory_fs();
    for field in ["public", "signature", "payload", "revocation"] {
        write(
            &fs,
            &format!("/{field}"),
            &decode(row[field].as_str().unwrap()),
        );
    }
    assert_eq!(shell.exec("gpg --import /public").unwrap().exit_code, 0);
    let before = shell.exec("gpg --export").unwrap().stdout;
    let readonly = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: Arc::new(fs.fuse()),
        read_only: true,
    }])
    .unwrap();
    for (readonly_view, limits, error) in [
        (true, ShellLimits::default(), "EROFS"),
        (
            false,
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            false,
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let memory = fs.fuse();
        let result = try_run_archive_command(
            "gpg",
            &["--import".into(), "/revocation".into()],
            "",
            "/",
            &Default::default(),
            if readonly_view { &readonly } else { &memory },
            &ExecutionBudget::new(limits, None),
        )
        .unwrap();
        assert_eq!(result.exit_code, 2, "{}", result.stderr);
        assert!(result.stderr.contains(error), "{}", result.stderr);
        assert_eq!(shell.exec("gpg --export").unwrap().stdout, before);
        verify(&mut shell, row, "GOODSIG");
    }
}

#[test]
fn gpg_public_reimport_retains_generated_private_key() {
    let (mut shell, _) = Shell::with_memory_fs();
    for command in [
        "gpg --quick-generate-key Alice",
        "gpg --export > /public",
        "gpg --import /public",
        "printf payload > /payload",
        "gpg --detach-sign /payload",
        "gpg --status-fd=1 --verify /payload.sig /payload",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
}
