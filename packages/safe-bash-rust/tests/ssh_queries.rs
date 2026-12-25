use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn offline_queries_match_recorded_openssh_without_a_destination() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-queries.json")).unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (query, expected) in fixture["queries"].as_object().unwrap() {
        for args in [format!("-Q {query}"), format!("-vQ{query}")] {
            let result = shell.exec(&format!("ssh {args}")).unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
            assert_eq!(result.stdout, expected.as_str().unwrap(), "{args}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn offline_queries_preserve_option_errors_and_neighboring_success() {
    let (mut shell, _) = Shell::with_memory_fs();
    let unknown = shell.exec("ssh -Q unknown").unwrap();
    assert_eq!(unknown.exit_code, 255);
    assert_eq!(unknown.stdout, "");
    assert_eq!(unknown.stderr, "Unsupported query \"unknown\"\r\n");
    for command in ["ssh", "ssh -Q"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 255);
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("usage: ssh"));
    }
    let version = shell.exec("ssh -V").unwrap();
    assert_eq!(version.exit_code, 0);
    assert_eq!(version.stdout, "");
    assert_eq!(version.stderr, "OpenSSH_9.8p1, OpenSSL 3.3.2 3 Sep 2024\n");
    let config = shell.exec("ssh -G -p 2200 user@example.test").unwrap();
    assert_eq!(config.exit_code, 0);
    for field in ["user user", "hostname example.test", "port 2200"] {
        assert!(
            config.stdout.lines().any(|line| line == field),
            "{}",
            config.stdout
        );
    }
    // Query dispatch exits immediately, before later arguments or host handling.
    let query = shell
        .exec("ssh -Q cipher -p invalid example.test command")
        .unwrap();
    assert_eq!(query.exit_code, 0, "{}", query.stderr);
    assert_eq!(query.stdout, shell.exec("ssh -Q cipher").unwrap().stdout);
}

#[test]
fn offline_queries_preserve_limits_cancellation_permissions_and_files() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes = b"unreadable synthetic identity\n";
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/identity",
        bytes,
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
    assert_eq!(shell.exec("chmod 000 /identity").unwrap().exit_code, 0);
    assert_eq!(
        shell
            .exec("ssh -i /identity -F /missing -Q key")
            .unwrap()
            .exit_code,
        0
    );
    let denied = shell.exec("ssh -Q key > /identity").unwrap();
    assert_ne!(denied.exit_code, 0);
    assert!(
        denied.stderr.contains("Permission denied"),
        "{}",
        denied.stderr
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ssh -Q key")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("ssh -Q key", Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(shell.exec("chmod 600 /identity").unwrap().exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/identity",
            &Default::default()
        ))
        .unwrap(),
        bytes
    );
}
