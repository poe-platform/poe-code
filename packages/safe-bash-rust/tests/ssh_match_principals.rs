use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn match_principals_matches_recorded_openssh_output_without_writes() {
    let keys: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let key = keys["publicKey"].as_str().unwrap().trim();
    let memory = MemoryVfs::new();
    let fs = Arc::new(memory.fuse());
    let allowed = format!(
        "# alice {key}\n\nalice,bob {key}\nbob,?lice@*.com namespaces=\"file\" {key}\n*,!alice,!bob,!alice@example.com {key}\n"
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/allowed",
        allowed.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let before = memory.export_entries().unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    // Recorded OpenSSH results: print complete principal lists in file order,
    // without a signature or namespace; negated patterns exclude the identity.
    for (identity, code, stdout, stderr) in [
        ("alice", 0, "alice,bob\n", ""),
        ("bob", 0, "alice,bob\nbob,?lice@*.com\n", ""),
        ("alice@example.com", 0, "bob,?lice@*.com\n", ""),
        ("carol", 0, "*,!alice,!bob,!alice@example.com\n", ""),
    ] {
        let result = shell
            .exec(&format!(
                "ssh-keygen -Y match-principals -I {identity} -f allowed"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr)
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(memory.export_entries().unwrap(), before);
    }
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/allowed",
        format!("bob {key}\n").as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let before = memory.export_entries().unwrap();
    let result = shell
        .exec("ssh-keygen -Y match-principals -I alice -f allowed")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (1, "", "No principal matched.\n")
    );
    assert_eq!(memory.export_entries().unwrap(), before);
}

#[test]
fn signature_actions_preserve_errors_limits_permissions_and_files() {
    let keys: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let allowed = format!("alice,bob {}", keys["publicKey"].as_str().unwrap());
    let memory = MemoryVfs::new();
    let fs = Arc::new(memory.fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/allowed",
        allowed.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let before = memory.export_entries().unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for action in ["unknown", "", "SIGN"] {
        for path in ["/allowed", "/new/key"] {
            let result = shell
                .exec(&format!("ssh-keygen -Y '{action}' -f {path}"))
                .unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!("ssh-keygen: unsupported operation for -Y: \"{action}\"\n")
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(memory.export_entries().unwrap(), before);
        }
    }
    for args in [
        "",
        "-I alice",
        "-f /allowed",
        "-I '' -f /allowed",
        "-I alice -f /new/allowed",
        "-I alice -f /",
    ] {
        let result = shell
            .exec(&format!("ssh-keygen -Y match-principals {args}"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert_eq!(memory.export_entries().unwrap(), before);
    }
    let command = "ssh-keygen -Y match-principals -I alice -f /allowed";
    assert_eq!(shell.exec("chmod 000 /allowed").unwrap().exit_code, 0);
    let denied = shell.exec(command).unwrap();
    assert_ne!(denied.exit_code, 0);
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 666 /allowed").unwrap().exit_code, 0);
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
    assert_eq!(memory.export_entries().unwrap(), before);
}
