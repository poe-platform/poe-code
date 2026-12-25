use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use serde_json::Value;
use std::sync::Arc;

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn fixture() -> Value {
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap();
    fixtures["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["name"] == "ed25519")
        .unwrap()
        .clone()
}

fn shell(public: &[u8], signature: &[u8], payload: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/public".as_slice(), public),
        (b"/signature", signature),
        (b"/payload", payload),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn verifies_recorded_certified_ed25519_signing_subkey() {
    // GnuPG 2.4.4 recorded reference; no native reference process runs in tests.
    let case = fixture();
    let mut shell = shell(
        &decode(case["public"].as_str().unwrap()),
        &decode(case["signature"].as_str().unwrap()),
        &decode(case["payload"].as_str().unwrap()),
    );
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    let verified = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(verified.exit_code, 0, "{}", verified.stderr);
    assert!(!verified.used_typescript_bridge);
    assert_eq!(
        verified.stdout,
        concat!(
            "[GNUPG:] GOODSIG BACA65DEB88715FE Second Identity <second@example.test>\n",
            "[GNUPG:] VALIDSIG A42189C6E0620A9606523067BACA65DEB88715FE 2025-01-01 1735689600 0 4 0 22 10 00 5DEC090666362E339DF987BC94CB7FBF5F9EEDBE\n",
        )
    );
    shell.exec("printf tampered > /payload").unwrap();
    let bad = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_ne!(bad.exit_code, 0);
    assert!(!bad.stdout.contains("GOODSIG"));
    assert!(!bad.stdout.contains("VALIDSIG"));
}

#[test]
fn rejects_unbound_and_uncrosscertified_signing_subkeys() {
    let case = fixture();
    let public = decode(case["public"].as_str().unwrap());
    // Recorded packet boundaries: signing subkey at 429..482, its binding at
    // 482..723, and encryption subkey after 723. The embedded back signature
    // ends at 653 in the binding's unhashed subpackets.
    assert_eq!(&public[482..486], &[0x88, 239, 4, 0x18]);
    let mut unbound = public.clone();
    unbound.drain(482..723);
    let mut corrupt_binding = public.clone();
    corrupt_binding[722] ^= 1;
    let mut corrupt_cross_certification = public.clone();
    corrupt_cross_certification[652] ^= 1;
    for (public, import_code) in [
        (unbound, 2),
        (corrupt_binding, 2),
        (corrupt_cross_certification, 0),
    ] {
        let mut shell = shell(
            &public,
            &decode(case["signature"].as_str().unwrap()),
            &decode(case["payload"].as_str().unwrap()),
        );
        let imported = shell.exec("gpg --batch --import /public").unwrap();
        assert_eq!(imported.exit_code, import_code, "{}", imported.stderr);
        let result = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /payload")
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(!result.stdout.contains("GOODSIG"));
        assert!(!result.stdout.contains("VALIDSIG"));
    }
}

#[test]
fn revoked_certificate_does_not_report_a_good_subkey_signature() {
    let case = fixture();
    let mut public = decode(case["public"].as_str().unwrap());
    // Place the recorded primary-key revocation directly after its key packet.
    public.splice(53..53, decode(case["revocation"].as_str().unwrap()));
    let mut shell = shell(
        &public,
        &decode(case["signature"].as_str().unwrap()),
        &decode(case["payload"].as_str().unwrap()),
    );
    assert_eq!(shell.exec("gpg --import /public").unwrap().exit_code, 0);
    let result = shell
        .exec("gpg --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result
            .stdout
            .contains("[GNUPG:] REVKEYSIG BACA65DEB88715FE ")
    );
    assert!(!result.stdout.contains("GOODSIG"));
}

#[test]
fn primary_key_signatures_still_verify() {
    let record = include_str!("../../safe-bash-command-gpg/tests/openpgp.txt")
        .lines()
        .find(|line| !line.starts_with('#') && !line.is_empty())
        .unwrap();
    let fields: Vec<_> = record.split_whitespace().collect();
    let mut shell = shell(&decode(fields[5]), &decode(fields[7]), &decode(fields[6]));
    assert_eq!(shell.exec("gpg --import /public").unwrap().exit_code, 0);
    let result = shell
        .exec("gpg --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let fingerprint = fields[4].to_uppercase();
    let valid = result
        .stdout
        .lines()
        .find(|line| line.contains("VALIDSIG"))
        .unwrap();
    assert_eq!(valid.split_whitespace().nth(2), Some(fingerprint.as_str()));
    assert_eq!(valid.split_whitespace().last(), Some(fingerprint.as_str()));
}

#[test]
fn subkey_verification_preserves_file_permissions_and_input_budget() {
    let case = fixture();
    let mut shell = shell(
        &decode(case["public"].as_str().unwrap()),
        &decode(case["signature"].as_str().unwrap()),
        &decode(case["payload"].as_str().unwrap()),
    );
    assert_eq!(shell.exec("gpg --import /public").unwrap().exit_code, 0);
    assert_eq!(shell.exec("chmod 000 /payload").unwrap().exit_code, 0);
    let denied = shell.exec("gpg --verify /signature /payload").unwrap();
    assert_eq!(denied.exit_code, 2);
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /payload").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("gpg --verify /signature /payload")
            .unwrap_err()
            .contains("maxInputBytes")
    );
}
