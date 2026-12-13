use safe_bash_rust::vfs::VfsEntryKind;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn install_replaces_destination_links_without_changing_their_referents() {
    for profile in ["memory", "mount", "overlay-upper", "overlay-lower"] {
        for destination in ["live", "dangling", "regular"] {
            for (backup, backup_name) in
                [("", ""), ("-b", "/out~"), ("--backup=numbered", "/out.~1~")]
            {
                // Lower-layer backup support is outside this command's contract.
                if profile == "overlay-lower" && !backup.is_empty() {
                    continue;
                }
                let lower = MemoryVfs::new();
                let upper = MemoryVfs::new();
                let storage = if profile == "overlay-lower" {
                    &lower
                } else {
                    &upper
                };
                let seed = storage.fuse();
                let bytes = b"NEW\0\xff\n";
                run_fuse_future(write_fuse_file(
                    &seed,
                    b"/source",
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(link_fuse_path(
                    &seed,
                    b"/source",
                    b"/alias",
                    false,
                    &Default::default(),
                ))
                .unwrap();
                if destination != "dangling" {
                    run_fuse_future(write_fuse_file(
                        &seed,
                        b"/target",
                        b"TARGET",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                if destination == "regular" {
                    run_fuse_future(write_fuse_file(&seed, b"/out", b"OLD", &Default::default()))
                        .unwrap();
                } else {
                    run_fuse_future(symlink_fuse_path(
                        &seed,
                        b"target",
                        b"/out",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let before = lower.export_entries().unwrap();
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "memory" => Arc::new(upper.fuse()),
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: Arc::new(upper.fuse()),
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    _ => Arc::new(
                        OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap(),
                    ),
                };
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                shell.use_provided_devices();
                let result = shell
                    .exec(&format!("install {backup} -m 640 source out"))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{profile}/{destination}/{backup}: {}",
                    result.stderr
                );
                assert_eq!(result.stderr, "");
                let entry = fs.lookup(fs.root(), b"out", &Default::default()).unwrap();
                assert_eq!(entry.stat.metadata.kind, VfsEntryKind::File);
                assert_eq!(entry.stat.metadata.mode & 0o7777, 0o640);
                fs.forget(entry.ino, 1).unwrap();
                for path in [b"/source".as_slice(), b"/alias", b"/out"] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        bytes
                    );
                }
                if destination == "dangling" {
                    assert!(
                        fs.lookup(fs.root(), b"target", &Default::default())
                            .unwrap_err()
                            .starts_with("ENOENT:")
                    );
                } else {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/target",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"TARGET"
                    );
                }
                if !backup.is_empty() {
                    if destination == "regular" {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                backup_name.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            b"OLD"
                        );
                    } else {
                        let mut entry = resolve_fuse_path(
                            fs.as_ref(),
                            backup_name.as_bytes(),
                            &ResolveFusePathOptions {
                                follow_final: false,
                                ..Default::default()
                            },
                        )
                        .unwrap();
                        assert_eq!(
                            fs.readlink(entry.entry.ino, &Default::default()).unwrap(),
                            b"target"
                        );
                        entry.forget().unwrap();
                    }
                }
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
                assert_eq!(lower.export_entries().unwrap(), before);
            }
        }
    }
}

#[test]
fn install_link_replacement_cleans_up_after_limits_and_staging_refusals() {
    use safe_bash_rust::ShellLimits;

    for in_upper in [false, true] {
        for quota in [false, true] {
            let mut completed = false;
            for limit in 0..64 {
                let lower = MemoryVfs::new();
                let upper = MemoryVfs::new();
                let seed = if in_upper { upper.fuse() } else { lower.fuse() };
                run_fuse_future(mkdir_fuse_path(&seed, b"/dir", &Default::default())).unwrap();
                run_fuse_future(write_fuse_file(
                    &seed,
                    b"/dir/source",
                    b"NEW",
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(symlink_fuse_path(
                    &seed,
                    b"source",
                    b"/dir/out",
                    &Default::default(),
                ))
                .unwrap();
                // A colliding staging name belongs to somebody else.
                run_fuse_future(write_fuse_file(
                    &seed,
                    b"/dir/.install-1",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let before = lower.export_entries().unwrap();
                if quota {
                    upper.set_max_file_bytes(2);
                }
                let fs = Arc::new(
                    OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap(),
                );
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        cwd: Some("/dir".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                shell.use_provided_devices();
                shell.set_limits(ShellLimits {
                    max_filesystem_operations: limit,
                    ..Default::default()
                });
                let result = shell.exec("install -m 600 source out");
                completed = result.as_ref().is_ok_and(|result| result.exit_code == 0);
                match result {
                    Err(error) => assert!(error.contains("maxFileSystemOperations"), "{error}"),
                    Ok(result) if result.exit_code != 0 => {
                        assert!(quota, "{}", result.stderr);
                        assert!(
                            result.stderr.contains("File too large"),
                            "{}",
                            result.stderr
                        );
                    }
                    _ => {}
                }
                let mut target = resolve_fuse_path(
                    fs.as_ref(),
                    b"/dir/out",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(
                    target.entry.stat.metadata.kind,
                    if completed {
                        VfsEntryKind::File
                    } else {
                        VfsEntryKind::Symlink
                    }
                );
                if completed {
                    assert_eq!(target.entry.stat.metadata.mode & 0o7777, 0o600);
                } else {
                    assert_eq!(
                        fs.readlink(target.entry.ino, &Default::default()).unwrap(),
                        b"source"
                    );
                }
                target.forget().unwrap();
                for path in [b"/dir/source".as_slice(), b"/dir/out"] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        b"NEW"
                    );
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/dir/.install-1",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"KEEP"
                );
                assert!(
                    upper
                        .export_entries()
                        .unwrap()
                        .iter()
                        .all(|entry| !entry.path.ends_with(".install-2"))
                );
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
                assert_eq!(lower.export_entries().unwrap(), before);
                if completed {
                    break;
                }
            }
            assert_eq!(completed, !quota);
        }
    }
}

#[path = "support/fresh_fuse.rs"]
mod fresh_fuse;

#[test]
fn install_link_replacement_rejects_changed_source_and_cleans_failed_rename() {
    for change_source in [false, true] {
        let memory = MemoryVfs::new();
        let seed = memory.fuse();
        run_fuse_future(write_fuse_file(
            &seed,
            b"/source",
            b"NEW",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &seed,
            b"source",
            b"/out",
            &Default::default(),
        ))
        .unwrap();
        let entry = seed
            .lookup(seed.root(), b"source", &Default::default())
            .unwrap();
        let fs = Arc::new(fresh_fuse::FreshFs::new(seed, entry.ino));
        if change_source {
            *fs.mutate_on_publish.lock().unwrap() = Some(b"RACE".to_vec());
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.use_provided_devices();
        let result = shell.exec("install source out").unwrap();
        assert_eq!(result.exit_code, 1);
        // FreshFs deliberately has no rename implementation.
        assert!(
            result.stderr.contains(if change_source {
                "EAGAIN: guarded entry changed"
            } else {
                "Operation not supported"
            }),
            "{}",
            result.stderr
        );
        assert!(
            memory
                .export_entries()
                .unwrap()
                .iter()
                .all(|entry| !entry.path.starts_with("/.install-"))
        );
        let link = fs
            .inner
            .lookup(fs.inner.root(), b"out", &Default::default())
            .unwrap();
        assert_eq!(
            fs.inner.readlink(link.ino, &Default::default()).unwrap(),
            b"source"
        );
        fs.inner.forget(link.ino, 1).unwrap();
        let expected = if change_source {
            b"RACE".as_slice()
        } else {
            b"NEW"
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.inner, b"/source", &Default::default())).unwrap(),
            expected
        );
        fs.inner.forget(entry.ino, 1).unwrap();
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
