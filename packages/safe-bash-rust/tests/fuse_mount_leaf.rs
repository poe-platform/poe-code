use safe_bash_rust::vfs::VfsEntryKind;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseLeafMount, FuseMount, MountFuse};
use safe_bash_rust::{MemoryVfs, MemoryVfsLimits};
use std::sync::Arc;

fn mount(path: &str, core: Arc<dyn FuseFileSystem>, read_only: bool) -> FuseMount {
    FuseMount {
        path: path.into(),
        core,
        read_only,
    }
}

#[test]
fn leaf_retains_source_after_unlink_and_releases_capacity_on_destroy_or_drop() {
    for destroy in [false, true] {
        let storage = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: 4,
            ..Default::default()
        })
        .unwrap();
        let core = Arc::new(storage.fuse());
        run_fuse_future(write_fuse_file(
            core.as_ref(),
            b"/source",
            b"data",
            &Default::default(),
        ))
        .unwrap();
        let fs = MountFuse::with_leaves(
            vec![mount("/", Arc::new(MemoryVfs::new().fuse()), false)],
            vec![FuseLeafMount {
                mount: mount("/leaf", core.clone(), false),
                parent: core.root(),
                name: b"source".to_vec(),
            }],
        )
        .unwrap();
        let leaf = fs.lookup(fs.root(), b"leaf", &Default::default()).unwrap();
        let fh = run_fuse_future(fs.open(
            leaf.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        fs.forget(leaf.ino, 1).unwrap();
        run_fuse_future(core.unlink(core.root(), b"source", &Default::default())).unwrap();
        assert_eq!(
            fs.read(leaf.ino, fh, 0, 4, &Default::default()).unwrap(),
            b"data"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/leaf", &Default::default())).unwrap(),
            b"data"
        );
        assert!(
            run_fuse_future(write_fuse_file(
                core.as_ref(),
                b"/new",
                b"x",
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        if destroy {
            run_fuse_future(fs.destroy()).unwrap();
        }
        drop(fs);
        run_fuse_future(write_fuse_file(
            core.as_ref(),
            b"/new",
            b"next",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(core.as_ref(), b"/new", &Default::default())).unwrap(),
            b"next"
        );
    }
}

#[test]
fn leaf_constructor_failures_release_lookups_and_reject_directory_routes() {
    let core = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        core.as_ref(),
        b"/source",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    for failure in ["missing", "directory", "nested", "root", "duplicate"] {
        let source = core
            .lookup(core.root(), b"source", &Default::default())
            .unwrap();
        let mut mounts = vec![mount("/", core.clone(), false)];
        let mut leaves = vec![FuseLeafMount {
            mount: mount("/leaf", core.clone(), false),
            parent: core.root(),
            name: b"source".to_vec(),
        }];
        let expected = match failure {
            "missing" => {
                leaves.push(FuseLeafMount {
                    mount: mount("/absent", core.clone(), false),
                    parent: core.root(),
                    name: b"absent".to_vec(),
                });
                "ENOENT:"
            }
            "directory" => {
                leaves.push(FuseLeafMount {
                    mount: mount("/directory", core.clone(), false),
                    parent: core.root(),
                    name: b"dev".to_vec(),
                });
                "EISDIR:"
            }
            "nested" => {
                mounts.push(mount("/leaf/child", core.clone(), false));
                "ENOTDIR:"
            }
            "root" => {
                mounts.clear();
                leaves[0].mount.path = "/".into();
                "ENOTDIR:"
            }
            "duplicate" => {
                mounts.push(mount("/leaf", core.clone(), false));
                "EINVAL:"
            }
            _ => unreachable!(),
        };
        let error = MountFuse::with_leaves(mounts, leaves).err().unwrap();
        assert!(error.starts_with(expected), "{failure}: {error}");
        core.forget(source.ino, 1).unwrap();
        assert!(
            core.getattr(source.ino, None, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:"),
            "{failure}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                core.as_ref(),
                b"/source",
                &Default::default()
            ))
            .unwrap(),
            b"data"
        );
    }
}

#[test]
fn nested_leaf_keeps_readonly_and_parent_search_permissions() {
    let root = Arc::new(MemoryVfs::new().fuse());
    let nested = Arc::new(MemoryVfs::new().fuse());
    let devices = Arc::new(MemoryVfs::new().fuse());
    let dev = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    let fs = MountFuse::with_leaves(
        vec![
            mount("/", root.clone(), false),
            mount("/nested", nested.clone(), false),
        ],
        vec![FuseLeafMount {
            mount: mount("/nested/null", devices.clone(), true),
            parent: dev.ino,
            name: b"null".to_vec(),
        }],
    )
    .unwrap();
    devices.forget(dev.ino, 1).unwrap();
    let parent = fs
        .lookup(fs.root(), b"nested", &Default::default())
        .unwrap();
    let null = fs.lookup(parent.ino, b"null", &Default::default()).unwrap();
    assert!(
        run_fuse_future(read_fuse_file(&fs, b"/nested/null", &Default::default()))
            .unwrap()
            .is_empty()
    );
    assert!(
        run_fuse_future(write_fuse_file(
            &fs,
            b"/nested/null",
            b"x",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EROFS:")
    );
    assert!(
        fs.access(null.ino, 2, &Default::default())
            .unwrap_err()
            .starts_with("EROFS:")
    );
    run_fuse_future(write_fuse_file(
        &fs,
        b"/nested/keep",
        b"kept",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            nested.as_ref(),
            b"/keep",
            &Default::default()
        ))
        .unwrap(),
        b"kept"
    );
    run_fuse_future(nested.setattr(
        nested.root(),
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.lookup(parent.ino, b"null", &Default::default())
            .unwrap_err()
            .starts_with("EACCES:")
    );
    fs.forget(null.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn leaf_protects_publication_targets_and_companions_but_preserves_siblings() {
    use std::task::{Context, Poll};
    struct Source {
        bytes: Option<Vec<u8>>,
        allowed: bool,
    }
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            assert!(self.allowed, "protected route consumed publication input");
            Poll::Ready(self.bytes.take().map(Ok))
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }
    let root = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(mkdir_fuse_path(
        root.as_ref(),
        b"/work",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        root.as_ref(),
        b"/work/keep",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let devices = Arc::new(MemoryVfs::new().fuse());
    let source = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    let fs = MountFuse::with_leaves(
        vec![mount("/", root.clone(), false)],
        vec![FuseLeafMount {
            mount: mount("/work/null", devices.clone(), false),
            parent: source.ino,
            name: b"null".to_vec(),
        }],
    )
    .unwrap();
    devices.forget(source.ino, 1).unwrap();
    let parent = fs.lookup(fs.root(), b"work", &Default::default()).unwrap();
    let keep = fs.lookup(parent.ino, b"keep", &Default::default()).unwrap();
    let null = fs.lookup(parent.ino, b"null", &Default::default()).unwrap();
    let removal = [FuseEntryBinding {
        parent: parent.ino,
        name: b"null".to_vec(),
        expected: null.stat.revision.clone(),
    }];
    for route in ["target", "backup", "remove"] {
        let options = FusePublicationOptions {
            expected: keep.stat.revision.clone(),
            remove: if route == "remove" { &removal } else { &[] },
            backup: (route == "backup").then(|| FusePublicationBackup {
                parent: parent.ino,
                name: b"null".to_vec(),
                expected: null.stat.revision.clone(),
                rename: true,
                mutation: Default::default(),
            }),
            ..Default::default()
        };
        let name = if route == "target" { b"null" } else { b"keep" };
        let error = run_fuse_future(fs.publish(
            parent.ino,
            name,
            Box::new(Source {
                bytes: Some(b"new".to_vec()),
                allowed: false,
            }),
            &options,
        ))
        .unwrap_err();
        assert!(
            error.starts_with(if route == "remove" {
                "ENOTSUP:"
            } else {
                "EBUSY:"
            }),
            "{route}: {error}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                root.as_ref(),
                b"/work/keep",
                &Default::default()
            ))
            .unwrap(),
            b"old"
        );
    }
    for limit in [2, 3] {
        let options = FusePublicationOptions {
            expected: keep.stat.revision.clone(),
            max_bytes: Some(limit),
            backup: Some(FusePublicationBackup {
                parent: parent.ino,
                name: b"saved".to_vec(),
                expected: None,
                rename: true,
                mutation: Default::default(),
            }),
            ..Default::default()
        };
        let result = run_fuse_future(fs.publish(
            parent.ino,
            b"keep",
            Box::new(Source {
                bytes: Some(b"new".to_vec()),
                allowed: true,
            }),
            &options,
        ));
        if limit == 2 {
            assert!(result.unwrap_err().starts_with("EFBIG:"));
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    root.as_ref(),
                    b"/work/keep",
                    &Default::default()
                ))
                .unwrap(),
                b"old"
            );
            assert!(
                stat_fuse_path(root.as_ref(), b"/work/saved", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        } else {
            fs.forget(result.unwrap().entry.ino, 1).unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    root.as_ref(),
                    b"/work/keep",
                    &Default::default()
                ))
                .unwrap(),
                b"new"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    root.as_ref(),
                    b"/work/saved",
                    &Default::default()
                ))
                .unwrap(),
                b"old"
            );
        }
    }
    fs.forget(keep.ino, 1).unwrap();
    fs.forget(null.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
}

