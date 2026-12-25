use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn sshsig_hash_selection_matches_recorded_openssh_signatures() {
    let keys: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-sign-hash.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let message = fixture["message"].as_str().unwrap();
    let key = keys["privateKey"].as_str().unwrap();
    let allowed = format!("alice {}", keys["publicKey"].as_str().unwrap());
    for (path, content) in [("/key", key), ("/message", message), ("/allowed", &allowed)] {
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
    for case in fixture["cases"].as_array().unwrap() {
        let options = case["options"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        let result = shell
            .exec_with_options(
                &format!("ssh-keygen -q -Y sign -f /key -n file {options}"),
                ExecOptions {
                    stdin: Some(message.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        if case["exitCode"] != 0 {
            assert_ne!(result.exit_code, 0, "{options}");
            assert_eq!(result.stdout, "");
            assert!(!result.stderr.is_empty());
            continue;
        }
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{options}");

        let file_result = shell
            .exec(&format!(
                "ssh-keygen -q -Y sign -f /key -n file {options} /message"
            ))
            .unwrap();
        assert_eq!(file_result.exit_code, 0, "{}", file_result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/message.sig",
                &Default::default()
            ))
            .unwrap(),
            result.stdout.as_bytes()
        );
        for (namespace, identity, input, success) in [
            ("file", "alice", message, true),
            ("other", "alice", message, false),
            ("file", "bob", message, false),
            ("file", "alice", "tampered", false),
        ] {
            let verified = shell.exec_with_options(
                &format!("ssh-keygen -Y verify -f /allowed -I {identity} -n {namespace} -s /message.sig"),
                ExecOptions { stdin: Some(input.into()), ..Default::default() },
            ).unwrap();
            assert_eq!(
                verified.exit_code == 0,
                success,
                "{options}: {}",
                verified.stderr
            );
        }
    }
    for (path, content) in [("/key", key), ("/message", message), ("/allowed", &allowed)] {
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

#[test]
fn sshsig_hash_options_preserve_errors_budgets_permissions_and_files() {
    let keys: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-dns.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    let key = keys["privateKey"].as_str().unwrap();
    for (path, content) in [
        ("/key", key),
        ("/message", "message"),
        ("/message.sig", "original"),
        ("/bad", "not a key"),
    ] {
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
    for args in [
        "-f /key -O",
        "-f /key -O hashalg=sha1 /message",
        "-f /bad -O hashalg=sha256 /message",
        "-f /missing -O hashalg=sha256 /message",
        "-f /key -O hashalg=sha256 /missing",
    ] {
        let result = shell
            .exec(&format!("ssh-keygen -Y sign -n file {args}"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    let command = "ssh-keygen -Y sign -f /key -n file -O hashalg=sha256 /message";
    for path in ["/key", "/message", "/message.sig"] {
        assert_eq!(
            shell.exec(&format!("chmod 000 {path}")).unwrap().exit_code,
            0
        );
        let denied = shell.exec(command).unwrap();
        assert_ne!(denied.exit_code, 0, "{path}");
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
                max_output_bytes: 32,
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
    for (path, content) in [
        ("/key", key),
        ("/message", "message"),
        ("/message.sig", "original"),
        ("/bad", "not a key"),
    ] {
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
