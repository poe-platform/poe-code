use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use super::fuse_async;
use safe_bash_rust::CancellationToken;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use std::collections::VecDeque;
use std::future::Future;
use std::pin::pin;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use std::task::{Context, Poll, Wake, Waker};

struct WakeCount(AtomicUsize);
impl Wake for WakeCount {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}
struct Source {
    chunks: VecDeque<Result<Vec<u8>, String>>,
    pending: bool,
    polls: Arc<AtomicUsize>,
    closes: Arc<AtomicUsize>,
}
impl FuseByteSource for Source {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        self.polls.fetch_add(1, Ordering::Relaxed);
        if self.pending {
            Poll::Pending
        } else {
            Poll::Ready(self.chunks.pop_front())
        }
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.closes.fetch_add(1, Ordering::Relaxed);
        Poll::Ready(Ok(()))
    }
}
fn source(chunks: &[&[u8]], pending: bool) -> (Box<Source>, Arc<AtomicUsize>, Arc<AtomicUsize>) {
    let polls = Arc::new(AtomicUsize::new(0));
    let closes = Arc::new(AtomicUsize::new(0));
    (
        Box::new(Source {
            chunks: chunks.iter().map(|c| Ok(c.to_vec())).collect(),
            pending,
            polls: polls.clone(),
            closes: closes.clone(),
        }),
        polls,
        closes,
    )
}
fn ready<T>(future: impl Future<Output = T>) -> T {
    let waker = Waker::from(Arc::new(WakeCount(AtomicUsize::new(0))));
    match pin!(future).poll(&mut Context::from_waker(&waker)) {
        Poll::Ready(value) => value,
        Poll::Pending => panic!("unexpected pending operation"),
    }
}

