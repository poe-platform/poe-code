use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn unhex(value: &str) -> Vec<u8> {
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn gpg_missing_keys_match_recorded_gnupg_status() {
    // GnuPG 2.4.4 reference, synthetic keys from the shared format fixtures.
    // No host GPG process or host keyring is used by this test.
    let fixtures: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap();
    for (name, status) in [
        (
            "rsa",
            "[GNUPG:] ERRSIG E9147C89259ACDF5 1 10 00 1735689600 9 AAB2B7AAFBC3A8216972CB11E9147C89259ACDF5\n[GNUPG:] NO_PUBKEY E9147C89259ACDF5\n",
        ),
        (
            "ed25519",
            "[GNUPG:] ERRSIG BACA65DEB88715FE 22 10 00 1735689600 9 A42189C6E0620A9606523067BACA65DEB88715FE\n[GNUPG:] NO_PUBKEY BACA65DEB88715FE\n",
        ),
    ] {
        let fixture = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == name)
            .unwrap();
        let (mut shell, fs) = Shell::with_memory_fs();
        for field in ["signature", "payload"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{field}").as_bytes(),
                &unhex(fixture[field].as_str().unwrap()),
                &Default::default(),
            ))
            .unwrap();
        }
        for fd in ["1", "2", "-1"] {
            let result = shell
                .exec(&format!(
                    "gpg --batch --status-fd={fd} --verify /signature /payload"
                ))
                .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 2, "{name}, fd {fd}: {}", result.stderr);
            assert!(result.stderr.contains("No public key"), "{}", result.stderr);
            assert!(!result.stderr.contains("BAD signature"));
            assert_eq!(result.stdout, if fd == "1" { status } else { "" });
            let stderr_status: String = result
                .stderr
                .lines()
                .filter(|line| line.starts_with("[GNUPG:]"))
                .map(|line| format!("{line}\n"))
                .collect();
            assert_eq!(stderr_status, if fd == "2" { status } else { "" });
        }
        let quiet = shell
            .exec("gpg --batch --verify /signature /payload")
            .unwrap();
        assert_eq!(quiet.exit_code, 2);
        assert!(quiet.stdout.is_empty());
        assert!(!quiet.stderr.contains("[GNUPG:]"));

        assert_eq!(
            shell
                .exec("mkdir -p /broken/keyring.json")
                .unwrap()
                .exit_code,
            0
        );
        let unreadable = shell
            .exec("gpg --homedir /broken --batch --status-fd=1 --verify /signature /payload")
            .unwrap();
        assert_eq!(unreadable.exit_code, 2);
        assert!(unreadable.stderr.contains("keyring is not a regular file"));
        assert!(unreadable.stdout.is_empty());

        shell.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        });
        assert!(
            shell
                .exec("gpg --batch --status-fd=1 --verify /signature /payload")
                .unwrap_err()
                .contains("maxInputBytes")
        );
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        });
        assert!(
            shell
                .exec("gpg --batch --status-fd=1 --verify /signature /payload")
                .unwrap_err()
                .contains("maxOutputBytes")
        );
    }
}

#[test]
fn gpg_known_key_good_and_altered_signatures_remain_distinct() {
    // Frozen portable Ed25519 output independently checked with GnuPG.
    let fixture: Vec<_> = include_str!("../../safe-bash-command-gpg/tests/openpgp.txt")
        .lines()
        .find(|line| !line.starts_with('#'))
        .unwrap()
        .split_whitespace()
        .collect();
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        ("/public", fixture[5]),
        ("/payload", fixture[6]),
        ("/signature", fixture[7]),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &unhex(bytes),
            &Default::default(),
        ))
        .unwrap();
    }
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    let good = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(good.exit_code, 0, "{}", good.stderr);
    assert!(good.stdout.contains("[GNUPG:] GOODSIG CF6AD50665C28842 "));

    let mut altered = unhex(fixture[7]);
    *altered.last_mut().unwrap() ^= 1;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/signature",
        &altered,
        &Default::default(),
    ))
    .unwrap();
    let bad = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(bad.exit_code, 1, "{}", bad.stderr);
    assert!(bad.stderr.contains("BAD signature"));
    assert!(!bad.stdout.contains("NO_PUBKEY"));
}
