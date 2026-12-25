use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn sshfp_matches_recorded_openssh_records() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for key in ["publicKey", "privateKey"] {
        let bytes = fixture[key].as_str().unwrap().as_bytes();
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/key",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for hostname in ["example.test", "other.example."] {
            let result = shell
                .exec(&format!("ssh-keygen -r {hostname} -f /key"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{key}: {}", result.stderr);
            assert_eq!(
                result.stdout,
                fixture["stdout"]
                    .as_str()
                    .unwrap()
                    .replace("example.test", hostname)
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn sshfp_preserves_errors_budgets_permissions_and_key_bytes() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = fixture["publicKey"].as_str().unwrap().as_bytes();
    for (path, content) in [
        (b"/key".as_slice(), bytes),
        (b"/bad".as_slice(), b"not a key".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            content,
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
    for args in [
        "-r example.test -f /bad",
        "-r example.test -f /missing",
        "-r example.test -f /",
        "-f /key -r",
    ] {
        let result = shell.exec(&format!("ssh-keygen {args}")).unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
    let denied = shell.exec("ssh-keygen -r example.test -f /key").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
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
                max_output_bytes: 32,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        assert!(
            shell
                .exec("ssh-keygen -r example.test -f /key")
                .unwrap_err()
                .contains(diagnostic)
        );
    }
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(
                "ssh-keygen -r example.test -f /key",
                Default::default(),
                cancel
            )
            .unwrap_err()
            .contains("cancelled")
    );
    for (path, content) in [
        (b"/key".as_slice(), bytes),
        (b"/bad".as_slice(), b"not a key".as_slice()),
    ] {
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
            content
        );
    }
}