#[test]
fn publication_is_private_and_keeps_replaced_handles_alive() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let old = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = fuse_async::block_on(fs.open(
        old.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::ReadWrite,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let (input, polls, closes) = source(&[b"new", b" contents"], false);
    let published = ready(fs.publish(
        fs.root(),
        b"file",
        input,
        &FusePublicationOptions {
            expected: old.stat.revision,
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_ne!(published.entry.ino, old.ino);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"new contents"
    );
    assert_eq!(
        fs.read(old.ino, fh, 0, 20, &Default::default()).unwrap(),
        b"old"
    );
    assert_eq!(polls.load(Ordering::Relaxed), 3);
    assert_eq!(closes.load(Ordering::Relaxed), 1);
    fuse_async::block_on(published.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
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
fn cancellation_wakes_pending_source_and_destruction_drains_it() {
    for destroying in [false, true] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let cancel = CancellationToken::new();
        let options = FusePublicationOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let (input, polls, closes) = source(&[], true);
        let mut publication = fs.publish(fs.root(), b"file", input, &options);
        let wakes = Arc::new(WakeCount(AtomicUsize::new(0)));
        let waker = Waker::from(wakes.clone());
        let mut cx = Context::from_waker(&waker);
        assert!(publication.as_mut().poll(&mut cx).is_pending());
        let mut destruction = destroying.then(|| fs.destroy());
        if let Some(destruction) = destruction.as_mut() {
            assert!(wakes.0.load(Ordering::Relaxed) > 0);
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
        } else {
            cancel.cancel();
        }
        assert!(wakes.0.load(Ordering::Relaxed) > 0);
        let result = match publication.as_mut().poll(&mut cx) {
            Poll::Ready(result) => result,
            _ => panic!("cancellation did not retire source"),
        };
        assert!(
            result
                .unwrap_err()
                .starts_with(if destroying { "EBADF:" } else { "ECANCELED:" })
        );
        assert_eq!(polls.load(Ordering::Relaxed), 1);
        assert_eq!(closes.load(Ordering::Relaxed), 1);
        assert!(
            stat_fuse_path(
                &storage.fuse(),
                b"/file",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .map(|stat| stat.metadata)
            .is_err()
        );
        ready(destruction.unwrap_or_else(|| fs.destroy())).unwrap();
    }
}

#[test]
fn invalid_options_do_not_acquire_a_producer() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let (input, polls, closes) = source(&[], false);
    assert!(
        ready(fs.publish(
            fs.root(),
            b"file",
            input,
            &FusePublicationOptions {
                mode: Some(0o10000),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EINVAL:")
    );
    assert_eq!(polls.load(Ordering::Relaxed), 0);
    assert_eq!(closes.load(Ordering::Relaxed), 0);
}

struct Hook<R, C> {
    read: R,
    close: C,
}
impl<R, C> FuseByteSource for Hook<R, C>
where
    R: FnMut() -> Poll<Option<Result<Vec<u8>, String>>>,
    C: FnMut() -> Poll<Result<(), String>>,
{
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        (self.read)()
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        (self.close)()
    }
}

#[test]
fn publication_pins_parent_through_forget_and_follows_its_rename() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent",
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
    let mut n = 0;
    let input = Hook {
        read: || {
            n += 1;
            if n == 1 {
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
                    b"/parent",
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
                Poll::Ready(Some(Ok(b"data".to_vec())))
            } else {
                assert!(
                    stat_fuse_path(
                        &storage.fuse(),
                        b"/moved/file",
                        &ResolveFusePathOptions {
                            follow_final: false,
                            ..Default::default()
                        }
                    )
                    .map(|stat| stat.metadata)
                    .is_err()
                );
                Poll::Ready(None)
            }
        },
        close: || {
            assert!(
                stat_fuse_path(
                    &storage.fuse(),
                    b"/moved/file",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .map(|stat| stat.metadata)
                .is_err()
            );
            Poll::Ready(Ok(()))
        },
    };
    let result =
        ready(fs.publish(parent.ino, b"file", Box::new(input), &Default::default())).unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/moved/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/parent/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert!(
        fs.getattr(parent.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(result.entry.ino, 1).unwrap();
}

#[test]
fn late_guards_and_companion_conflicts_leave_all_names_unchanged() {
    for conflict in ["destination", "companion", "ancestor"] {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/parent",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = "/parent/file";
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
                b"old",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/companion",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let fs = storage.fuse();
        let parent = fs
            .lookup(fs.root(), b"parent", &Default::default())
            .unwrap();
        let entry = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
        let companion = fs
            .lookup(fs.root(), b"companion", &Default::default())
            .unwrap();
        let remove = [FuseEntryBinding {
            parent: fs.root(),
            name: b"companion".to_vec(),
            expected: companion.stat.revision,
        }];
        let ancestors = [FuseAncestorBinding {
            parent: fs.root(),
            name: b"parent".to_vec(),
            ino: parent.ino,
        }];
        let mut n = 0;
        let input = Hook {
            read: || {
                n += 1;
                if n == 1 {
                    return Poll::Ready(Some(Ok(b"new".to_vec())));
                }
                match conflict {
                    "destination" => run_fuse_future(async {
                        let fixture_fs = storage.fuse();
                        let fixture_path = "/parent/file";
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
                            b"foreign",
                            &Default::default(),
                        )
                        .await
                    })
                    .unwrap(),
                    "companion" => run_fuse_future(write_fuse_file(
                        &storage.fuse(),
                        b"/companion",
                        b"foreign",
                        &Default::default(),
                    ))
                    .unwrap(),
                    "ancestor" => run_fuse_future(rename_fuse_path(
                        &storage.fuse(),
                        b"/parent",
                        b"/moved",
                        false,
                        &Default::default(),
                    ))
                    .unwrap(),
                    _ => unreachable!(),
                }
                Poll::Ready(None)
            },
            close: || Poll::Ready(Ok(())),
        };
        let result = ready(fs.publish(
            parent.ino,
            b"file",
            Box::new(input),
            &FusePublicationOptions {
                expected: entry.stat.revision,
                remove: &remove,
                mutation: FuseMutationOptions {
                    ancestors: &ancestors,
                    ..Default::default()
                },
                ..Default::default()
            },
        ));
        assert!(result.unwrap_err().starts_with("EAGAIN:"), "{conflict}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                (if conflict == "ancestor" {
                    "/moved/file"
                } else {
                    "/parent/file"
                })
                .as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            if conflict == "destination" {
                b"foreign".as_slice()
            } else {
                b"old"
            }
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/companion",
                &Default::default()
            ))
            .unwrap(),
            if conflict == "companion" {
                b"foreign".as_slice()
            } else {
                b"keep"
            }
        );
    }
}

#[test]
fn backup_uses_independent_bytes_and_preserve_identity_updates_aliases() {
    for backup in [false, true] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"old",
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
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/backup",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let fs = storage.fuse();
        let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let old_backup = fs
            .lookup(fs.root(), b"backup", &Default::default())
            .unwrap();
        let fh = fuse_async::block_on(fs.open(
            entry.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::ReadWrite,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let (input, _, _) = source(&[b"new", b" data"], false);
        let result = ready(fs.publish(
            fs.root(),
            b"file",
            input,
            &FusePublicationOptions {
                expected: entry.stat.revision,
                preserve_identity: !backup,
                backup: backup.then_some(FusePublicationBackup { rename: false,
                    parent: fs.root(),
                    name: b"backup".to_vec(),
                    expected: old_backup.stat.revision,
                    mutation: Default::default(),
                }),
                mode: Some(0o640),
                atime_ns: Some(-123_000_000),
                mtime_ns: Some(456_000_000),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(result.entry.ino == entry.ino, !backup);
        assert_eq!(result.entry.stat.metadata.mode, 0o100640);
        assert_eq!(result.entry.stat.metadata.atime_ms, -123.0);
        assert_eq!(result.entry.stat.metadata.mtime_ms, 456.0);
        assert_eq!(
            fs.read(entry.ino, fh, 0, 20, &Default::default()).unwrap(),
            if backup {
                b"old".as_slice()
            } else {
                b"new data"
            }
        );
        fs.write(entry.ino, fh, 0, b"xxx", &Default::default())
            .unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/backup",
                &Default::default()
            ))
            .unwrap(),
            if backup { b"old".as_slice() } else { b"keep" }
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            if backup {
                b"new data".as_slice()
            } else {
                b"xxx data"
            }
        );
    }
}

#[test]
fn symlink_backup_and_companion_removal_do_not_follow_targets() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/target",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"target",
        b"/file",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"target",
        b"/companion",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let (input, _, _) = source(&[b"new"], false);
    let first = ready(fs.publish(
        fs.root(),
        b"file",
        input,
        &FusePublicationOptions {
            expected: entry.stat.revision,
            backup: Some(FusePublicationBackup { rename: false,
                parent: fs.root(),
                name: b"backup".to_vec(),
                expected: None,
                mutation: Default::default(),
            }),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        {
            let fixture_fs = storage.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/backup",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "target"
    );
    let companion = fs
        .lookup(fs.root(), b"companion", &Default::default())
        .unwrap();
    let removed = [FuseEntryBinding {
        parent: fs.root(),
        name: b"companion".to_vec(),
        expected: companion.stat.revision,
    }];
    let (input, _, _) = source(&[b"again"], false);
    ready(fs.publish(
        fs.root(),
        b"file",
        input,
        &FusePublicationOptions {
            expected: first.entry.stat.revision,
            remove: &removed,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/companion",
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
            b"/target",
            &Default::default()
        ))
        .unwrap(),
        b"keep"
    );
}

#[test]
fn publication_size_limits_stop_pulls_and_logical_capacity_checks_at_commit() {
    for storage_limit in [false, true] {
        let storage = MemoryVfs::new();
        if storage_limit {
            storage.set_max_total_bytes(3);
        }
        let fs = storage.fuse();
        let (input, polls, closes) = source(&[b"abc", b"d", b"never"], false);
        let result = ready(fs.publish(
            fs.root(),
            b"file",
            input,
            &FusePublicationOptions {
                max_bytes: (!storage_limit).then_some(3),
                ..Default::default()
            },
        ));
        assert!(
            result
                .unwrap_err()
                .starts_with(if storage_limit { "ENOSPC:" } else { "EFBIG:" })
        );
        assert_eq!(
            polls.load(Ordering::Relaxed),
            if storage_limit { 4 } else { 2 }
        );
        assert_eq!(closes.load(Ordering::Relaxed), 1);
        assert!(
            stat_fuse_path(
                &storage.fuse(),
                b"/file",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .map(|stat| stat.metadata)
            .is_err()
        );
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/reuse",
            b"abc",
            &Default::default(),
        ))
        .unwrap();
    }
}

#[test]
fn destruction_waits_for_source_cleanup_without_repeating_caller_errors() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let close_ready = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let input = Hook {
        read: || Poll::Ready(Some(Err("EIO: producer".into()))),
        close: || {
            if close_ready.load(Ordering::Relaxed) {
                Poll::Ready(Err("EIO: cleanup".into()))
            } else {
                Poll::Pending
            }
        },
    };
    let options = FusePublicationOptions::default();
    let mut publication = fs.publish(fs.root(), b"file", Box::new(input), &options);
    let waker = Waker::from(Arc::new(WakeCount(AtomicUsize::new(0))));
    let mut cx = Context::from_waker(&waker);
    assert!(publication.as_mut().poll(&mut cx).is_pending());
    let mut destruction = fs.destroy();
    assert!(destruction.as_mut().poll(&mut cx).is_pending());
    assert_eq!(ready(publication).unwrap_err(), "EIO: producer");
    ready(destruction).unwrap();
    ready(fs.destroy()).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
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
fn failed_source_close_does_not_publish_and_dropping_pending_future_reclaims_stage() {
    let storage = MemoryVfs::new();
    storage.set_max_total_bytes(3);
    let fs = storage.fuse();
    let mut n = 0;
    let input = Hook {
        read: || {
            n += 1;
            Poll::Ready((n == 1).then(|| Ok(b"abc".to_vec())))
        },
        close: || Poll::Ready(Err("EIO: close".into())),
    };
    assert_eq!(
        ready(fs.publish(fs.root(), b"file", Box::new(input), &Default::default())).unwrap_err(),
        "EIO: close"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    let mut n = 0;
    let input = Hook {
        read: || {
            n += 1;
            if n == 1 {
                Poll::Ready(Some(Ok(b"abc".to_vec())))
            } else {
                Poll::Pending
            }
        },
        close: || Poll::Ready(Ok(())),
    };
    let options = FusePublicationOptions::default();
    let mut publication = fs.publish(fs.root(), b"file", Box::new(input), &options);
    let waker = Waker::from(Arc::new(WakeCount(AtomicUsize::new(0))));
    assert!(
        publication
            .as_mut()
            .poll(&mut Context::from_waker(&waker))
            .is_pending()
    );
    // A pending private publication does not occupy logical live-file bytes.
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/reuse",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    drop(publication);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/reuse",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    ready(fs.destroy()).unwrap();
}

#[test]
fn shared_publication_fixture_preserves_entry_kind_revision_and_identity_rules() {
    for row in include_str!("../fixtures/fuse-publication.tsv").lines() {
        let columns: Vec<_> = row.split('\t').collect();
        let [kind, expectation, operation, outcome] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        match *kind {
            "file" => run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/entry",
                b"old",
                &Default::default(),
            ))
            .unwrap(),
            "symlink" => run_fuse_future(symlink_fuse_path(
                &storage.fuse(),
                b"missing",
                b"/entry",
                &Default::default(),
            ))
            .unwrap(),
            "directory" => {
                run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/entry",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            }
            "absent" => (),
            _ => unreachable!(),
        }
        let fs = storage.fuse();
        let original = fs.lookup(fs.root(), b"entry", &Default::default()).ok();
        let expected = if *expectation == "absent" {
            None
        } else {
            original.as_ref().unwrap().stat.revision.clone()
        };
        if *expectation == "stale" {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/entry",
                b"foreign",
                &Default::default(),
            ))
            .unwrap();
        }
        let before = storage.export_entries().unwrap();
        let (input, _, _) = source(&[b"new", b" data"], false);
        let result = ready(fs.publish(
            fs.root(),
            b"entry",
            input,
            &FusePublicationOptions {
                expected,
                preserve_identity: *operation == "preserve",
                ..Default::default()
            },
        ));
        if *outcome == "OK" {
            let published = result.unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/entry",
                    &Default::default()
                ))
                .unwrap(),
                b"new data"
            );
            if let Some(original) = original {
                assert_eq!(
                    published.entry.ino == original.ino,
                    *operation == "preserve",
                    "{row}"
                );
            }
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{outcome}:")),
                "{row}"
            );
            assert_eq!(
                format!("{:?}", storage.export_entries().unwrap()),
                format!("{before:?}"),
                "{row}"
            );
        }
    }
}

