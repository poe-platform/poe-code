use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;

#[test]
fn cleanup_owns_retained_parent_binding_after_lookup_release_and_rename() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/parent/tree/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"original",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let tree = fs.lookup(parent.ino, b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        parent.ino,
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    fs.check_tree_cleanup(&cleanup, tree.ino, &Default::default())
        .unwrap();
    fs.forget(tree.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/parent",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/parent/tree/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"replacement",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/moved/tree",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/parent/tree/file",
            &Default::default()
        ))
        .unwrap(),
        b"replacement"
    );
}

#[test]
fn cleanup_refuses_replaced_entries_and_failed_removal_stays_retired() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/tree",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let error = fuse_async::block_on(cleanup.remove(&Default::default())).unwrap_err();
    assert!(error.starts_with("EAGAIN:"));
    assert_eq!(
        fuse_async::block_on(cleanup.remove(&Default::default())).unwrap_err(),
        error
    );
    assert_eq!(fuse_async::block_on(cleanup.close()).unwrap_err(), error);
    assert!(
        fs.check_tree_cleanup(&cleanup, tree.ino, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    block_on(fs.destroy()).unwrap();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/tree", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
    assert!(
        stat_fuse_path(&storage.fuse(), b"/moved", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
}

#[test]
fn cleanup_close_cancellation_and_foreign_leases_preserve_data() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    let other = storage.fuse();
    let foreign = other
        .lookup(other.root(), b"tree", &Default::default())
        .unwrap();
    assert!(
        other
            .check_tree_cleanup(&cleanup, foreign.ino, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fuse_async::block_on(cleanup.close()).unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
    assert!(
        fuse_async::block_on(cleanup.remove(&Default::default()))
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        fuse_async::block_on(cleanup.remove(&FuseCleanupOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        }))
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    assert!(
        fuse_async::block_on(cleanup.remove(&Default::default()))
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    block_on(fs.destroy()).unwrap();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/tree", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
}

#[test]
fn destruction_attempts_all_owned_cleanup_and_repeats_its_first_failure() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/locked/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"locked",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/removable",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let locked = fs
        .lookup(fs.root(), b"locked", &Default::default())
        .unwrap();
    let removable = fs
        .lookup(fs.root(), b"removable", &Default::default())
        .unwrap();
    let a = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"locked",
        locked.ino,
        &Default::default(),
    ))
    .unwrap();
    let b = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"removable",
        removable.ino,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0o500),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let error = block_on(fs.destroy()).unwrap_err();
    assert!(error.starts_with("EACCES:"));
    assert_eq!(block_on(fs.destroy()).unwrap_err(), error);
    assert_eq!(
        fuse_async::block_on(a.remove(&Default::default())).unwrap_err(),
        error
    );
    fuse_async::block_on(b.remove(&Default::default())).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/removable",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/locked/file",
            &Default::default()
        ))
        .unwrap(),
        b"locked"
    );
}

#[test]
fn destruction_drains_caller_cleanup_without_reporting_its_cancellation_again() {
    for _ in 0..100 {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/tree",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = storage.fuse();
        let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
        let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            tree.ino,
            &Default::default(),
        ))
        .unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        cancel.cancel();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let removal = scope.spawn(|| {
                barrier.wait();
                fuse_async::block_on(cleanup.remove(&FuseCleanupOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                }))
            });
            barrier.wait();
            block_on(fs.destroy()).unwrap();
            if let Err(error) = removal.join().unwrap() {
                assert!(error.starts_with("ECANCELED:"));
            }
        });
    }
}

