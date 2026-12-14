use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn xargs_child_statuses_preserve_batches_files_and_parent_state() {
    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for route in ["stdin", "pipe", "file"] {
            for (child_status, status, ledger) in [
                (0, 0, "a\nb\n"),
                (1, 123, "a\nb\n"),
                (126, 123, "a\nb\n"),
                (127, 123, "a\nb\n"),
                (255, 124, "a\n"),
            ] {
                let memory = Arc::new(MemoryVfs::new().fuse());
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "memory" => memory,
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: memory,
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => Arc::new(
                        OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => unreachable!(),
                };
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let setup = shell.exec("mkdir /work; cd /work; export CHILD=parent; printf 'a\\nb\\n' >arguments; chmod 640 arguments; ln arguments input-alias; touch ledger; chmod 600 ledger; ln ledger ledger-alias").unwrap();
                assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                let invocation = format!(
                    "xargs {} -n1 sh -c 'printf \"%s\\n\" \"$1\" >>ledger; test \"$CHILD\" = parent || printf leaked; cd /; export CHILD=changed; exit {child_status}' sh",
                    if route == "file" { "-a arguments" } else { "" },
                );
                let invocation = if route == "pipe" {
                    format!("cat arguments | {invocation}")
                } else {
                    invocation
                };
                let result = shell
                    .exec_with_options(
                        &format!("exec 3<input-alias; exec 4<ledger-alias; {invocation}; xargs_status=$?; pwd; printf '%s\\n' \"$CHILD\"; stat -c '%a %h' arguments input-alias ledger ledger-alias; rm arguments ledger; cat <&3; cat <&4; exec 3<&-; exec 4<&-; cat input-alias ledger-alias; stat -c '%a %h' input-alias ledger-alias; rm input-alias ledger-alias; find . -type f; exit \"$xargs_status\""),
                        ExecOptions {
                            stdin: (route == "stdin").then(|| "a\nb\n".into()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert!(!result.used_typescript_bridge);
                let expected = format!(
                    "/work\nparent\n640 2\n640 2\n600 2\n600 2\na\nb\n{ledger}a\nb\n{ledger}640 1\n600 1\n"
                );
                if (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str(),
                ) != (status, expected.as_str(), "")
                {
                    failures.push(format!("{profile}/{route}/{child_status}: {result:?}"));
                }
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn xargs_distinguishes_direct_launch_failure_from_executed_scripts() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("mkdir /work; cd /work; export PATH=/work:/bin; printf 'exit 126\\n' >child126; printf 'exit 127\\n' >child127; printf 'missing-command\\n' >child-missing; chmod 755 child126 child127 child-missing; printf 'exit 0\\n' >locked; chmod 644 locked; printf '\\001' >binary; chmod 755 binary; printf '#!/missing\\n' >bad-interpreter; chmod 755 bad-interpreter").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (command, status, batches) in [
        ("./child126", 123, 2),
        ("./child127", 123, 2),
        ("child126", 123, 2),
        ("child127", 123, 2),
        ("./child-missing", 123, 2),
        ("sh -c 'exit 126'", 123, 2),
        ("sh -c 'exit 127'", 123, 2),
        ("sh ./absent", 123, 2),
        ("sh ./binary", 123, 2),
        ("env missing-command", 123, 2),
        ("missing-command", 127, 1),
        ("./absent", 127, 1),
        ("./locked", 126, 1),
        ("locked", 126, 1),
        ("./bad-interpreter", 126, 1),
        ("./binary", 126, 1),
        ("./", 126, 1),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xargs -tn1 {command}"),
                ExecOptions {
                    stdin: Some("a\nb\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{command}: {result:?}");
        // Each admitted batch emits its trace, including the batch that cannot launch.
        assert_eq!(
            result
                .stderr
                .lines()
                .filter(|line| *line == format!("{command} a") || *line == format!("{command} b"))
                .count(),
            batches,
            "{command}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