#[test]
fn producer_errors_precede_target_conflicts_and_thread_local_sources_work() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let count = std::rc::Rc::new(std::cell::Cell::new(0));
    let input = Hook {
        read: || {
            count.set(count.get() + 1);
            Poll::Ready(Some(Err("EIO: producer".into())))
        },
        close: || Poll::Ready(Err("EIO: cleanup".into())),
    };
    assert_eq!(
        ready(fs.publish(fs.root(), b"file", Box::new(input), &Default::default())).unwrap_err(),
        "EIO: producer"
    );
    assert_eq!(count.get(), 1);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"old"
    );
    ready(fs.destroy()).unwrap();
}

#[test]
fn backup_quota_refusal_and_late_revision_conflicts_have_no_partial_effects() {
    for quota in [false, true] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"old",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/backup",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        if quota {
            storage.set_max_total_bytes(10);
        }
        let fs = storage.fuse();
        let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let backup = fs
            .lookup(fs.root(), b"backup", &Default::default())
            .unwrap();
        let mut n = 0;
        let input = Hook {
            read: || {
                n += 1;
                if n == 1 {
                    Poll::Ready(Some(Ok(b"new".to_vec())))
                } else {
                    if !quota {
                        run_fuse_future(write_fuse_file(
                            &storage.fuse(),
                            b"/backup",
                            b"foreign",
                            &Default::default(),
                        ))
                        .unwrap();
                    }
                    Poll::Ready(None)
                }
            },
            close: || Poll::Ready(Ok(())),
        };
        let result = ready(fs.publish(
            fs.root(),
            b"file",
            Box::new(input),
            &FusePublicationOptions {
                expected: entry.stat.revision,
                backup: Some(FusePublicationBackup { rename: false,
                    parent: fs.root(),
                    name: b"backup".to_vec(),
                    expected: backup.stat.revision,
                    mutation: Default::default(),
                }),
                ..Default::default()
            },
        ));
        assert!(
            result
                .unwrap_err()
                .starts_with(if quota { "ENOSPC:" } else { "EAGAIN:" })
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            b"old"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/backup",
                &Default::default()
            ))
            .unwrap(),
            if quota {
                b"keep".as_slice()
            } else {
                b"foreign"
            }
        );
    }
}

