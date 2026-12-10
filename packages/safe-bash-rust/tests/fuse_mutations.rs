use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_path;

#[test]
fn namespace_mutations_use_retained_parents_and_keep_unlinked_handles() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let dir = fuse_async::block_on(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default()))
        .unwrap()
        .entry;
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let created = fuse_async::block_on(fs.create(
        dir.ino,
        b"file",
        &FuseCreateOptions {
            access: FuseAccess::ReadWrite,
            ..Default::default()
        },
    ))
    .unwrap();
    fs.write(
        created.entry.ino,
        created.fh,
        0,
        b"old",
        &Default::default(),
    )
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/moved/file",
            &Default::default()
        ))
        .unwrap(),
        b"old"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/dir/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    let receipt = fuse_async::block_on(fs.unlink(
        dir.ino,
        b"file",
        &FuseRemoveOptions {
            return_receipt: true,
            ..Default::default()
        },
    ))
    .unwrap()
    .unwrap();
    assert_eq!(receipt.entry.metadata.nlink, Some(0));
    assert_eq!(
        fs.read(created.entry.ino, created.fh, 0, 10, &Default::default())
            .unwrap(),
        b"old"
    );
    fs.release(created.entry.ino, created.fh, &Default::default())
        .unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    fuse_async::block_on(fs.rmdir(fs.root(), b"moved", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.create(dir.ino, b"escape", &Default::default()))
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    fs.forget(dir.ino, 1).unwrap();
}

