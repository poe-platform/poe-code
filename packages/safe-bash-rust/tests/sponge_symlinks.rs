use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn sponge_overwrites_symlink_targets_with_or_without_append() {
    for profile in ["memory", "mount", "overlay"] {
        for existing in [true, false] {
            for flag in ["-a", ""] {
                for bytes in [b"NEW".as_slice(), b"\0\xffNEW\n"] {
                    let memory = Arc::new(MemoryVfs::new().fuse());
                    let fs: Arc<dyn FuseFileSystem> = match profile {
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
                        _ => memory,
                    };
                    let mut shell = Shell::new(
                        fs.clone(),
                        ShellOptions {
                            cwd: Some("/".into()),
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    run_fuse_future(write_fuse_file(
                        fs.as_ref(),
                        b"/input",
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                    let setup = shell
                        .exec(if existing {
                            "umask 077; printf OLD >target; chmod 640 target; ln target alias; ln -s target 'łącze'"
                        } else {
                            "umask 077; ln -s target 'łącze'"
                        })
                        .unwrap();
                    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                    let link_options = ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    };
                    let link_before =
                        stat_fuse_path(fs.as_ref(), "/łącze".as_bytes(), &link_options).unwrap();
                    let target_before =
                        stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).ok();
                    let command = format!("sponge {flag} 'łącze' <input");
                    let result = shell
                        .exec(&if existing {
                            format!("exec 3<target; {command}; status=$?; cat <&3 >reader; exec 3<&-; exit $status")
                        } else {
                            command
                        })
                        .unwrap();
                    let case = format!("{profile}/{existing}/{flag}/{bytes:?}");
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stdout.as_str(),
                            result.stderr.as_str()
                        ),
                        (0, "", ""),
                        "{case}"
                    );
                    assert!(!result.used_typescript_bridge, "{case}");
                    for path in if existing {
                        vec![b"/target".as_slice(), b"/alias", b"/reader"]
                    } else {
                        vec![b"/target".as_slice()]
                    } {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                                .unwrap(),
                            bytes,
                            "{case}/{path:?}"
                        );
                    }
                    let target_after =
                        stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
                    assert_eq!(
                        target_after.metadata.mode & 0o777,
                        if existing { 0o640 } else { 0o600 },
                        "{case}"
                    );
                    if let Some(before) = target_before {
                        assert_eq!(
                            target_after.metadata.identity, before.metadata.identity,
                            "{case}"
                        );
                        assert_eq!(target_after.metadata.nlink, Some(2), "{case}");
                    }
                    let link_after =
                        stat_fuse_path(fs.as_ref(), "/łącze".as_bytes(), &link_options).unwrap();
                    assert_eq!(
                        link_after.metadata.identity, link_before.metadata.identity,
                        "{case}"
                    );
                    let link = shell.exec("readlink 'łącze'").unwrap();
                    assert_eq!((link.exit_code, link.stderr.as_str()), (0, ""));
                    assert_eq!(link.stdout, "target\n", "{case}");
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn sponge_still_appends_to_regular_files_and_creates_missing_files() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf OLD >target; printf NEW | sponge -a target; printf NEW | sponge -a missing; cat target missing")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "OLDNEWNEW");
    assert!(!result.used_typescript_bridge);
}
