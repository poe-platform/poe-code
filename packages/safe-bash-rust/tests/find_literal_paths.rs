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
