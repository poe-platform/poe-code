use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;

fn unhex(value: &serde_json::Value) -> Vec<u8> {
    value
        .as_str()
        .unwrap()
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn gpg_concatenated_signatures_match_recorded_gnupg_status() {
    // Recorded GnuPG 2.4.4 results for the synthetic RSA/ECDSA format fixtures.
    // Verification uses only the native shell and its in-memory filesystem.
    let fixtures: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-gpg/tests/formats.json"
    ))
    .unwrap();
    let cases = fixtures["cases"].as_array().unwrap();
    let rsa = cases.iter().find(|case| case["name"] == "rsa").unwrap();
    let ecdsa = cases.iter().find(|case| case["name"] == "ecdsa").unwrap();
    assert_eq!(rsa["payload"], ecdsa["payload"]);
    let rsa_good = "[GNUPG:] GOODSIG E9147C89259ACDF5 Format rsa <rsa@example.test>\n[GNUPG:] VALIDSIG AAB2B7AAFBC3A8216972CB11E9147C89259ACDF5 2025-01-01 1735689600 0 4 0 1 10 00 AAB2B7AAFBC3A8216972CB11E9147C89259ACDF5\n";
    let ecdsa_good = "[GNUPG:] GOODSIG B38303D4DD1B0EE4 Format ecdsa <ecdsa@example.test>\n[GNUPG:] VALIDSIG 9136E86F891B6D298D5FB25BB38303D4DD1B0EE4 2025-01-01 1735689600 0 4 0 19 8 00 9136E86F891B6D298D5FB25BB38303D4DD1B0EE4\n";
    let rsa_bad = "[GNUPG:] BADSIG E9147C89259ACDF5 Format rsa <rsa@example.test>\n";
    let ecdsa_bad = "[GNUPG:] BADSIG B38303D4DD1B0EE4 Format ecdsa <ecdsa@example.test>\n";
    let rsa_sig = unhex(&rsa["signature"]);
    let ecdsa_sig = unhex(&ecdsa["signature"]);
    let mut bad_rsa = rsa_sig.clone();
    *bad_rsa.last_mut().unwrap() ^= 1;
    let mut bad_ecdsa = ecdsa_sig.clone();
    *bad_ecdsa.last_mut().unwrap() ^= 1;
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (
            b"/public".as_slice(),
            [unhex(&rsa["public"]), unhex(&ecdsa["public"])].concat(),
        ),
        (b"/payload", unhex(&rsa["payload"])),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let imported = shell.exec("gpg --batch --import /public").unwrap();
    assert_eq!(imported.exit_code, 0, "{}", imported.stderr);
    assert!(!imported.used_typescript_bridge);
    for (name, signature, code, status) in [
        ("single good", rsa_sig.clone(), 0, rsa_good.to_owned()),
        ("single bad", bad_ecdsa.clone(), 1, ecdsa_bad.to_owned()),
        (
            "all good",
            [rsa_sig.clone(), ecdsa_sig.clone()].concat(),
            0,
            format!("{rsa_good}{ecdsa_good}"),
        ),
        (
            "bad last",
            [rsa_sig.clone(), bad_ecdsa.clone()].concat(),
            1,
            format!("{rsa_good}{ecdsa_bad}"),
        ),
        (
            "bad first",
            [bad_rsa.clone(), ecdsa_sig].concat(),
            1,
            format!("{rsa_bad}{ecdsa_good}"),
        ),
        (
            "all bad",
            [bad_rsa, bad_ecdsa].concat(),
            1,
            format!("{rsa_bad}{ecdsa_bad}"),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/signature",
            &signature,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /payload")
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, code, "{name}: {}", result.stderr);
        assert_eq!(result.stdout, status, "{name}");
    }

    let status = format!("{rsa_bad}{ecdsa_bad}");
    let stderr_status = shell
        .exec("gpg --batch --status-fd=2 --verify /signature /payload")
        .unwrap();
    assert_eq!(stderr_status.exit_code, 1);
    assert!(stderr_status.stdout.is_empty());
    assert!(stderr_status.stderr.starts_with(&status));
    let quiet = shell
        .exec("gpg --batch --verify /signature /payload")
        .unwrap();
    assert_eq!(quiet.exit_code, 1);
    assert!(quiet.stdout.is_empty());
    assert!(!quiet.stderr.contains("[GNUPG:]"));

    for (limits, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_output_bytes: 200,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell
            .exec("gpg --batch --status-fd=1 --verify /signature /payload")
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
    shell.set_limits(Default::default());
    for path in [b"/signature".as_slice(), b"/payload"] {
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
            .exec("gpg --batch --status-fd=1 --verify /signature /payload")
            .unwrap();
        assert_eq!(denied.exit_code, 2);
        assert!(denied.stderr.contains("EACCES"), "{}", denied.stderr);
        assert!(denied.stdout.is_empty());
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            path,
            &FuseAttributes {
                mode: Some(0o644),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
    }

    let truncated = [rsa_sig, vec![0xc2, 10, 4]].concat();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/signature",
        &truncated,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("gpg --batch --status-fd=1 --verify /signature /payload")
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, rsa_good);
    assert!(result.stderr.contains("invalid signature packets"));
}
