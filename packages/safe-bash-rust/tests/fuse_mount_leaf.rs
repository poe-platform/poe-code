use safe_bash_rust::vfs::VfsEntryKind;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseLeafMount, FuseMount, MountFuse};
use safe_bash_rust::{BackendMode, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions};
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
    assert_eq!(null.boundary, Some(fs.root()));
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

#[test]
fn directory_mount_ancestors_shadow_files_and_symlinks_but_merge_directories() {
    for (kind, include_leaf) in [
        ("file", false),
        ("symlink", false),
        ("directory", false),
        ("file", true),
        ("symlink", true),
        ("directory", true),
    ] {
        let root = Arc::new(MemoryVfs::new().fuse());
        let checkout = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(mkdir_fuse_path(
            root.as_ref(),
            b"/hidden",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            root.as_ref(),
            b"/hidden/underlay",
            b"shadowed",
            &Default::default(),
        ))
        .unwrap();
        match kind {
            "file" => run_fuse_future(write_fuse_file(
                root.as_ref(),
                b"/git",
                b"ordinary",
                &Default::default(),
            ))
            .unwrap(),
            "symlink" => run_fuse_future(symlink_fuse_path(
                root.as_ref(),
                b"hidden",
                b"/git",
                &Default::default(),
            ))
            .unwrap(),
            _ => {
                run_fuse_future(mkdir_fuse_path(root.as_ref(), b"/git", &Default::default()))
                    .unwrap();
                run_fuse_future(write_fuse_file(
                    root.as_ref(),
                    b"/git/underlay",
                    b"visible",
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    root.as_ref(),
                    b"/git/ans",
                    b"covered",
                    &Default::default(),
                ))
                .unwrap();
            }
        }
        let mounts = vec![
            mount("/", root.clone(), false),
            mount("/git/ans", checkout.clone(), false),
        ];
        let fs = if include_leaf {
            let devices = Arc::new(MemoryVfs::with_null_device().fuse());
            let dev = devices
                .lookup(devices.root(), b"dev", &Default::default())
                .unwrap();
            let fs = MountFuse::with_leaves(
                mounts,
                vec![FuseLeafMount {
                    mount: mount("/git/null", devices.clone(), true),
                    parent: dev.ino,
                    name: b"null".to_vec(),
                }],
            )
            .unwrap();
            devices.forget(dev.ino, 1).unwrap();
            fs
        } else {
            MountFuse::new(mounts).unwrap()
        };
        let git = fs.lookup(fs.root(), b"git", &Default::default()).unwrap();
        assert_eq!(git.stat.metadata.kind, VfsEntryKind::Directory, "{kind}");
        let dh = fs.opendir(git.ino, &Default::default()).unwrap();
        let page = fs.readdir(git.ino, dh, 0, 8, &Default::default()).unwrap();
        assert!(page.eof, "{kind}");
        let mut names: Vec<_> = page.entries.into_iter().map(|entry| entry.name).collect();
        names.sort();
        let mut expected = vec![b"ans".to_vec()];
        if include_leaf {
            expected.push(b"null".to_vec());
        }
        if kind == "directory" {
            expected.push(b"underlay".to_vec());
        }
        assert_eq!(names, expected, "{kind}, leaf={include_leaf}");
        if include_leaf {
            assert!(
                run_fuse_future(read_fuse_file(&fs, b"/git/null", &Default::default()))
                    .unwrap()
                    .is_empty()
            );
        }
        fs.releasedir(git.ino, dh).unwrap();
        fs.forget(git.ino, 1).unwrap();
        let read = run_fuse_future(read_fuse_file(&fs, b"/git/underlay", &Default::default()));
        let write = run_fuse_future(write_fuse_file(
            &fs,
            b"/git/new",
            b"new",
            &Default::default(),
        ));
        if kind == "directory" {
            assert_eq!(read.unwrap(), b"visible");
            write.unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    root.as_ref(),
                    b"/git/new",
                    &Default::default(),
                ))
                .unwrap(),
                b"new"
            );
        } else {
            assert!(read.unwrap_err().starts_with("ENOENT:"), "{kind}");
            assert!(write.unwrap_err().starts_with("EROFS:"), "{kind}");
        }
        run_fuse_future(write_fuse_file(
            &fs,
            b"/git/ans/public",
            b"mounted",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(
                checkout.as_ref(),
                b"/public",
                &Default::default(),
            ))
            .unwrap(),
            b"mounted"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                root.as_ref(),
                b"/hidden/underlay",
                &Default::default(),
            ))
            .unwrap(),
            b"shadowed"
        );
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn leaf_under_a_symlink_keeps_backing_siblings_and_the_selected_leaf() {
    let storage = Arc::new(MemoryVfs::new().fuse());
    let devices = Arc::new(MemoryVfs::with_null_device().fuse());
    let dev = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    run_fuse_future(mkdir_fuse_path(
        storage.as_ref(),
        b"/siblings",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        storage.as_ref(),
        b"/siblings/regular",
        b"before",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        storage.as_ref(),
        b"/siblings/null",
        b"ordinary",
        &Default::default(),
    ))
    .unwrap();
    for (name, target) in [
        (b"/alias".as_slice(), b"siblings".as_slice()),
        (b"/root-alias", b"/"),
    ] {
        run_fuse_future(symlink_fuse_path(
            storage.as_ref(),
            target,
            name,
            &Default::default(),
        ))
        .unwrap();
    }
    run_fuse_future(symlink_fuse_path(
        storage.as_ref(),
        b"/alias/null",
        b"/null-alias",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::with_leaves(
        vec![mount("/", storage.clone(), false)],
        ["/alias/null", "/root-alias/null"]
            .into_iter()
            .map(|path| FuseLeafMount {
                mount: mount(path, devices.clone(), true),
                parent: dev.ino,
                name: b"null".to_vec(),
            })
            .collect(),
    )
    .unwrap();
    devices.forget(dev.ino, 1).unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/alias/regular", &Default::default())).unwrap(),
        b"before"
    );
    let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
    let dh = fs.opendir(alias.ino, &Default::default()).unwrap();
    let page = fs
        .readdir(alias.ino, dh, 0, 8, &Default::default())
        .unwrap();
    let mut names: Vec<_> = page.entries.into_iter().map(|entry| entry.name).collect();
    names.sort();
    assert_eq!(names, vec![b"null".to_vec(), b"regular".to_vec()]);
    assert!(page.eof);
    fs.releasedir(alias.ino, dh).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/alias/regular",
        b"after",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            storage.as_ref(),
            b"/siblings/regular",
            &Default::default()
        ))
        .unwrap(),
        b"after"
    );
    for path in [
        b"/alias/null".as_slice(),
        b"/root-alias/null",
        b"/null-alias",
    ] {
        assert!(
            run_fuse_future(read_fuse_file(&fs, path, &Default::default()))
                .unwrap()
                .is_empty()
        );
        assert!(
            run_fuse_future(write_fuse_file(&fs, path, b"x", &Default::default()))
                .unwrap_err()
                .starts_with("EROFS:")
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs,
            b"/root-alias/siblings/null",
            &Default::default()
        ))
        .unwrap(),
        b"ordinary"
    );
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn root_symlink_can_reach_a_selected_readonly_leaf() {
    let backing = Arc::new(MemoryVfs::new().fuse());
    let devices = Arc::new(MemoryVfs::with_null_device().fuse());
    let dev = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    run_fuse_future(symlink_fuse_path(
        backing.as_ref(),
        b"/dev/null",
        b"/null-alias",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::with_leaves(
        vec![mount("/", backing.clone(), false)],
        vec![FuseLeafMount {
            mount: mount("/dev/null", devices.clone(), true),
            parent: dev.ino,
            name: b"null".to_vec(),
        }],
    )
    .unwrap();
    devices.forget(dev.ino, 1).unwrap();
    assert!(
        run_fuse_future(read_fuse_file(&fs, b"/null-alias", &Default::default()))
            .unwrap()
            .is_empty()
    );
    assert!(
        run_fuse_future(write_fuse_file(
            &fs,
            b"/null-alias",
            b"x",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EROFS:")
    );
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn symlinks_reject_retargeted_guards_and_release_lookups() {
    for leaf_path in ["/dev/null", "/alias/null"] {
        let backing = Arc::new(MemoryVfs::new().fuse());
        let devices = Arc::new(MemoryVfs::with_null_device().fuse());
        for (directory, file, bytes) in [
            (
                b"/old".as_slice(),
                b"/old/value".as_slice(),
                b"old".as_slice(),
            ),
            (b"/new", b"/new/value", b"new"),
        ] {
            run_fuse_future(mkdir_fuse_path(
                backing.as_ref(),
                directory,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                backing.as_ref(),
                file,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(symlink_fuse_path(
            backing.as_ref(),
            b"old",
            b"/alias",
            &Default::default(),
        ))
        .unwrap();
        let old_link = backing
            .lookup(backing.root(), b"alias", &Default::default())
            .unwrap();
        let old_directory = backing
            .lookup(backing.root(), b"old", &Default::default())
            .unwrap();
        let dev = devices
            .lookup(devices.root(), b"dev", &Default::default())
            .unwrap();
        let fs = MountFuse::with_leaves(
            vec![mount("/", backing.clone(), false)],
            vec![FuseLeafMount {
                mount: mount(leaf_path, devices.clone(), true),
                parent: dev.ino,
                name: b"null".to_vec(),
            }],
        )
        .unwrap();
        devices.forget(dev.ino, 1).unwrap();
        let mut path = resolve_fuse_path(&fs, b"/alias/value", &Default::default()).unwrap();
        let read = FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let fh = run_fuse_future(fs.open(path.entry.ino, &read, &Default::default())).unwrap();
        run_fuse_future(backing.unlink(backing.root(), b"alias", &Default::default())).unwrap();
        run_fuse_future(symlink_fuse_path(
            backing.as_ref(),
            b"new",
            b"/alias",
            &Default::default(),
        ))
        .unwrap();
        let stale = FuseMutationOptions {
            ancestors: &path.ancestors,
            ..Default::default()
        };
        let error = run_fuse_future(fs.open(path.entry.ino, &read, &stale)).unwrap_err();
        assert!(error.starts_with("EAGAIN:"), "{error}");
        assert_eq!(
            fs.read(path.entry.ino, fh, 0, 3, &Default::default())
                .unwrap(),
            b"old"
        );
        fs.release(path.entry.ino, fh, &Default::default()).unwrap();
        path.forget().unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/alias/value", &Default::default())).unwrap(),
            b"new"
        );
        run_fuse_future(fs.destroy()).unwrap();
        for ino in [old_link.ino, old_directory.ino] {
            backing.forget(ino, 1).unwrap();
            assert!(
                backing
                    .getattr(ino, None, &Default::default())
                    .unwrap_err()
                    .starts_with("EBADF:")
            );
        }
        backing
            .getattr(backing.root(), None, &Default::default())
            .unwrap();
    }
}

#[test]
fn route_resolution_keeps_a_nested_provider_boundary() {
    let backing = Arc::new(MemoryVfs::new().fuse());
    let nested = Arc::new(MemoryVfs::new().fuse());
    let devices = Arc::new(MemoryVfs::with_null_device().fuse());
    run_fuse_future(write_fuse_file(
        backing.as_ref(),
        b"/outside",
        b"private",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        nested.as_ref(),
        b"../../outside",
        b"/escape",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        nested.as_ref(),
        b"/dev/null",
        b"/null-alias",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        nested.as_ref(),
        b"/child",
        b"/provider-alias",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        backing.as_ref(),
        b"/nested",
        b"/provider-alias",
        &Default::default(),
    ))
    .unwrap();
    let dev = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    let fs = MountFuse::with_leaves(
        vec![
            mount("/", backing.clone(), false),
            mount("/nested", nested.clone(), false),
            mount("/nested/child", Arc::new(MemoryVfs::new().fuse()), false),
        ],
        ["/nested/escape/null", "/nested/dev/null"]
            .into_iter()
            .map(|path| FuseLeafMount {
                mount: mount(path, devices.clone(), true),
                parent: dev.ino,
                name: b"null".to_vec(),
            })
            .collect(),
    )
    .unwrap();
    devices.forget(dev.ino, 1).unwrap();
    for path in [
        b"/nested/escape/null".as_slice(),
        b"/nested/provider-alias",
        b"/provider-alias",
    ] {
        let error = stat_fuse_path(&fs, path, &Default::default()).unwrap_err();
        assert!(error.starts_with("EACCES:"), "{error}");
    }
    for path in [b"/nested/dev/null".as_slice(), b"/nested/null-alias"] {
        assert!(
            run_fuse_future(read_fuse_file(&fs, path, &Default::default()))
                .unwrap()
                .is_empty()
        );
    }
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn synthetic_ancestor_publication_skips_only_unbacked_routes() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};

    for backed in [false, true] {
        let root = Arc::new(MemoryVfs::new().fuse());
        if backed {
            run_fuse_future(mkdir_fuse_path(root.as_ref(), b"/git", &Default::default())).unwrap();
        }
        let git = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            git.as_ref(),
            b"/file",
            b"changed\n",
            &Default::default(),
        ))
        .unwrap();
        let fs = Arc::new(
            MountFuse::with_leaves(
                vec![
                    mount("/", root, false),
                    mount("/git/docs", git.clone(), false),
                ],
                vec![],
            )
            .unwrap(),
        );
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("sed -i s/changed/edited/ /git/docs/file")
            .unwrap();
        if backed {
            assert_ne!(result.exit_code, 0);
            assert!(
                result
                    .stderr
                    .contains("ENOTSUP: atomic ancestry spans mount cores"),
                "{}",
                result.stderr
            );
        } else {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(git.as_ref(), b"/file", &Default::default(),)).unwrap(),
            if backed {
                b"changed\n".as_slice()
            } else {
                b"edited\n".as_slice()
            }
        );
    }
}

#[test]
fn recursive_removal_rejects_mount_roots_and_ancestors_before_child_effects() {
    for backed_ancestor in [false, true] {
        let root = Arc::new(MemoryVfs::new().fuse());
        if backed_ancestor {
            run_fuse_future(mkdir_fuse_path(root.as_ref(), b"/git", &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(
                root.as_ref(),
                b"/git/underlay",
                b"underlay",
                &Default::default(),
            ))
            .unwrap();
        }
        let docs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            docs.as_ref(),
            b"/file",
            b"preserve",
            &Default::default(),
        ))
        .unwrap();
        let fs = Arc::new(
            MountFuse::new(vec![
                mount("/", root.clone(), false),
                mount("/git/docs", docs.clone(), false),
            ])
            .unwrap(),
        );
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for target in ["/git/docs", "/git"] {
            let error = run_fuse_future(remove_fuse_path(
                fs.as_ref(),
                target.as_bytes(),
                &FuseRemovePathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap_err();
            assert!(error.starts_with("EBUSY:"), "{target}: {error}");
            for flags in ["-r", "-rf", "-rd"] {
                let command = format!("rm {flags} {target}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 1, "{command}: {}", result.stderr);
                assert_eq!(
                    run_fuse_future(read_fuse_file(docs.as_ref(), b"/file", &Default::default()))
                        .unwrap(),
                    b"preserve",
                    "{command}"
                );
            }
        }
        if backed_ancestor {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    root.as_ref(),
                    b"/git/underlay",
                    &Default::default()
                ))
                .unwrap(),
                b"underlay"
            );
        }
        run_fuse_future(mkdir_fuse_path(
            fs.as_ref(),
            b"/git/docs/ordinary/nested",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/git/docs/ordinary/nested/file",
            b"remove",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rm -rd /git/docs/ordinary").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            stat_fuse_path(fs.as_ref(), b"/git/docs/ordinary", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
        run_fuse_future(symlink_fuse_path(
            fs.as_ref(),
            b"/git/docs",
            b"/link",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rm -r /link").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            stat_fuse_path(fs.as_ref(), b"/link", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(docs.as_ref(), b"/file", &Default::default())).unwrap(),
            b"preserve"
        );
        assert_eq!(shell.exec("rm -rf /missing").unwrap().exit_code, 0);
        assert_eq!(shell.exec("rm -r /missing").unwrap().exit_code, 1);
    }
}

#[test]
fn recursive_removal_preserves_empty_directory_prompts_and_verbose_output() {
    let (mut shell, storage) = Shell::with_memory_fs();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/empty",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("printf 'n\n' | rm -ri /empty").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(stat_fuse_path(&storage.fuse(), b"/empty", &Default::default()).is_ok());
    let result = shell.exec("printf 'y\n' | rm -ri /empty").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        stat_fuse_path(&storage.fuse(), b"/empty", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/empty",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rm -rv /empty").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "removed '/empty'\n");
    assert!(
        stat_fuse_path(&storage.fuse(), b"/empty", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

#[test]
fn resolved_route_rejects_retargeted_guards_and_releases_lookups() {
    let backing = Arc::new(MemoryVfs::new().fuse());
    let devices = Arc::new(MemoryVfs::with_null_device().fuse());
    for (directory, file, bytes) in [
        (
            b"/old".as_slice(),
            b"/old/value".as_slice(),
            b"old".as_slice(),
        ),
        (b"/new", b"/new/value", b"new"),
    ] {
        run_fuse_future(mkdir_fuse_path(
            backing.as_ref(),
            directory,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            backing.as_ref(),
            file,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    run_fuse_future(symlink_fuse_path(
        backing.as_ref(),
        b"old",
        b"/alias",
        &Default::default(),
    ))
    .unwrap();
    let old_link = backing
        .lookup(backing.root(), b"alias", &Default::default())
        .unwrap();
    let old_directory = backing
        .lookup(backing.root(), b"old", &Default::default())
        .unwrap();
    let dev = devices
        .lookup(devices.root(), b"dev", &Default::default())
        .unwrap();
    let fs = MountFuse::with_leaves(
        vec![mount("/", backing.clone(), false)],
        vec![FuseLeafMount {
            mount: mount("/alias/null", devices.clone(), true),
            parent: dev.ino,
            name: b"null".to_vec(),
        }],
    )
    .unwrap();
    devices.forget(dev.ino, 1).unwrap();
    let mut path = resolve_fuse_path(&fs, b"/alias/value", &Default::default()).unwrap();
    let read = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let fh = run_fuse_future(fs.open(path.entry.ino, &read, &Default::default())).unwrap();
    run_fuse_future(backing.unlink(backing.root(), b"alias", &Default::default())).unwrap();
    run_fuse_future(symlink_fuse_path(
        backing.as_ref(),
        b"new",
        b"/alias",
        &Default::default(),
    ))
    .unwrap();
    let stale = FuseMutationOptions {
        ancestors: &path.ancestors,
        ..Default::default()
    };
    let error = run_fuse_future(fs.open(path.entry.ino, &read, &stale)).unwrap_err();
    assert!(error.starts_with("EAGAIN:"), "{error}");
    assert_eq!(
        fs.read(path.entry.ino, fh, 0, 3, &Default::default())
            .unwrap(),
        b"old"
    );
    fs.release(path.entry.ino, fh, &Default::default()).unwrap();
    path.forget().unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/alias/value", &Default::default())).unwrap(),
        b"new"
    );
    run_fuse_future(fs.destroy()).unwrap();
    for ino in [old_link.ino, old_directory.ino] {
        backing.forget(ino, 1).unwrap();
        assert!(
            backing
                .getattr(ino, None, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
    }
    backing
        .getattr(backing.root(), None, &Default::default())
        .unwrap();
}
