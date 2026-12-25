use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn ssh_config_matches_recorded_openssh_options() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ssh-config.json")).unwrap();
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/config",
        b"",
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
    for case in fixture["cases"].as_array().unwrap() {
        let args = case["args"].as_str().unwrap();
        let result = shell
            .exec(&format!("ssh -G -F /config {args} node.example"))
            .unwrap();
        assert_eq!(
            result.exit_code,
            case["status"].as_i64().unwrap() as i32,
            "{args}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        if result.exit_code == 0 {
            assert_eq!(result.stderr, "");
            for field in case["fields"].as_array().unwrap() {
                let field = field.as_str().unwrap();
                assert!(
                    result.stdout.lines().any(|line| line == field),
                    "{args}: missing {field} in {}",
                    result.stdout
                );
            }
        } else {
            assert_eq!(result.stdout, "");
            assert!(!result.stderr.is_empty());
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/config", &Default::default())).unwrap(),
        b""
    );
}

#[test]
fn ssh_config_preserves_cli_selection_and_rejects_invalid_values() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, fields) in [
        (
            "-p2222 deploy@prod.example",
            vec!["user deploy", "hostname prod.example", "port 2222"],
        ),
        (
            "-o 'uSeR = \"first user\"' -oUser=second node.example",
            vec!["user first user"],
        ),
        ("-lcli -oUser=option dest@node.example", vec!["user cli"]),
        ("-oUser=option -lcli dest@node.example", vec!["user option"]),
        (
            "-oBatchMode=yes -oConnectTimeout=0 node.example",
            vec!["batchmode yes", "connecttimeout 0"],
        ),
        (
            "-c aes128-ctr -m hmac-sha2-256 -A node.example",
            vec![
                "ciphers aes128-ctr",
                "macs hmac-sha2-256",
                "forwardagent yes",
            ],
        ),
        (
            "-oPort=2222 -p3333 -oPort=4444 node.example",
            vec!["port 2222"],
        ),
        (
            "-L8080:localhost:80 -R9090:localhost:90 node.example",
            vec![
                "localforward 8080 [localhost]:80",
                "remoteforward 9090 [localhost]:90",
            ],
        ),
        (
            "-i first -oIdentityFile=second -i first node.example",
            vec!["identityfile first", "identityfile second"],
        ),
    ] {
        let result = shell.exec(&format!("ssh -G -F none {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        for field in fields {
            assert!(
                result.stdout.lines().any(|line| line == field),
                "{args}: missing {field} in {}",
                result.stdout
            );
        }
    }
    for option in [
        "User",
        "User=",
        "User=alice bob",
        "User=\"unterminated",
        "BatchMode=yes extra",
        "ConnectTimeout=-1",
        "Ciphers=bogus",
        "MACs=bogus",
        "LocalForward=8080",
        "Port=0",
        "Port=22 extra",
    ] {
        let result = shell
            .exec(&format!("ssh -G -F none -o '{option}' node.example"))
            .unwrap();
        assert_eq!(result.exit_code, 255, "{option}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
    }
    let invalid = shell
        .exec("ssh -G -F none -oBatchMode=yes -oBatchMode=maybe node.example")
        .unwrap();
    assert_eq!(invalid.exit_code, 255);
}

#[test]
fn ssh_config_keeps_proxy_data_inert_and_preserves_budgets() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/protected",
        b"unchanged",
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
    assert_eq!(shell.exec("chmod 000 /protected").unwrap().exit_code, 0);
    let command = "ssh -G -F none '-oProxyCommand=echo changed > /protected' node.example";
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result
            .stdout
            .contains("proxycommand echo changed > /protected\n")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("chmod 600 /protected").unwrap().exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/protected",
            &Default::default()
        ))
        .unwrap(),
        b"unchanged"
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(shell.exec(command).unwrap_err().contains("maxOutputBytes"));
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(command, Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
}
