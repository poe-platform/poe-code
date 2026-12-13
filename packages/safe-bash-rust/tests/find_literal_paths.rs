use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn find_preserves_literal_paths_across_filesystems() {
    for profile in ["memory", "mount", "overlay"] {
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
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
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
        assert_eq!(
            shell
                .exec("mkdir /work; cd /work; mkdir data")
                .unwrap()
                .exit_code,
            0
        );
        for name in [
            "plain",
            "é",
            "雪",
            "😀",
            "back\\slash",
            "tab\tname",
            "line\nname",
        ] {
            let path = format!("data/{name}");
            let setup = shell
                .exec(&format!(
                    "printf PAYLOAD >'{path}'; chmod 640 '{path}'; ln '{path}' alias"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for (action, expected) in [
                ("", format!("{path}\n")),
                ("-print", format!("{path}\n")),
                ("-depth", format!("{path}\n")),
                ("-depth -print", format!("{path}\n")),
                ("-print | cat", format!("{path}\n")),
                ("-print0", format!("{path}\0")),
                ("-exec printf '%s\\n' {} \\;", format!("{path}\n")),
                ("-print0 | xargs -0 cat", "PAYLOAD".into()),
            ] {
                let result = shell.exec(&format!("find data -type f {action}")).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, expected.as_str(), ""),
                    "{profile} {name:?} {action}"
                );
                assert!(!result.used_typescript_bridge);
            }
            let preserved = shell
                .exec(&format!(
                    "cat '{path}' alias; stat -c '%a %h' '{path}' alias"
                ))
                .unwrap();
            assert_eq!(
                (
                    preserved.exit_code,
                    preserved.stdout.as_str(),
                    preserved.stderr.as_str()
                ),
                (0, "PAYLOADPAYLOAD640 2\n640 2\n", ""),
                "{profile} {name:?}"
            );
            assert_eq!(
                shell.exec(&format!("rm '{path}' alias")).unwrap().exit_code,
                0
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn find_execdir_reads_and_renames_with_isolated_directory_batches() {
    for profile in ["memory", "mount", "overlay"] {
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
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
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
        assert_eq!(
            shell
                .exec("mkdir -p /work/a /work/b; cd /work; export MARK=parent")
                .unwrap()
                .exit_code,
            0
        );
        for name in ["same name", "é雪", "line\nname"] {
            for terminator in ["\\;", "+"] {
                let setup = shell.exec(&format!(
                    "printf A >'a/{name}'; printf B >'b/{name}'; chmod 640 'a/{name}' 'b/{name}'; ln 'a/{name}' alias; printf OLD >report"
                )).unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let read = shell
                    .exec(&format!(
                        "exec 4<report; find ./a/../a b -type f -execdir cat {{}} {terminator} >report; result=$?; cat report; cat <&4; exec 4<&-; test \"$result\" = 0"
                    ))
                    .unwrap();
                assert_eq!(
                    (read.exit_code, read.stderr.as_str()),
                    (0, ""),
                    "{profile} {name:?} {terminator}"
                );
                assert!(!read.used_typescript_bridge);
                assert_eq!(read.stdout, "ABAB");
                let invocation = shell.exec(&format!(
                    "find a b -type f -execdir sh -c 'printf \"%s:%s:%s\\n\" \"$PWD\" \"$MARK\" \"$#\"; printf \"%s\\0\" \"$@\"; export MARK=child; cd /' sh {{}} {terminator}"
                )).unwrap();
                assert_eq!((invocation.exit_code, invocation.stderr.as_str()), (0, ""));
                assert_eq!(
                    invocation.stdout,
                    format!("/work/a:parent:1\n./{name}\0/work/b:parent:1\n./{name}\0")
                );
                let rename = shell.exec(&format!(
                    "exec 3<'a/{name}'; find a b -type f -execdir sh -c 'for file do mv \"$file\" \"$file.moved\"; done' sh {{}} {terminator}; result=$?; cat <&3; exec 3<&-; test \"$result\" = 0"
                )).unwrap();
                assert_eq!(
                    (
                        rename.exit_code,
                        rename.stdout.as_str(),
                        rename.stderr.as_str()
                    ),
                    (0, "A", "")
                );
                let preserved = shell.exec(&format!(
                    "pwd; printf '%s\\n' \"$MARK\"; cat alias 'a/{name}.moved' 'b/{name}.moved'; stat -c '%a %h' 'a/{name}.moved' 'b/{name}.moved'; find a b -type f -print0"
                )).unwrap();
                assert_eq!((preserved.exit_code, preserved.stderr.as_str()), (0, ""));
                assert_eq!(
                    preserved.stdout,
                    format!("/work\nparent\nAAB640 2\n640 1\na/{name}.moved\0b/{name}.moved\0")
                );
                let cleanup = shell
                    .exec("rm a/* b/* alias report; find a b -type f")
                    .unwrap();
                assert_eq!(
                    (
                        cleanup.exit_code,
                        cleanup.stdout.as_str(),
                        cleanup.stderr.as_str()
                    ),
                    (0, "", "")
                );
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn find_output_budget_counts_literal_path_bytes_and_delimiters() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let path = "/é雪😀\\\t\n";
    assert_eq!(shell.exec(&format!("touch '{path}'")).unwrap().exit_code, 0);
    for (action, delimiter) in [
        ("", '\n'),
        ("-print", '\n'),
        ("-depth", '\n'),
        ("-print0", '\0'),
    ] {
        let expected = format!("{path}{delimiter}");
        let command = format!("find '{path}' {action}");
        shell.set_limits(ShellLimits {
            max_output_bytes: expected.len(),
            ..Default::default()
        });
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected.as_str(), ""),
            "{action}"
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: expected.len() - 1,
            ..Default::default()
        });
        assert!(shell.exec(&command).unwrap_err().contains("maxOutputBytes"));
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
