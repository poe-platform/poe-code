use safe_bash_rust::Shell;
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecutionBudget, ShellLimits};

// Selected fields from recorded OpenSSH 9.6p1 offline -G output.
// No host SSH, configuration, keys or network are used by these tests.
#[test]
fn explicit_config_matches_recorded_host_match_and_identity_rules() {
    for (config, host, expected) in [
        (
            "Host *.example !skip.example\n User alice\n Port 2222\nHost *\n User fallback\n",
            "node.example",
            vec!["user alice", "hostname node.example", "port 2222"],
        ),
        (
            "Host *.example !skip.example\n User alice\n Port 2222\nHost *\n User fallback\n",
            "skip.example",
            vec!["user fallback", "port 22"],
        ),
        (
            "Host *\n User alice\nMatch originalhost node.example user alice\n Port 2222\nMatch all\n ServerAliveInterval 20\n",
            "node.example",
            vec!["user alice", "port 2222", "serveraliveinterval 20"],
        ),
        (
            "Host *\n IdentityFile key-one\n IdentityFile key-two\n IdentityFile key-one\n",
            "node.example",
            vec!["identityfile key-one", "identityfile key-two"],
        ),
    ] {
        let (mut shell, storage) = Shell::with_memory_fs();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/config",
            config.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("ssh -G -F config {host}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        for line in expected {
            assert!(
                result.stdout.lines().any(|actual| actual == line),
                "missing {line}: {}",
                result.stdout
            );
        }
        if config.contains("IdentityFile") {
            assert_eq!(
                result
                    .stdout
                    .lines()
                    .filter(|line| line.starts_with("identityfile "))
                    .count(),
                2
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/config", &Default::default())).unwrap(),
            config.as_bytes()
        );
    }
}

#[test]
fn explicit_config_missing_file_is_fatal_and_last_f_wins() {
    let (mut shell, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(&fs, b"/config", b"", &Default::default())).unwrap();
    let result = shell
        .exec("ssh -G -F config -Fmissing node.example")
        .unwrap();
    assert_eq!(result.exit_code, 255);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("missing"));
    assert_eq!(
        shell
            .exec("ssh -G -F missing -Fnone node.example")
            .unwrap()
            .exit_code,
        0
    );
}

#[test]
fn explicit_config_preserves_authorization_cancellation_limits_and_bytes() {
    let (mut shell, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    let config = b"Host *\n User alice\n";
    run_fuse_future(write_fuse_file(
        &fs,
        b"/config",
        config,
        &Default::default(),
    ))
    .unwrap();
    for scenario in ["cancel", "input", "filesystem"] {
        let mut limits = ShellLimits::default();
        match scenario {
            "input" => limits.max_input_bytes = config.len() - 1,
            "filesystem" => limits.max_filesystem_operations = 0,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if scenario == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "ssh",
            &[
                "-G".into(),
                "-F".into(),
                "/config".into(),
                "node.example".into(),
            ],
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 255, "{scenario}: {result:?}");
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
    }
    assert_eq!(shell.exec("chmod 000 /config").unwrap().exit_code, 0);
    let denied = shell.exec("ssh -G -F /config node.example").unwrap();
    assert_eq!(denied.exit_code, 255);
    assert_eq!(denied.stdout, "");
    assert!(denied.stderr.contains("EACCES"));
    assert_eq!(shell.exec("chmod 600 /config").unwrap().exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/config", &Default::default())).unwrap(),
        config
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ssh -G -F /config node.example")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}

#[test]
fn command_line_precedes_config_and_match_uses_effective_user() {
    let (mut shell, storage) = Shell::with_memory_fs();
    let fs = storage.fuse();
    let config = b"Host NODE.?XAMPLE !skip.*\n User file\n HostName real.example\n Port 2222\n IdentityFile \"key one\"\n IdentityFile key-two\nMatch originalhost node.example user cli\n ServerAliveInterval=20 # comment\nMatch host real.example user other\n ServerAliveInterval 90\n";
    run_fuse_future(write_fuse_file(
        &fs,
        b"/config",
        config,
        &Default::default(),
    ))
    .unwrap();
    for options in [
        "-l cli -p 2200 -i cli-key",
        "-o User=cli -o Port=2200 -o IdentityFile=cli-key",
    ] {
        let result = shell
            .exec(&format!("ssh -G -F /config {options} node.example"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        for expected in [
            "user cli",
            "hostname real.example",
            "port 2200",
            "serveraliveinterval 20",
        ] {
            assert!(
                result.stdout.lines().any(|line| line == expected),
                "{result:?}"
            );
        }
        assert_eq!(
            result
                .stdout
                .lines()
                .filter(|line| line.starts_with("identityfile "))
                .collect::<Vec<_>>(),
            [
                "identityfile cli-key",
                "identityfile key one",
                "identityfile key-two"
            ]
        );
    }
    let result = shell
        .exec("ssh -G -F /config -p 2200 other@node.example")
        .unwrap();
    assert!(result.stdout.contains("user other\n"));
    assert!(result.stdout.contains("serveraliveinterval 90\n"));
}

#[test]
fn config_paths_use_virtual_cwd_and_home() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(shell.exec("mkdir -p /work /home/alice; printf 'User alice\\n' > /work/config; printf 'User home\\n' > /home/alice/config").unwrap().exit_code, 0);
    assert!(
        shell
            .exec("cd /work; ssh -G -F config node.example")
            .unwrap()
            .stdout
            .contains("user alice\n")
    );
    assert!(
        shell
            .exec("HOME=/home/alice ssh -G -F '~/config' node.example")
            .unwrap()
            .stdout
            .contains("user home\n")
    );
    let result = shell.exec("ssh -G -F /etc/passwd node.example").unwrap();
    assert_eq!(result.exit_code, 255);
    assert_eq!(result.stdout, "");
}

#[test]
fn config_rejects_bad_syntax_and_execution_without_writes() {
    for config in [
        "Host *\n User \"unfinished\n",
        "Host *\n Port 0\n",
        "Host *\n Port 22 extra\n",
        "Match user\n User alice\n",
        "Match all user alice\n User alice\n",
        "Match exec \"touch /executed\"\n User alice\n",
        "Host other\n Port nope\n",
        "Host *\n UnknownOption yes\n",
    ] {
        let (mut shell, storage) = Shell::with_memory_fs();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/config",
            config.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssh -G -F /config node.example").unwrap();
        assert_eq!(result.exit_code, 255, "{config}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("/config line "), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/config", &Default::default())).unwrap(),
            config.as_bytes()
        );
        assert!(run_fuse_future(read_fuse_file(&fs, b"/executed", &Default::default())).is_err());
    }
}
