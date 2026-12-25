use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fatal_key_errors_match_recorded_openssh_statuses() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-ssh/tests/fixtures/key-inspection.json"
    ))
    .unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (name, content) in fixture["files"].as_object().unwrap() {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            format!("/{name}").as_bytes(),
            content.as_str().unwrap().as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/bad",
        b"not a key\n",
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
    // OpenSSH 9.6/9.8 recorded exit statuses. No host tool runs in this test.
    for args in [
        "-y -f /missing",
        "-l -f /missing",
        "-y -f /bad",
        "-l -f /bad",
        "-e -m PKCS8 -f /ed.pub",
        "-e -m PEM -f /ed.pub",
    ] {
        let result = shell.exec(&format!("ssh-keygen {args}")).unwrap();
        assert_eq!(result.exit_code, 255, "{args}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    let success = shell.exec("ssh-keygen -y -f /ca").unwrap();
    assert_eq!(success.exit_code, 0, "{}", success.stderr);
    assert_eq!(success.stdout, fixture["files"]["ed.pub"].as_str().unwrap());
    for args in ["-y -?", "-l -?", "-e -m invalid"] {
        assert_eq!(
            shell.exec(&format!("ssh-keygen {args}")).unwrap().exit_code,
            1,
            "{args}"
        );
    }
    for (name, content) in fixture["files"].as_object().unwrap() {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                format!("/{name}").as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            content.as_str().unwrap().as_bytes()
        );
    }
}