#[test]
fn owned_publication_refuses_foreign_writes_and_detached_parent_without_deleting_replacements() {
    for detach in [false, true] {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/parent",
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
        let (input, _, _) = source(&[b"data"], false);
        let result = ready(fs.publish(
            parent.ino,
            b"file",
            input,
            &FusePublicationOptions {
                own_cleanup: true,
                ..Default::default()
            },
        ))
        .unwrap();
        if detach {
            fuse_async::block_on(fs.unlink(parent.ino, b"file", &Default::default())).unwrap();
            fuse_async::block_on(fs.rmdir(fs.root(), b"parent", &Default::default())).unwrap();
            run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/parent",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
        }
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = "/parent/file";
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
                b"foreign",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        assert!(
            fuse_async::block_on(result.cleanup.unwrap().remove(&Default::default()))
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/parent/file",
                &Default::default()
            ))
            .unwrap(),
            b"foreign"
        );
        ready(fs.destroy()).unwrap();
    }
}

#[test]
fn cancellation_during_pending_close_retires_source_without_waiting_on_producer() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let cancel = CancellationToken::new();
    let options = FusePublicationOptions {
        mutation: FuseMutationOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        },
        ..Default::default()
    };
    let input = Hook {
        read: || Poll::Ready(None),
        close: || Poll::Pending,
    };
    let mut publication = fs.publish(fs.root(), b"file", Box::new(input), &options);
    let wakes = Arc::new(WakeCount(AtomicUsize::new(0)));
    let waker = Waker::from(wakes.clone());
    let mut cx = Context::from_waker(&waker);
    assert!(publication.as_mut().poll(&mut cx).is_pending());
    cancel.cancel();
    assert!(
        wakes.0.load(Ordering::Relaxed) > 0,
        "close waiter was not notified"
    );
    assert!(ready(publication).unwrap_err().starts_with("ECANCELED:"));
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    ready(fs.destroy()).unwrap();
}