#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[test]
fn null_leaf_preserves_retained_real_backing_siblings_and_directory_cookies() {
    use safe_bash_rust::vfs::real::RealFuse;
    struct Tree(std::path::PathBuf);
    impl Drop for Tree {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    let tree = Tree(
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../out")
            .join(format!("fuse-mount-leaf-{}", std::process::id())),
    );
    std::fs::create_dir_all(tree.0.join("dev")).unwrap();
    std::fs::write(tree.0.join("dev/keep"), b"kept").unwrap();
    std::fs::write(tree.0.join("dev/null"), b"covered").unwrap();
    let backing = Arc::new(RealFuse::open(&tree.0, &Default::default()).unwrap());
    let devices = Arc::new(MemoryVfs::new().fuse());
    let source_parent = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    let fs = Arc::new(
        MountFuse::with_leaves(
            vec![mount("/", backing.clone(), false)],
            vec![FuseLeafMount {
                mount: mount("/dev/null", devices.clone(), false),
                parent: source_parent.ino,
                name: b"null".to_vec(),
            }],
        )
        .unwrap(),
    );
    devices.forget(source_parent.ino, 1).unwrap();
    assert_eq!(
        compare_fuse_inodes(
            fs.as_ref(),
            fs.root(),
            backing.as_ref(),
            backing.root(),
            &Default::default()
        )
        .unwrap(),
        Some(true)
    );
    let dev = fs.lookup(fs.root(), b"dev", &Default::default()).unwrap();
    let null = fs.lookup(dev.ino, b"null", &Default::default()).unwrap();
    assert_eq!(null.stat.metadata.kind, VfsEntryKind::Character);
    assert_eq!(null.boundary, Some(null.ino));
    assert!(
        fs.lookup(null.ino, b"child", &Default::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    assert!(
        fs.opendir(null.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    let dh = fs.opendir(dev.ino, &Default::default()).unwrap();
    let mut entries = Vec::new();
    let mut offset = 0;
    for _ in 0..4 {
        let page = fs
            .readdir(dev.ino, dh, offset, 1, &Default::default())
            .unwrap();
        assert!(page.entries.len() <= 1);
        for entry in page.entries {
            offset = entry.cookie;
            entries.push((entry.name, entry.kind));
        }
        if page.eof {
            break;
        }
    }
    assert_eq!(
        entries,
        vec![
            (b"null".to_vec(), VfsEntryKind::Character),
            (b"keep".to_vec(), VfsEntryKind::File)
        ]
    );
    assert_eq!(
        fs.readdir(dev.ino, dh, 0, 1, &Default::default())
            .unwrap()
            .entries[0]
            .name,
        b"null"
    );
    fs.releasedir(dev.ino, dh).unwrap();
    for name in [b"zero".as_slice(), b"full", b"random", b"urandom"] {
        assert!(
            fs.lookup(dev.ino, name, &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
    let open = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        synchronization: None,
        write_operation: None,
        special: Some(FuseSpecialType::Character),
    };
    let fh = run_fuse_future(fs.open(null.ino, &open, &Default::default())).unwrap();
    fs.forget(null.ino, 1).unwrap();
    assert!(
        fs.read(null.ino, fh, 0, 16, &Default::default())
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        fs.write(null.ino, fh, 0, b"discard", &Default::default())
            .unwrap(),
        7
    );
    assert!(
        fs.read(null.ino, fh, 0, 16, &Default::default())
            .unwrap()
            .is_empty()
    );
    fs.release(null.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.read(null.ino, fh, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/dev/keep",
            &Default::default()
        ))
        .unwrap(),
        b"kept"
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/dev/keep",
        b"changed",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(std::fs::read(tree.0.join("dev/keep")).unwrap(), b"changed");
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/dev/new",
        b"new",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(std::fs::read(tree.0.join("dev/new")).unwrap(), b"new");
    run_fuse_future(fs.unlink(dev.ino, b"new", &Default::default())).unwrap();
    assert!(!tree.0.join("dev/new").exists());
    assert!(
        run_fuse_future(fs.unlink(dev.ino, b"null", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert!(
        run_fuse_future(fs.rename(dev.ino, b"keep", dev.ino, b"null", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert!(
        run_fuse_future(fs.rename(dev.ino, b"null", dev.ino, b"moved", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert!(
        run_fuse_future(fs.rmdir(fs.root(), b"dev", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert_eq!(std::fs::read(tree.0.join("dev/null")).unwrap(), b"covered");
    let mut shell = safe_bash_rust::Shell::new(
        fs.clone(),
        safe_bash_rust::ShellOptions {
            cwd: Some("/".into()),
            mode: safe_bash_rust::BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.use_provided_devices();
    let result = shell
        .exec("printf discarded >/dev/null; cat /dev/null; cat /dev/keep")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "changed", "")
    );
    assert!(!result.used_typescript_bridge);
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("cat /dev/null")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
    let limited = ResolveFusePathOptions {
        path_limits: Some(FusePathLimits {
            max_path_bytes: 4096,
            max_path_components: 1,
            max_symlinks: 40,
        }),
        ..Default::default()
    };
    assert!(
        resolve_fuse_path(fs.as_ref(), b"/dev/null", &limited)
            .err()
            .unwrap()
            .starts_with("ENAMETOOLONG:")
    );
    std::fs::rename(tree.0.join("dev"), tree.0.join("moved")).unwrap();
    std::fs::create_dir(tree.0.join("dev")).unwrap();
    let keep = fs.lookup(dev.ino, b"keep", &Default::default()).unwrap();
    assert_eq!(keep.stat.metadata.size, 7);
    fs.forget(keep.ino, 1).unwrap();
    let retained_null = fs.lookup(dev.ino, b"null", &Default::default()).unwrap();
    assert_eq!(retained_null.ino, null.ino);
    fs.forget(retained_null.ino, 1).unwrap();
    fs.forget(dev.ino, 1).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
    assert!(
        backing
            .getattr(backing.root(), None, &Default::default())
            .is_ok()
    );
    assert!(
        devices
            .getattr(devices.root(), None, &Default::default())
            .is_ok()
    );
}
