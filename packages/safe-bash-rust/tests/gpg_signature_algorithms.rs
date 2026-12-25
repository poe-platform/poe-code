use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn check_verification(
    public: &str,
    signature: &str,
    payload: &str,
    status: &str,
    diagnostics: &str,
) {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, hex) in [
        (b"/public".as_slice(), public),
        (b"/signature".as_slice(), signature),
        (b"/payload".as_slice(), payload),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &decode(hex),
            &Default::default(),
        ))
        .unwrap();
    }
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    assert!(!imported.used_typescript_bridge);
    let command = "gpg --batch --status-fd=1 --verify /signature /payload";
    let good = shell.exec(command).unwrap();
    eprintln!("{}{}", good.stdout, good.stderr);
    assert_eq!(good.exit_code, 0, "{}", good.stderr);
    assert!(!good.used_typescript_bridge);
    assert_eq!(good.stdout, status);
    assert_eq!(good.stderr, diagnostics);

    // Altering the signed bytes must still fail cryptographic validation.
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/payload",
        b"tampered",
        &Default::default(),
    ))
    .unwrap();
    let bad = shell.exec(command).unwrap();
    assert_eq!(bad.exit_code, 1, "{}", bad.stderr);
    assert!(!bad.used_typescript_bridge);
    assert!(!bad.stdout.contains("VALIDSIG"), "{}", bad.stdout);
    assert!(!bad.stdout.contains("GOODSIG"), "{}", bad.stdout);
    assert!(bad.stderr.contains("BAD signature"), "{}", bad.stderr);
}

#[test]
fn gpg_validsig_reports_rsa_and_ecdsa_algorithms() {
    // GnuPG 2.4.4 recordings: synthetic keys, detached signatures, and payloads.
    // No reference executable or host keyring is used by this test.
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap();
    for (name, algorithm, label, hash) in [("rsa", 1, "RSA", 10), ("ecdsa", 19, "ECDSA", 8)] {
        let row = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == name)
            .unwrap();
        let fp = row["fingerprint"].as_str().unwrap();
        let kid = &fp[24..];
        let uid = row["uid"].as_str().unwrap();
        check_verification(
            row["public"].as_str().unwrap(),
            row["signature"].as_str().unwrap(),
            row["payload"].as_str().unwrap(),
            &format!(
                "[GNUPG:] GOODSIG {kid} {uid}\n[GNUPG:] VALIDSIG {fp} 2025-01-01 1735689600 0 4 0 {algorithm} {hash} 00 {fp}\n"
            ),
            &format!(
                "gpg: Signature made using {label} key {kid}\ngpg: Good signature from \"{uid}\" [unknown]\n"
            ),
        );
    }
}

#[test]
fn gpg_validsig_preserves_recorded_eddsa_metadata() {
    // Portable Ed25519 primary-key fixture, independently checked with GnuPG.
    let row: Vec<_> = include_str!("../../safe-bash-command-gpg/tests/openpgp.txt")
        .lines()
        .find(|line| !line.starts_with('#'))
        .unwrap()
        .split_whitespace()
        .collect();
    check_verification(
        row[5],
        row[7],
        row[6],
        "[GNUPG:] GOODSIG CF6AD50665C28842 Alice <alice@example.test>\n[GNUPG:] VALIDSIG BBDD6BD936A8220937FFB812CF6AD50665C28842 2023-11-14 1700000001 0 4 0 22 8 00 BBDD6BD936A8220937FFB812CF6AD50665C28842\n",
        "gpg: Signature made using EDDSA key CF6AD50665C28842\ngpg: Good signature from \"Alice <alice@example.test>\" [unknown]\n",
    );
}