#[test]
fn preserve_identity_revalidates_file_kind_even_with_a_provider_constructed_receipt() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"missing",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let link = fs.lookup(fs.root(), b"link", &Default::default()).unwrap();
    let mut future_stat = link.stat.metadata;
    future_stat.revision = future_stat.revision.map(|revision| revision + 1);
    let expected = FuseStat::new(fs.root().scope, future_stat).revision;
    let input = Hook {
        read: || {
            run_fuse_future(rename_fuse_path(
                &storage.fuse(),
                b"/link",
                b"/file",
                false,
                &Default::default(),
            ))
            .unwrap();
            Poll::Ready(None)
        },
        close: || Poll::Ready(Ok(())),
    };
    let result = ready(fs.publish(
        fs.root(),
        b"file",
        Box::new(input),
        &FusePublicationOptions {
            expected,
            preserve_identity: true,
            ..Default::default()
        },
    ));
    assert!(result.unwrap_err().starts_with("EINVAL:"));
    assert_eq!(
        {
            let fixture_fs = storage.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/file",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "missing"
    );
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/usable",
        b"still usable",
        &Default::default(),
    ))
    .unwrap();
    ready(fs.destroy()).unwrap();
}

fn batch_file<'a>(
    parent: FuseInode,
    name: &[u8],
    expected: Option<FuseRevision>,
    source: Box<dyn FuseByteSource + 'a>,
) -> FuseBatchFile<'a> {
    FuseBatchFile {
        parent,
        name: name.to_vec(),
        source,
        expected,
        mode: None,
        max_bytes: None,
        atime_ns: None,
        mtime_ns: None,
    }
}

#[test]
fn batch_preflights_every_target_before_acquiring_a_producer() {
    let fs = MemoryVfs::new().fuse();
    let other = MemoryVfs::new().fuse();
    for (parent, code) in [(fs.root(), "EINVAL:"), (other.root(), "EBADF:")] {
        let (first, first_polls, _) = source(&[b"A"], false);
        let (second, second_polls, _) = source(&[b"B"], false);
        let files = vec![
            batch_file(fs.root(), b"a", None, first),
            batch_file(parent, b"a", None, second),
        ];
        let error = ready(fs.publish_batch(files, &Default::default())).unwrap_err();
        assert!(error.starts_with(code), "{error}");
        assert_eq!(first_polls.load(Ordering::Relaxed), 0);
        assert_eq!(second_polls.load(Ordering::Relaxed), 0);
        assert!(fs.lookup(fs.root(), b"a", &Default::default()).is_err());
    }
}

