use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn visual_fingerprints_match_recorded_openssh_digests() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-randomart.json")).unwrap();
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
        for case in fixture["cases"].as_array().unwrap() {
            let flags = case["flags"].as_str().unwrap();
            let result = shell.exec(&format!("ssh-keygen {flags} -f /key")).unwrap();
            assert_eq!(
                result.exit_code,
                case["exitCode"].as_i64().unwrap() as i32,
                "{key} {flags}: {}",
                result.stderr
            );
            assert_eq!(
                result.stdout,
                case["stdout"].as_str().unwrap(),
                "{key} {flags}"
            );
            assert_eq!(
                result.stderr,
                case["stderr"].as_str().unwrap(),
                "{key} {flags}"
            );
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn randomart_errors_limits_and_cancellation_preserve_key_files() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-randomart.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = fixture["publicKey"].as_str().unwrap().as_bytes();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/key",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/bad",
        b"not a key",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in [
        "-lv -E invalid -f /key",
        "-lv -f /bad",
        "-lv -f /missing",
        "-lv -f /key -E",
    ] {
        let result = shell.exec(&format!("ssh-keygen {args}")).unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ssh-keygen -lv -f /key")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("chmod 000 /key").unwrap().exit_code, 0);
    let denied = shell.exec("ssh-keygen -lv -f /key").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /key").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ssh-keygen -lv -f /key")
            .unwrap_err()
            .contains("maxInputBytes")
    );
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("ssh-keygen -lv -f /key", Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/key", &Default::default())).unwrap(),
        bytes
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/bad", &Default::default())).unwrap(),
        b"not a key"
    );
}