#[test]
fn cleanup_admission_checks_binding_type_guards_and_cancellation() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/other",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let other = fs.lookup(fs.root(), b"other", &Default::default()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            other.ino,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert!(
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"file",
            file.ino,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"tree".to_vec(),
        expected: None,
    };
    assert!(
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            tree.ino,
            &FuseMutationOptions {
                entries: &[absent],
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
    block_on(fs.destroy()).unwrap();
    let cancelled = safe_bash_rust::CancellationToken::new();
    cancelled.cancel();
    assert!(
        fs.check_tree_cleanup(
            &cleanup,
            tree.ino,
            &FuseOptions {
                cancel: Some(&cancelled),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    assert!(
        stat_fuse_path(&storage.fuse(), b"/tree", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
}

#[test]
fn mkdir_atomically_acquires_cleanup_and_destroy_removes_owned_tree() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"owned",
        Some(0o700),
        &FuseMkdirOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let cleanup = directory.cleanup.unwrap();
    fs.check_tree_cleanup(&cleanup, directory.entry.ino, &Default::default())
        .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/owned/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"private",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    fs.forget(directory.entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/owned",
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
fn mkdir_cleanup_refusals_have_no_effect_and_close_keeps_created_directory() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let options = FuseMkdirOptions {
        own_cleanup: true,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"invalid", Some(0o10000), &options))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    storage.set_max_entries(1);
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"full", Some(0o700), &options))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    storage.set_max_entries(3);
    let directory = fuse_async::block_on(fs.mkdir(fs.root(), b"kept", Some(0o700), &options)).unwrap();
    fuse_async::block_on(directory.cleanup.unwrap().close()).unwrap();
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"kept", Some(0o700), &options))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    block_on(fs.destroy()).unwrap();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/kept", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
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
fn detached_cleanup_parent_cannot_retarget_a_recreated_path() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let tree = fs.lookup(parent.ino, b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        parent.ino,
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/parent",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/parent/tree/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"replacement",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert!(
        fuse_async::block_on(cleanup.remove(&Default::default()))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/parent/tree/file",
            &Default::default()
        ))
        .unwrap(),
        b"replacement"
    );
    block_on(fs.destroy()).unwrap();
}

#[test]
fn destruction_attempts_multiple_failures_and_keeps_acquisition_order() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/locked/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"data",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/replaced",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let locked = fs
        .lookup(fs.root(), b"locked", &Default::default())
        .unwrap();
    let replaced = fs
        .lookup(fs.root(), b"replaced", &Default::default())
        .unwrap();
    let first = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"locked",
        locked.ino,
        &Default::default(),
    ))
    .unwrap();
    let second = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"replaced",
        replaced.ino,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0o500),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/replaced",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/replaced",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0o700),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/replaced",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/moved",
        b"/replaced",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fuse_async::block_on(first.remove(&Default::default()))
            .unwrap_err()
            .starts_with("EACCES:")
    );
    assert!(
        fuse_async::block_on(second.remove(&Default::default()))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
}

#[test]
fn memory_destroy_closes_admission_before_polling_and_stays_closed_after_drop() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let root = fs.root();
    let directory = fs.opendir(root, &Default::default()).unwrap();
    let destruction = fs.destroy();
    assert!(
        fs.getattr(root, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(destruction);
    assert!(
        fs.opendir(root, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.readdir(root, directory, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn cleanup_rechecks_atomic_observations_and_settles_conflicts() {
    for same_storage in [false, true] {
        for action in ["unchanged", "insert", "destroy"] {
            let storage = MemoryVfs::new();
            let fs = storage.fuse();
            let other = if same_storage {
                storage.clone()
            } else {
                MemoryVfs::new()
            };
            let observed = other.fuse();
            let entry = block_on(fs.mkdir(
                fs.root(),
                b"owned",
                Some(0o755),
                &FuseMkdirOptions {
                    own_cleanup: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            let cleanup = entry.cleanup.unwrap();
            fs.forget(entry.entry.ino, 1).unwrap();
            let observation = observed
                .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                    parent: observed.root(),
                    name: b"racer".to_vec(),
                    expected: None,
                }))
                .unwrap();
            match action {
                "insert" => run_fuse_future(write_fuse_file(
                    &other.fuse(),
                    b"/racer",
                    b"foreign",
                    &Default::default(),
                ))
                .unwrap(),
                "destroy" => block_on(observed.destroy()).unwrap(),
                _ => {}
            }
            let result = block_on(cleanup.remove(&FuseCleanupOptions {
                observations: &[observation],
                ..Default::default()
            }));
            if action == "unchanged" {
                result.unwrap();
                assert!(!stat_fuse_path(&storage.fuse(), b"/owned", &Default::default()).is_ok());
            } else {
                assert!(
                    result
                        .as_ref()
                        .unwrap_err()
                        .starts_with(if action == "insert" {
                            "EAGAIN:"
                        } else {
                            "EBADF:"
                        })
                );
                assert_eq!(block_on(cleanup.remove(&Default::default())), result);
                assert!(stat_fuse_path(&storage.fuse(), b"/owned", &Default::default()).is_ok());
            }
            block_on(fs.destroy()).unwrap();
            block_on(observed.destroy()).unwrap();
        }
    }
}