#[test]
fn batch_commits_ordered_new_inodes_and_preserves_the_replaced_reader() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    let fs = MemoryVfs::new().fuse();
    let old = ready(fs.publish(
        fs.root(),
        b"b",
        source(&[b"old"], false).0,
        &Default::default(),
    ))
    .unwrap()
    .entry;
    let old_fh = ready(fs.open(
        old.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let mut first = batch_file(
        fs.root(),
        b"b",
        old.stat.revision.clone(),
        source(&[b"n", b"ew"], false).0,
    );
    first.mode = Some(0o640);
    first.mtime_ns = Some(123_000_000);
    let second = batch_file(fs.root(), b"a", None, source(&[b"A"], false).0);
    let result = ready(fs.publish_batch(vec![first, second], &Default::default())).unwrap();
    assert_eq!(result.len(), 2);
    assert_ne!(result[0].ino, old.ino);
    assert_eq!(result[0].stat.metadata.mode & 0o7777, 0o640);
    assert_eq!(result[0].stat.metadata.mtime_ms, 123.0);
    assert_eq!(result[0].stat.metadata.size, 3);
    assert_eq!(result[1].stat.metadata.size, 1);
    assert_eq!(
        ready(read_fuse_file(&fs, b"/b", &Default::default())).unwrap(),
        b"new"
    );
    assert_eq!(
        ready(read_fuse_file(&fs, b"/a", &Default::default())).unwrap(),
        b"A"
    );
    assert_eq!(
        fs.read(old.ino, old_fh, 0, 8, &Default::default()).unwrap(),
        b"old"
    );
    fs.release(old.ino, old_fh, &Default::default()).unwrap();
    fs.forget(old.ino, 1).unwrap();
    for entry in result {
        fs.forget(entry.ino, 1).unwrap();
    }
}

#[test]
fn batch_checks_source_bindings_at_commit_without_publishing_an_earlier_member() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    struct Change<'a> {
        fs: &'a dyn FuseFileSystem,
        entry: Option<FuseEntry>,
    }
    impl FuseByteSource for Change<'_> {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            let Some(entry) = self.entry.take() else {
                return Poll::Ready(None);
            };
            let changed = ready(self.fs.publish(
                self.fs.root(),
                b"input",
                source(&[b"next"], false).0,
                &FusePublicationOptions {
                    expected: entry.stat.revision,
                    ..Default::default()
                },
            ))
            .unwrap();
            self.fs.forget(changed.entry.ino, 1).unwrap();
            self.fs.forget(entry.ino, 1).unwrap();
            Poll::Ready(Some(Ok(b"B".to_vec())))
        }

        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }

    let fs = MemoryVfs::new().fuse();
    let input = ready(fs.publish(
        fs.root(),
        b"input",
        source(&[b"original"], false).0,
        &Default::default(),
    ))
    .unwrap()
    .entry;
    let bindings = [FuseEntryBinding {
        parent: fs.root(),
        name: b"input".to_vec(),
        expected: input.stat.revision.clone(),
    }];
    let (first, _, closed) = source(&[b"A"], false);
    let files = vec![
        batch_file(fs.root(), b"a", None, first),
        batch_file(
            fs.root(),
            b"b",
            None,
            Box::new(Change {
                fs: &fs,
                entry: Some(input),
            }),
        ),
    ];
    let error = ready(fs.publish_batch(
        files,
        &FuseMutationOptions {
            entries: &bindings,
            ..Default::default()
        },
    ))
    .unwrap_err();
    assert!(error.starts_with("EAGAIN:"), "{error}");
    assert_eq!(closed.load(Ordering::Relaxed), 1);
    for name in [b"a", b"b"] {
        assert!(fs.lookup(fs.root(), name, &Default::default()).is_err());
    }
    assert_eq!(
        ready(read_fuse_file(&fs, b"/input", &Default::default())).unwrap(),
        b"next"
    );
}

