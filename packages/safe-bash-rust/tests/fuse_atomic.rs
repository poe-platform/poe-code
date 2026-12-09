#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn memory_mutation_rechecks_an_observed_lower_revision_before_effects() {
    let lower = MemoryVfs::new().fuse();
    let upper = MemoryVfs::new().fuse();
    block_on(write_fuse_file(
        &lower,
        b"/source",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let source = lower
        .lookup(lower.root(), b"source", &Default::default())
        .unwrap();
    let observation = lower
        .observe(FuseAtomicCondition::Revision {
            ino: source.ino,
            expected: source.stat.revision.as_ref().unwrap(),
        })
        .unwrap();
    block_on(write_fuse_file(
        &lower,
        b"/source",
        b"new",
        &Default::default(),
    ))
    .unwrap();
    let observations = [observation];
    let reason = block_on(upper.mkdir(
        upper.root(),
        b"output",
        Some(0o755),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                observations: &observations,
                ..Default::default()
            },
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    assert!(
        upper
            .lookup(upper.root(), b"output", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    lower.forget(source.ino, 1).unwrap();
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}

#[test]
fn observations_retain_directory_authority_across_forget_and_rename() {
    let lower = MemoryVfs::new().fuse();
    let upper = MemoryVfs::new().fuse();
    let dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    let observation = lower
        .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
            parent: dir.entry.ino,
            name: b"child".to_vec(),
            expected: None,
        }))
        .unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    block_on(lower.rename(
        lower.root(),
        b"dir",
        lower.root(),
        b"moved",
        &Default::default(),
    ))
    .unwrap();
    let replacement =
        block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    lower.forget(replacement.entry.ino, 1).unwrap();
    block_on(write_fuse_file(
        &lower,
        b"/dir/child",
        b"unrelated",
        &Default::default(),
    ))
    .unwrap();
    let observations = [observation];
    let options = FuseMkdirOptions {
        mutation: FuseMutationOptions {
            observations: &observations,
            ..Default::default()
        },
        ..Default::default()
    };
    let output = block_on(upper.mkdir(upper.root(), b"first", Some(0o755), &options)).unwrap();
    upper.forget(output.entry.ino, 1).unwrap();
    block_on(write_fuse_file(
        &lower,
        b"/moved/child",
        b"conflict",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        block_on(upper.mkdir(upper.root(), b"second", Some(0o755), &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}

#[test]
fn opposing_cross_storage_mutations_have_one_atomic_winner() {
    use std::sync::{Arc, Barrier, mpsc};
    for _ in 0..8 {
        let first = Arc::new(MemoryVfs::new().fuse());
        let second = Arc::new(MemoryVfs::new().fuse());
        let barrier = Arc::new(Barrier::new(2));
        let (sender, receiver) = mpsc::channel();
        let mut workers = Vec::new();
        for (destination, observed) in [
            (first.clone(), second.clone()),
            (second.clone(), first.clone()),
        ] {
            let check = observed
                .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                    parent: observed.root(),
                    name: b"winner".to_vec(),
                    expected: None,
                }))
                .unwrap();
            let sender = sender.clone();
            let barrier = barrier.clone();
            workers.push(std::thread::spawn(move || {
                let observations = [check];
                let options = FuseMkdirOptions {
                    mutation: FuseMutationOptions {
                        observations: &observations,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                barrier.wait();
                let result =
                    block_on(destination.mkdir(destination.root(), b"winner", Some(0o755), &options))
                        .map(|created| {
                            destination.forget(created.entry.ino, 1).unwrap();
                        });
                sender.send(result).unwrap();
            }));
        }
        let results: Vec<_> = (0..2)
            .map(|_| {
                receiver
                    .recv_timeout(std::time::Duration::from_secs(5))
                    .expect("atomic storage locks deadlocked")
            })
            .collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert!(
            results
                .iter()
                .find_map(|result| result.as_ref().err())
                .unwrap()
                .starts_with("EAGAIN:")
        );
        for worker in workers {
            worker.join().unwrap();
        }
        block_on(first.destroy()).unwrap();
        block_on(second.destroy()).unwrap();
    }
}

#[test]
fn same_storage_observations_do_not_relock_and_ancestor_checks_use_identity() {
    let fs = MemoryVfs::new().fuse();
    let dir = block_on(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    let observation = fs
        .observe(FuseAtomicCondition::Ancestor(&FuseAncestorBinding {
            parent: fs.root(),
            name: b"dir".to_vec(),
            ino: dir.entry.ino,
        }))
        .unwrap();
    block_on(fs.setattr(
        dir.entry.ino,
        &FuseAttributes {
            mode: Some(0o700),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    let observations = [observation.clone(), observation];
    let options = FuseMkdirOptions {
        mutation: FuseMutationOptions {
            observations: &observations,
            ..Default::default()
        },
        ..Default::default()
    };
    let created = block_on(fs.mkdir(fs.root(), b"first", Some(0o755), &options)).unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    block_on(fs.rename(fs.root(), b"dir", fs.root(), b"moved", &Default::default())).unwrap();
    assert!(
        block_on(fs.mkdir(fs.root(), b"second", Some(0o755), &options))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fs.forget(dir.entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn destruction_of_an_observed_mount_revokes_its_retained_checks() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use std::sync::Arc;
    let backing = Arc::new(MemoryVfs::new().fuse());
    let view = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: backing.clone(),
        read_only: true,
    }])
    .unwrap();
    let destination = MemoryVfs::new().fuse();
    let observation = view
        .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
            parent: view.root(),
            name: b"missing".to_vec(),
            expected: None,
        }))
        .unwrap();
    block_on(view.destroy()).unwrap();
    let observations = [observation];
    let reason = block_on(destination.mkdir(
        destination.root(),
        b"output",
        Some(0o755),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                observations: &observations,
                ..Default::default()
            },
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(reason.starts_with("EBADF:"), "{reason}");
    assert!(
        backing
            .getattr(backing.root(), None, &Default::default())
            .is_ok()
    );
    block_on(backing.destroy()).unwrap();
    block_on(destination.destroy()).unwrap();
}

#[test]
fn publication_rechecks_observations_after_source_close() {
    use std::task::{Context, Poll};
    struct Source<'a>(&'a dyn FuseFileSystem, bool, &'a std::cell::Cell<usize>);
    impl FuseByteSource for Source<'_> {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            if std::mem::replace(&mut self.1, true) {
                Poll::Ready(None)
            } else {
                Poll::Ready(Some(Ok(b"payload".to_vec())))
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.2.set(self.2.get() + 1);
            Poll::Ready(block_on(write_fuse_file(
                self.0,
                b"/source",
                b"changed",
                &Default::default(),
            )))
        }
    }
    let lower = MemoryVfs::new().fuse();
    let upper = MemoryVfs::new().fuse();
    block_on(write_fuse_file(
        &lower,
        b"/source",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let entry = lower
        .lookup(lower.root(), b"source", &Default::default())
        .unwrap();
    let observations = [lower
        .observe(FuseAtomicCondition::Revision {
            ino: entry.ino,
            expected: entry.stat.revision.as_ref().unwrap(),
        })
        .unwrap()];
    lower.forget(entry.ino, 1).unwrap();
    let closes = std::cell::Cell::new(0);
    let reason = block_on(upper.publish(
        upper.root(),
        b"output",
        Box::new(Source(&lower, false, &closes)),
        &FusePublicationOptions {
            mutation: FuseMutationOptions {
                observations: &observations,
                ..Default::default()
            },
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    assert_eq!(closes.get(), 1);
    assert!(
        upper
            .lookup(upper.root(), b"output", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}

#[test]
fn caller_cancellation_precedes_a_changed_cross_storage_observation() {
    let lower = MemoryVfs::new().fuse();
    let upper = MemoryVfs::new().fuse();
    let observations = [lower
        .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
            parent: lower.root(),
            name: b"conflict".to_vec(),
            expected: None,
        }))
        .unwrap()];
    let created =
        block_on(lower.mkdir(lower.root(), b"conflict", Some(0o755), &Default::default())).unwrap();
    lower.forget(created.entry.ino, 1).unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    let reason = block_on(upper.mkdir(
        upper.root(),
        b"output",
        Some(0o755),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                observations: &observations,
                ..Default::default()
            },
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(reason.starts_with("ECANCELED:"), "{reason}");
    assert!(
        upper
            .lookup(upper.root(), b"output", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}
