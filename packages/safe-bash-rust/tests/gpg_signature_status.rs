use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use serde_json::Value;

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
fn gpg_reports_recorded_signature_status() {
    // GnuPG 2.4.4 reference: these fixture keys emit BADSIG for a modified
    // payload, GOODSIG for the original, and NO_PUBKEY without the signing key.
    // No native reference process or host keyring is used by this test.
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap();
    for (name, bad_status) in [
        (
            "rsa",
            "[GNUPG:] BADSIG E9147C89259ACDF5 Format rsa <rsa@example.test>\n",
        ),
        (
            "ecdsa",
            "[GNUPG:] BADSIG B38303D4DD1B0EE4 Format ecdsa <ecdsa@example.test>\n",
        ),
    ] {
        let fixture = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == name)
            .unwrap();
        let (mut shell, fs) = Shell::with_memory_fs();
        for (path, data) in [
            (b"/public".as_slice(), decode(&fixture["public"])),
            (b"/signature", decode(&fixture["signature"])),
            (b"/original", decode(&fixture["payload"])),
            (b"/modified", b"modified payload\n".to_vec()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                &data,
                &Default::default(),
            ))
            .unwrap();
        }
        let imported = shell.exec("gpg --batch --import /public").unwrap();
        assert_eq!(imported.exit_code, 0, "{name}: {}", imported.stderr);
        assert!(!imported.used_typescript_bridge);

        let bad = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /modified")
            .unwrap();
        assert_eq!(bad.exit_code, 1, "{name}: {}", bad.stderr);
        assert!(!bad.used_typescript_bridge);
        assert_eq!(bad.stdout, bad_status, "{name}");
        assert!(bad.stderr.contains(fixture["uid"].as_str().unwrap()));

        let stderr_status = shell
            .exec("gpg --batch --status-fd=2 --verify /signature /modified")
            .unwrap();
        assert_eq!(stderr_status.exit_code, 1);
        assert!(stderr_status.stdout.is_empty());
        assert!(stderr_status.stderr.contains(bad_status));
        let quiet = shell
            .exec("gpg --batch --verify /signature /modified")
            .unwrap();
        assert_eq!(quiet.exit_code, 1);
        assert!(quiet.stdout.is_empty());
        assert!(!quiet.stderr.contains("[GNUPG:]"));

        let good = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /original")
            .unwrap();
        assert_eq!(good.exit_code, 0, "{name}: {}", good.stderr);
        assert!(
            good.stdout
                .starts_with(&bad_status.replace("BADSIG", "GOODSIG"))
        );

        // Keep an unrelated key available: its UID must never label this signature.
        assert_eq!(
            shell
                .exec("gpg --homedir /unrelated --quick-generate-key other")
                .unwrap()
                .exit_code,
            0
        );
        let missing = shell
            .exec("gpg --homedir /unrelated --batch --status-fd=1 --verify /signature /modified")
            .unwrap();
        assert_eq!(missing.exit_code, 2, "{name}: {}", missing.stderr);
        let key_id = &fixture["fingerprint"].as_str().unwrap()[24..];
        assert!(
            missing
                .stdout
                .contains(&format!("[GNUPG:] NO_PUBKEY {key_id}\n")),
            "{}",
            missing.stdout
        );
        assert!(!missing.stdout.contains("BADSIG"));
        assert!(!missing.stderr.contains("BAD signature"));

        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: 8,
            ..Default::default()
        });
        let error = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /modified")
            .unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        let error = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /modified")
            .unwrap_err();
        assert!(error.contains("maxInputBytes"), "{error}");
    }
}