#[test]
fn batch_rolls_back_limits_and_cancellation_then_reuses_the_capacity() {
    let fs = MemoryVfs::with_limits(safe_bash_rust::MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap()
    .fuse();
    let make =
        |name: &[u8], bytes: &[u8]| batch_file(fs.root(), name, None, source(&[bytes], false).0);
    let error = ready(fs.publish_batch(
        vec![make(b"a", b"AA"), make(b"b", b"BB")],
        &Default::default(),
    ))
    .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    let (pending, _, closed) = source(&[], true);
    let cancel = CancellationToken::new();
    let options = FuseMutationOptions {
        operation: FuseOptions {
            cancel: Some(&cancel),
            ..Default::default()
        },
        ..Default::default()
    };
    let mut batch = fs.publish_batch(
        vec![
            make(b"a", b"AA"),
            batch_file(fs.root(), b"b", None, pending),
        ],
        &options,
    );
    let wakes = Arc::new(WakeCount(AtomicUsize::new(0)));
    let waker = Waker::from(wakes.clone());
    let mut cx = Context::from_waker(&waker);
    assert!(batch.as_mut().poll(&mut cx).is_pending());
    for name in [b"a", b"b"] {
        assert!(fs.lookup(fs.root(), name, &Default::default()).is_err());
    }
    cancel.cancel();
    assert!(wakes.0.load(Ordering::Relaxed) > 0);
    let Poll::Ready(Err(error)) = batch.as_mut().poll(&mut cx) else {
        panic!("cancelled batch did not settle");
    };
    assert!(error.starts_with("ECANCELED:"), "{error}");
    assert_eq!(closed.load(Ordering::Relaxed), 1);
    drop(batch);
    let entries = ready(fs.publish_batch(
        vec![make(b"a", b"AA"), make(b"b", b"B")],
        &Default::default(),
    ))
    .unwrap();
    for entry in entries {
        fs.forget(entry.ino, 1).unwrap();
    }
}

#[test]
fn batch_reclaims_quota_when_it_replaces_every_closed_link() {
    let fs = MemoryVfs::with_limits(safe_bash_rust::MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap()
    .fuse();
    let first = ready(fs.publish(
        fs.root(),
        b"a",
        source(&[b"old"], false).0,
        &Default::default(),
    ))
    .unwrap()
    .entry;
    let second = ready(fs.link(first.ino, fs.root(), b"b", &Default::default())).unwrap();
    fs.forget(first.ino, 1).unwrap();
    fs.forget(second.ino, 1).unwrap();
    let snapshot = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    fs.forget(snapshot.ino, 1).unwrap();
    let files = vec![
        batch_file(
            fs.root(),
            b"a",
            snapshot.stat.revision.clone(),
            source(&[b"A"], false).0,
        ),
        batch_file(
            fs.root(),
            b"b",
            snapshot.stat.revision,
            source(&[b"BB"], false).0,
        ),
    ];
    let entries = ready(fs.publish_batch(files, &Default::default())).unwrap();
    assert_ne!(entries[0].ino, entries[1].ino);
    for entry in entries {
        fs.forget(entry.ino, 1).unwrap();
    }
}

#[test]
fn batch_routes_one_mount_and_rejects_a_cross_mount_before_demand() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};

    let disk = MemoryVfs::new();
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(disk.fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/mnt".into(),
            core: Arc::new(MemoryVfs::new().fuse()),
            read_only: false,
        },
    ])
    .unwrap();
    let mounted = fs.lookup(fs.root(), b"mnt", &Default::default()).unwrap();
    let (input, polls, _) = source(&[b"x"], false);
    let files = vec![
        batch_file(fs.root(), b"x", None, input),
        batch_file(mounted.ino, b"y", None, source(&[b"y"], false).0),
    ];
    assert!(
        ready(fs.publish_batch(files, &Default::default()))
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    assert_eq!(polls.load(Ordering::Relaxed), 0);
    let files = vec![
        batch_file(fs.root(), b"x", None, source(&[b"x"], false).0),
        batch_file(fs.root(), b"y", None, source(&[b"yy"], false).0),
    ];
    let entries = ready(fs.publish_batch(files, &Default::default())).unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|e| e.stat.metadata.size)
            .collect::<Vec<_>>(),
        [1, 2]
    );
    assert_eq!(ready(read_fuse_file(&disk.fuse(), b"/y", &Default::default())).unwrap(), b"yy");
    for entry in entries {
        fs.forget(entry.ino, 1).unwrap();
    }
    fs.forget(mounted.ino, 1).unwrap();
}

#[test]
fn overlay_batch_replaces_lower_file_and_refuses_unmaterialized_parent_before_demand() {
    use safe_bash_rust::vfs::overlay::OverlayFuse;

    let lower = MemoryVfs::new();
    ready(write_fuse_file(&lower.fuse(), b"/old", b"old", &Default::default())).unwrap();
    ready(mkdir_fuse_path(&lower.fuse(), b"/low", &Default::default())).unwrap();
    let upper = MemoryVfs::new();
    let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
    let dir = fs.lookup(fs.root(), b"low", &Default::default()).unwrap();
    let (input, polls, _) = source(&[b"first"], false);
    let files = vec![
        batch_file(fs.root(), b"x", None, input),
        batch_file(dir.ino, b"y", None, source(&[b"y"], false).0),
    ];
    assert!(
        ready(fs.publish_batch(files, &Default::default()))
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    assert_eq!(polls.load(Ordering::Relaxed), 0);
    let upper_view = upper.fuse();
    assert!(upper_view.lookup(upper_view.root(), b"low", &Default::default()).is_err());
    let old = fs.lookup(fs.root(), b"old", &Default::default()).unwrap();
    let files = vec![
        batch_file(fs.root(), b"x", None, source(&[b"x"], false).0),
        batch_file(
            fs.root(),
            b"old",
            old.stat.revision,
            source(&[b"new"], false).0,
        ),
    ];
    let entries = ready(fs.publish_batch(files, &Default::default())).unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|e| e.stat.metadata.size)
            .collect::<Vec<_>>(),
        [1, 3]
    );
    assert_eq!(ready(read_fuse_file(&lower.fuse(), b"/old", &Default::default())).unwrap(), b"old");
    assert_eq!(ready(read_fuse_file(&upper.fuse(), b"/old", &Default::default())).unwrap(), b"new");
    assert_eq!(ready(read_fuse_file(&upper.fuse(), b"/x", &Default::default())).unwrap(), b"x");
    for entry in entries {
        fs.forget(entry.ino, 1).unwrap();
    }
    fs.forget(old.ino, 1).unwrap();
    fs.forget(dir.ino, 1).unwrap();
}

