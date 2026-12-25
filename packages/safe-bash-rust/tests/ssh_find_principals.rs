use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn find_principals_matches_recorded_openssh_lines_and_preserves_files() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/sshsig.json"
    ))
    .unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let allowed = format!("alice,bob {}\n", fixture["publicKey"].as_str().unwrap());
    let files = [
        ("/allowed", allowed.as_str()),
        (
            "/signature",
            fixture["vectors"][0]["armor"].as_str().unwrap(),
        ),
        ("/unmatched", "# no allowed signers\n"),
    ];
    for (path, content) in files {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path.as_bytes(),
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "ssh-keygen -Y find-principals -f /allowed -s /signature";
    let result = shell.exec(command).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    // Recorded OpenSSH result: one principal per line, not the comma list.
    assert_eq!(result.stdout, "alice\nbob\n");
    assert_eq!(result.stderr, "");
    let unmatched = shell
        .exec("ssh-keygen -Y find-principals -f /unmatched -s /signature")
        .unwrap();
    assert_eq!(unmatched.exit_code, 1);
    assert_eq!(unmatched.stdout, "");
    for path in ["/allowed", "/signature"] {
        assert_eq!(
            shell.exec(&format!("chmod 000 {path}")).unwrap().exit_code,
            0
        );
        let denied = shell.exec(command).unwrap();
        assert_ne!(denied.exit_code, 0);
        assert!(denied.stderr.contains("EACCES"), "{}", denied.stderr);
        assert_eq!(
            shell.exec(&format!("chmod 600 {path}")).unwrap().exit_code,
            0
        );
    }
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        assert!(shell.exec(command).unwrap_err().contains(diagnostic));
    }
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(command, Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    for (path, content) in files {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            content.as_bytes()
        );
    }
}
