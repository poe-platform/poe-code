use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn rfc4716_export_matches_recorded_openssh_armor_and_payload() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-rfc4716.json")).unwrap();
    let without_comment = |text: &str| {
        text.split_inclusive('\n')
            .filter(|line| !line.starts_with("Comment:"))
            .collect::<String>()
    };
    let expected = without_comment(fixture["stdout"].as_str().unwrap());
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
        for flags in ["-e -m RFC4716", "-e", "-qe -m rfc4716"] {
            let result = shell.exec(&format!("ssh-keygen {flags} -f /key")).unwrap();
            assert_eq!(result.exit_code, 0, "{key} {flags}: {}", result.stderr);
            assert_eq!(result.stderr, "");
            assert_eq!(without_comment(&result.stdout), expected, "{key} {flags}");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn rfc4716_export_preserves_errors_limits_permissions_and_files() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-rfc4716.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = fixture["publicKey"].as_str().unwrap().as_bytes();
    for (path, content) in [
        (b"/key".as_slice(), bytes),
        (b"/bad".as_slice(), b"ssh-ed25519 AAAA broken\n".as_slice()),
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
        "-e -m RFC4716 -f /bad",
        "-e -m RFC4716 -f /missing",
        "-e -m RFC4716 -f /",
        "-e -m invalid -f /key",
        "-e -f /key -m",
    ] {
        let result = shell.exec(&format!("ssh-keygen {args}")).unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
    let denied = shell.exec("ssh-keygen -e -f /key").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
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
                .exec("ssh-keygen -e -f /key")
                .unwrap_err()
                .contains(error)
        );
    }
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("ssh-keygen -e -f /key", Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
        bytes
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/bad", &Default::default())).unwrap(),
        b"ssh-ed25519 AAAA broken\n"
    );
    assert!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/key.pub",
            &Default::default()
        ))
        .is_err()
    );
}