#[test]
fn cross_directory_backups_keep_both_paths_guarded_until_commit() {
    use safe_bash_rust::{FuseMount, MountFuse, OverlayFuse};

    for profile in ["memory", "mount", "overlay"] {
        for conflict in [
            "none",
            "destination",
            "backup",
            "backup-created",
            "ancestor",
            "source",
        ] {
            let memory = Arc::new(MemoryVfs::new().fuse());
            for path in [b"/input".as_slice(), b"/backups"] {
                run_fuse_future(mkdir_fuse_path(memory.as_ref(), path, &Default::default()))
                    .unwrap();
            }
            for (path, bytes) in [
                (b"/input/a".as_slice(), b"old".as_slice()),
                (b"/backups/a", b"previous"),
            ] {
                if conflict == "backup-created" && path == b"/backups/a" {
                    continue;
                }
                run_fuse_future(write_fuse_file(
                    memory.as_ref(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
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
            let target =
                resolve_fuse_publication_target(fs.as_ref(), b"/input/a", &Default::default())
                    .unwrap();
            let backup =
                resolve_fuse_publication_target(fs.as_ref(), b"/backups/a", &Default::default())
                    .unwrap();
            let mut first = true;
            let input = Hook {
                read: || {
                    if std::mem::take(&mut first) {
                        return Poll::Ready(Some(Ok(b"new".to_vec())));
                    }
                    match conflict {
                        "destination" | "backup" | "backup-created" => {
                            let path = if conflict == "destination" {
                                b"/input/a".as_slice()
                            } else {
                                b"/backups/a"
                            };
                            run_fuse_future(write_fuse_file(
                                fs.as_ref(),
                                path,
                                b"foreign",
                                &Default::default(),
                            ))
                            .unwrap();
                        }
                        "ancestor" => run_fuse_future(rename_fuse_path(
                            fs.as_ref(),
                            b"/backups",
                            b"/moved",
                            false,
                            &Default::default(),
                        ))
                        .unwrap(),
                        "source" => return Poll::Ready(Some(Err("EIO: source failed".into()))),
                        _ => (),
                    }
                    Poll::Ready(None)
                },
                close: || Poll::Ready(Ok(())),
            };
            let result = ready(
                fs.publish(
                    target.parent,
                    &target.name,
                    Box::new(input),
                    &FusePublicationOptions {
                        mutation: FuseMutationOptions {
                            ancestors: &target.ancestors,
                            ..Default::default()
                        },
                        expected: target.entry.as_ref().unwrap().stat.revision.clone(),
                        backup: Some(FusePublicationBackup {
                            rename: false,
                            mutation: FuseMutationOptions {
                                ancestors: &backup.ancestors,
                                ..Default::default()
                            },
                            parent: backup.parent,
                            name: backup.name.clone(),
                            expected: backup
                                .entry
                                .as_ref()
                                .and_then(|entry| entry.stat.revision.clone()),
                        }),
                        ..Default::default()
                    },
                ),
            );
            if conflict == "none" {
                let published = result.unwrap();
                fs.forget(published.entry.ino, 1).unwrap();
            } else {
                let error = result.unwrap_err();
                assert!(
                    error.starts_with(if conflict == "source" {
                        "EIO:"
                    } else {
                        "EAGAIN:"
                    }) || conflict == "backup-created" && error.starts_with("EEXIST:"),
                    "{profile} {conflict}: {error}"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/input/a",
                    &Default::default()
                ))
                .unwrap(),
                match conflict {
                    "none" => b"new".as_slice(),
                    "destination" => b"foreign",
                    _ => b"old",
                },
                "{profile} {conflict}"
            );
            let path = if conflict == "ancestor" {
                b"/moved/a".as_slice()
            } else {
                b"/backups/a"
            };
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
                match conflict {
                    "none" => b"old".as_slice(),
                    "backup" | "backup-created" => b"foreign",
                    _ => b"previous",
                },
                "{profile} {conflict}"
            );
        }
    }
}