#[test]
fn create_compares_revisions_and_binding_guards_before_truncation() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"foreign",
        &Default::default(),
    ))
    .unwrap();
    let options = FuseCreateOptions {
        expected: FuseExpected::Revision(file.stat.revision.unwrap()),
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"file", &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"foreign"
    );
    let other = storage.fuse();
    let foreign = other
        .lookup(other.root(), b"file", &Default::default())
        .unwrap();
    let options = FuseCreateOptions {
        expected: FuseExpected::Revision(foreign.stat.revision.unwrap()),
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"file", &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    let options = FuseCreateOptions {
        expected: FuseExpected::Absent,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"file", &options))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/a/b",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let path = resolve_fuse_path(&fs, b"/a/b", &Default::default()).unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/a",
        b"/renamed",
        false,
        &Default::default(),
    ))
    .unwrap();
    let options = FuseCreateOptions {
        mutation: FuseMutationOptions {
            ancestors: &path.ancestors,
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.create(path.entry.ino, b"new", &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/renamed/b/new",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
}

#[test]
fn removal_receipts_are_captured_atomically_and_errors_have_no_effect() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let before = file.stat.revision.unwrap();
    let receipt = fuse_async::block_on(fs.unlink(
        fs.root(),
        b"file",
        &FuseRemoveOptions {
            expected: Some(before.clone()),
            return_receipt: true,
            ..Default::default()
        },
    ))
    .unwrap()
    .unwrap();
    assert_eq!(receipt.entry.metadata.nlink, Some(1));
    assert_ne!(receipt.entry.revision.as_ref(), Some(&before));
    assert!(
        fuse_async::block_on(fs.unlink(
            fs.root(),
            b"alias",
            &FuseRemoveOptions {
                expected: Some(before),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    let after = receipt.entry.revision.unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/alias",
        b"changed",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fuse_async::block_on(fs.unlink(
            fs.root(),
            b"alias",
            &FuseRemoveOptions {
                expected: Some(after),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert!(
        fuse_async::block_on(fs.unlink(fs.root(), b"dir", &Default::default()))
            .unwrap_err()
            .starts_with("EISDIR:")
    );
    assert!(
        fuse_async::block_on(fs.rmdir(fs.root(), b"dir", &Default::default()))
            .unwrap_err()
            .starts_with("ENOTEMPTY:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/alias",
            &Default::default()
        ))
        .unwrap(),
        b"changed"
    );
}

#[test]
fn symlink_creation_never_follows_the_final_entry_and_refuses_invalid_targets() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let link =
        fuse_async::block_on(fs.symlink(fs.root(), b"link", b"file", &Default::default())).unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"file");
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"link", &Default::default()))
            .unwrap_err()
            .starts_with("ELOOP:")
    );
    for target in [b"".as_slice(), b"bad\0target"] {
        assert!(
            fuse_async::block_on(fs.symlink(fs.root(), b"invalid", target, &Default::default()))
                .unwrap_err()
                .starts_with("EINVAL:")
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/invalid",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
}

#[test]
fn shared_creation_flags_preserve_payload_and_acquisition_semantics() {
    for fixture in include_str!("fixtures/fuse-create.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let storage = MemoryVfs::new();
        if fields[0] == "exists" {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"original",
                &Default::default(),
            ))
            .unwrap();
        }
        let fs = storage.fuse();
        let options = FuseCreateOptions {
            flag: match fields[1] {
                "w" => FuseCreateFlag::Write,
                "wx" => FuseCreateFlag::WriteExclusive,
                "a" => FuseCreateFlag::Append,
                "ax" => FuseCreateFlag::AppendExclusive,
                _ => panic!("bad fixture"),
            },
            access: FuseAccess::ReadWrite,
            ..Default::default()
        };
        match fuse_async::block_on(fs.create(fs.root(), b"file", &options)) {
            Ok(created) => {
                assert_eq!(
                    created.creation,
                    match fields[2] {
                        "created" => FuseCreation::Created,
                        "truncated" => FuseCreation::Truncated,
                        "opened" => FuseCreation::Opened,
                        _ => panic!("{fixture}"),
                    }
                );
                fs.release(created.entry.ino, created.fh, &Default::default())
                    .unwrap();
                fs.forget(created.entry.ino, 1).unwrap();
            }
            Err(error) => assert_eq!(error.split(':').next().unwrap(), fields[2], "{fixture}"),
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            if fields[3] == "empty" {
                b"".as_slice()
            } else {
                b"original"
            },
            "{fixture}"
        );
    }
}

#[test]
fn mutation_admission_checks_permissions_cancellation_and_limits_without_effects() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/",
        &FuseAttributes {
            mode: Some(0o500),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let fs = storage.fuse();
    let created = fuse_async::block_on(fs.create(fs.root(), b"file", &Default::default())).unwrap();
    assert_eq!(created.creation, FuseCreation::Truncated);
    fs.release(created.entry.ino, created.fh, &Default::default())
        .unwrap();
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"new", &Default::default()))
            .unwrap_err()
            .starts_with("EACCES:")
    );
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/",
        &FuseAttributes {
            mode: Some(0o700),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    let options = FuseCreateOptions {
        mutation: FuseMutationOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"cancelled", &options))
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    let options = FuseCreateOptions {
        own_cleanup: true,
        ..Default::default()
    };
    let owned = fuse_async::block_on(fs.create(fs.root(), b"owned", &options)).unwrap();
    fuse_async::block_on(owned.cleanup.unwrap().remove(&Default::default())).unwrap();
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"owned-dir",
        Some(0o700),
        &FuseMkdirOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    fuse_async::block_on(directory.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.mkdir(
            fs.root(),
            b"invalid-mode",
            Some(0o10000),
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EINVAL:")
    );
    for name in ["new", "cancelled", "owned", "owned-dir", "invalid-mode"] {
        assert!(
            stat_fuse_path(
                &storage.fuse(),
                format!("/{name}").as_bytes(),
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .map(|stat| stat.metadata)
            .is_err()
        );
    }
    storage.set_max_entries(2);
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"full", &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"full", Some(0o700), &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        fuse_async::block_on(fs.symlink(fs.root(), b"full", b"target", &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/full",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
}

#[test]
fn entry_guards_and_retained_directory_generations_cover_all_namespace_operations() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let guards = [FuseEntryBinding {
        parent: fs.root(),
        name: b"guard".to_vec(),
        expected: None,
    }];
    let options = FuseMutationOptions {
        entries: &guards,
        ..Default::default()
    };
    fs.check_entries(&options).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    fuse_async::block_on(fs.symlink(fs.root(), b"guard", b"target", &Default::default())).unwrap();
    assert!(
        fs.check_entries(&options)
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert!(
        fs.readdir(fs.root(), dh, 0, 10, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fs.releasedir(fs.root(), dh).unwrap();
    let options = FuseMkdirOptions {
        mutation: options,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"denied", Some(0o700), &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/denied",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    let receipt = fuse_async::block_on(fs.unlink(
        fs.root(),
        b"guard",
        &FuseRemoveOptions {
            return_receipt: true,
            ..Default::default()
        },
    ))
    .unwrap()
    .unwrap();
    assert_eq!(receipt.entry.metadata.nlink, Some(0));
    let dir = fuse_async::block_on(fs.mkdir(fs.root(), b"empty", Some(0o700), &Default::default()))
        .unwrap()
        .entry;
    let receipt = fuse_async::block_on(fs.rmdir(
        fs.root(),
        b"empty",
        &FuseRemoveOptions {
            expected: dir.stat.revision,
            return_receipt: true,
            ..Default::default()
        },
    ))
    .unwrap()
    .unwrap();
    assert_eq!(receipt.entry.metadata.nlink, Some(0));
    assert_eq!(
        receipt.parent,
        fs.getattr(fs.root(), None, &Default::default()).unwrap()
    );
}

#[test]
fn inode_relative_creators_enforce_configured_namespace_path_limits() {
    for limits in [
        safe_bash_rust::vfs::MemoryVfsLimits {
            max_path_components: 2,
            ..Default::default()
        },
        safe_bash_rust::vfs::MemoryVfsLimits {
            max_path_bytes: 4,
            ..Default::default()
        },
    ] {
        let storage = MemoryVfs::with_limits(limits).unwrap();
        let fs = storage.fuse();
        let a = fuse_async::block_on(fs.mkdir(fs.root(), b"a", Some(0o700), &Default::default()))
            .unwrap()
            .entry;
        let b = fuse_async::block_on(fs.mkdir(a.ino, b"b", Some(0o700), &Default::default()))
            .unwrap()
            .entry;
        assert!(
            fuse_async::block_on(fs.mkdir(b.ino, b"c", Some(0o700), &Default::default()))
                .unwrap_err()
                .starts_with("ENAMETOOLONG:")
        );
        assert!(
            fuse_async::block_on(fs.create(b.ino, b"c", &Default::default()))
                .unwrap_err()
                .starts_with("ENAMETOOLONG:")
        );
        assert!(
            fuse_async::block_on(fs.symlink(b.ino, b"c", b"target", &Default::default()))
                .unwrap_err()
                .starts_with("ENAMETOOLONG:")
        );
        assert!(
            stat_fuse_path(
                &storage.fuse(),
                b"/a/b/c",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .map(|stat| stat.metadata)
            .is_err()
        );
    }
}

#[test]
fn raw_memory_depth_support_is_preserved_until_a_caller_supplies_limits() {
    let storage = MemoryVfs::new();
    let legacy = MemoryVfs::new();
    let fs = storage.fuse();
    let mut parent = fs.root();
    let mut path = String::new();
    for _ in 0..257 {
        path.push_str("/d");
        run_fuse_future(mkdir_fuse_path(
            &legacy.fuse(),
            path.as_bytes(),
            &FuseMkdirPathOptions {
                mode: Some(0o700),
                ..Default::default()
            },
        ))
        .unwrap();
        let next = fuse_async::block_on(fs.mkdir(parent, b"d", Some(0o700), &Default::default()))
            .unwrap()
            .entry;
        if parent != fs.root() {
            fs.forget(parent, 1).unwrap();
        }
        parent = next.ino;
    }
    assert!(
        stat_fuse_path(
            &legacy.fuse(),
            path.as_bytes(),
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_ok()
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            path.as_bytes(),
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_ok()
    );
    fs.forget(parent, 1).unwrap();
}
