use safe_bash_rust::Shell;
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecutionBudget, ShellLimits};

// Synthetic keys and recorded OpenSSH output; no host tools run in these tests.
const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMBCdDXmL45/UySXCdcGS2UT5JUbDTVpyFSWZciptp01 alice@example.test\n";

#[test]
fn explicit_fingerprint_hash_matches_openssh_without_changing_keys() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-inspection.json"
    ))
    .unwrap();
    for (name, row) in [("ed.pub", 0), ("ca", 0), ("rsa.pub", 1), ("ecdsa.pub", 2)] {
        let key = fixture["files"][name].as_str().unwrap();
        let sha256 = format!(
            "{}\n",
            fixture["cases"][0]["stdout"]
                .as_str()
                .unwrap()
                .lines()
                .nth(row)
                .unwrap()
        );
        let md5 = format!(
            "{}\n",
            fixture["cases"][1]["stdout"]
                .as_str()
                .unwrap()
                .lines()
                .nth(row)
                .unwrap()
        );
        let (mut shell, storage) = Shell::with_memory_fs();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/key",
            key.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for (option, expected) in [
            ("-E md5", &md5),
            ("-E MD5", &md5),
            ("-E sha256", &sha256),
            ("", &sha256),
        ] {
            let result = shell
                .exec(&format!("ssh-keygen -l {option} -f /key"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{option}: {result:?}");
            assert_eq!(&result.stdout, expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
                key.as_bytes()
            );
        }
    }
}

#[test]
fn invalid_fingerprint_options_and_keys_fail_without_writes() {
    let (mut shell, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key",
        KEY.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/bad",
        b"ssh-ed25519 AAAA invalid\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "ssh-keygen -l -E invalid -f /key",
        "ssh-keygen -l -f /key -E",
        "ssh-keygen -l -E md5 -f /bad",
        "ssh-keygen -l -E md5 -f /missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
            KEY.as_bytes()
        );
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ssh-keygen -l -E md5 -f /key")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
    let denied = shell.exec("ssh-keygen -l -E md5 -f /key").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
        KEY.as_bytes()
    );
}

#[test]
fn md5_inspection_preserves_cancellation_and_read_limits() {
    let (_, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/key",
        KEY.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for scenario in ["cancel", "input", "filesystem"] {
        let mut limits = ShellLimits::default();
        match scenario {
            "input" => limits.max_input_bytes = KEY.len() - 1,
            "filesystem" => limits.max_filesystem_operations = 0,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if scenario == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "ssh-keygen",
            &[
                "-l".into(),
                "-E".into(),
                "md5".into(),
                "-f".into(),
                "/key".into(),
            ],
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{scenario}: {result:?}");
        assert_eq!(result.stdout, "");
        let diagnostic = match scenario {
            "cancel" => "cancelled",
            "input" => "maxInputBytes",
            _ => "maxFileSystemOperations",
        };
        assert!(
            result.stderr.contains(diagnostic),
            "{scenario}: {}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/key", &Default::default())).unwrap(),
            KEY.as_bytes()
        );
    }
}
