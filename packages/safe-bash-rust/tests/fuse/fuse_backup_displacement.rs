use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::task::Poll;

struct Bytes(Option<Vec<u8>>);
impl FuseByteSource for Bytes {
    fn poll_next(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> Poll<Option<Result<Vec<u8>, String>>> {
        Poll::Ready(self.0.take().map(Ok))
    }
    fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(Ok(()))
    }
}

#[test]
fn backup_displacement_retains_original_inode_and_alias() {
    for symlink in [false, true] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/referent",
            b"untouched",
            &Default::default(),
        ))
        .unwrap();
        if symlink {
            run_fuse_future(fs.symlink(fs.root(), b"target", b"referent", &Default::default()))
                .unwrap();
        } else {
            run_fuse_future(write_fuse_file(
                &fs,
                b"/target",
                b"old",
                &Default::default(),
            ))
            .unwrap();
        }
        let original = fs
            .lookup(fs.root(), b"target", &Default::default())
            .unwrap();
        let alias =
            run_fuse_future(fs.link(original.ino, fs.root(), b"alias", &Default::default()))
                .unwrap();
        let current = fs.getattr(original.ino, None, &Default::default()).unwrap();
        let published = run_fuse_future(fs.publish(
            fs.root(),
            b"target",
            Box::new(Bytes(Some(b"new".to_vec()))),
            &FusePublicationOptions {
                expected: current.revision,
                backup: Some(FusePublicationBackup {
                    rename: true,
                    parent: fs.root(),
                    name: b"target~".to_vec(),
                    expected: None,
                    mutation: Default::default(),
                }),
                ..Default::default()
            },
        ))
        .unwrap();
        let backup = fs
            .lookup(fs.root(), b"target~", &Default::default())
            .unwrap();
        assert_eq!(backup.ino, original.ino);
        assert_eq!(backup.stat.metadata.identity, alias.stat.metadata.identity);
        assert_ne!(published.entry.ino, original.ino);
        assert_eq!(
            fs.getattr(alias.ino, None, &Default::default())
                .unwrap()
                .metadata
                .nlink,
            Some(2)
        );
    }
}

use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
use safe_bash_rust::{CancellationToken, FuseMount, MountFuse, OverlayFuse};
use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;
use std::task::{Context, Waker};

fn seed(fs: &dyn FuseFileSystem, name: &[u8], data: &[u8]) {
    run_fuse_future(write_fuse_file(fs, name, data, &Default::default())).unwrap();
}
fn lookup(fs: &dyn FuseFileSystem, name: &[u8]) -> FuseEntry {
    fs.lookup(fs.root(), name, &Default::default()).unwrap()
}
fn backup<'a>(fs: &dyn FuseFileSystem, prior: Option<FuseRevision>) -> FusePublicationBackup<'a> {
    FusePublicationBackup {
        rename: true,
        parent: fs.root(),
        name: b"target~".to_vec(),
        expected: prior,
        mutation: Default::default(),
    }
}
fn read(fs: &dyn FuseFileSystem, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap()
}
struct Gated<'a> {
    ready: Rc<Cell<bool>>,
    bytes: Option<Vec<u8>>,
    closes: Rc<Cell<usize>>,
    close: Option<Box<dyn FnOnce() -> Result<(), String> + 'a>>,
}
impl FuseByteSource for Gated<'_> {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        if let Some(bytes) = self.bytes.take() {
            return Poll::Ready(Some(Ok(bytes)));
        }
        if !self.ready.get() {
            return Poll::Pending;
        }
        Poll::Ready(None)
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.closes.set(self.closes.get() + 1);
        Poll::Ready(self.close.take().map_or(Ok(()), |f| f()))
    }
}

#[test]
fn displacement_supports_symlink_and_hardlink_replacements_and_open_handles() {
    for symbolic in [false, true] {
        let fs = MemoryVfs::new().fuse();
        seed(&fs, b"/target", b"old");
        seed(&fs, b"/source", b"new");
        seed(&fs, b"/target~", b"prior");
        let old = lookup(&fs, b"target");
        let fh = run_fuse_future(fs.open(
            old.ino,
            &FuseOpenOptions {
                access: FuseAccess::ReadWrite,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let before_backup = lookup(&fs, b"target~");
        let source = lookup(&fs, b"source");
        let made = if symbolic {
            run_fuse_future(fs.publish_symlink(
                fs.root(),
                b"target",
                b"source",
                &FusePublicationOptions {
                    expected: old.stat.revision,
                    backup: Some(backup(&fs, before_backup.stat.revision)),
                    ..Default::default()
                },
            ))
            .unwrap()
        } else {
            run_fuse_future(fs.link(
                source.ino,
                fs.root(),
                b"target",
                &FuseLinkOptions {
                    expected: FuseExpected::Revision(old.stat.revision.unwrap()),
                    backup: Some(backup(&fs, before_backup.stat.revision)),
                    ..Default::default()
                },
            ))
            .unwrap()
        };
        assert_eq!(lookup(&fs, b"target~").ino, old.ino);
        assert_eq!(read(&fs, b"/target"), b"new");
        fs.write(old.ino, fh, 0, b"OLD", &Default::default())
            .unwrap();
        assert_eq!(read(&fs, b"/target~"), b"OLD");
        assert_eq!(read(&fs, b"/target"), b"new");
        assert_ne!(made.ino, old.ino);
        fs.release(old.ino, fh, &Default::default()).unwrap();
        fs.forget(old.ino, 1).unwrap();
        assert_eq!(read(&fs, b"/target~"), b"OLD");
    }
}

#[test]
fn staged_displacement_checks_every_guard_after_source_closes() {
    for changed in [
        "none",
        "source",
        "target",
        "backup",
        "parent",
        "failure",
        "cancel",
        "backup-cancel",
        "quota",
        "drop",
    ] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        seed(&fs, b"/source", b"input");
        seed(&fs, b"/target", b"old");
        seed(&fs, b"/target~", b"prior");
        let directory =
            run_fuse_future(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default())).unwrap();
        let source = lookup(&fs, b"source");
        let old = lookup(&fs, b"target");
        let prior = lookup(&fs, b"target~");
        let guards = [FuseEntryBinding {
            parent: fs.root(),
            name: b"source".to_vec(),
            expected: source.stat.revision,
        }];
        let parents = [FuseAncestorBinding {
            parent: fs.root(),
            name: b"dir".to_vec(),
            ino: directory.entry.ino,
        }];
        let cancel = CancellationToken::new();
        let backup_cancel = CancellationToken::new();
        let options = FusePublicationOptions {
            mutation: FuseMutationOptions {
                entries: &guards,
                ancestors: &parents,
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            expected: old.stat.revision.clone(),
            backup: Some(FusePublicationBackup {
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&backup_cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                ..backup(&fs, prior.stat.revision.clone())
            }),
            ..Default::default()
        };
        let ready = Rc::new(Cell::new(false));
        let closes = Rc::new(Cell::new(0));
        let source = Gated {
            ready: ready.clone(),
            bytes: Some(b"new".to_vec()),
            closes: closes.clone(),
            close: Some(Box::new(|| {
                if changed == "failure" {
                    Err("EIO: source close failed".into())
                } else {
                    Ok(())
                }
            })),
        };
        let mut operation = fs.publish(fs.root(), b"target", Box::new(source), &options);
        let waker = Waker::noop();
        assert!(
            operation
                .as_mut()
                .poll(&mut Context::from_waker(waker))
                .is_pending()
        );
        assert_eq!(lookup(&fs, b"target").stat.revision, old.stat.revision);
        assert_eq!(lookup(&fs, b"target~").stat.revision, prior.stat.revision);
        match changed {
            "source" => seed(&fs, b"/source", b"changed"),
            "target" => seed(&fs, b"/target", b"changed"),
            "backup" => seed(&fs, b"/target~", b"changed"),
            "parent" => run_fuse_future(fs.rename(
                fs.root(),
                b"dir",
                fs.root(),
                b"moved",
                &Default::default(),
            ))
            .unwrap(),
            "cancel" => cancel.cancel(),
            "backup-cancel" => backup_cancel.cancel(),
            "quota" => storage.set_max_total_bytes(13),
            _ => (),
        }
        if changed == "drop" {
            drop(operation);
        } else {
            // Cancellation wakes a stalled producer without waiting for another chunk.
            if changed != "cancel" && changed != "backup-cancel" {
                ready.set(true);
            }
            let result = match operation.as_mut().poll(&mut Context::from_waker(waker)) {
                Poll::Ready(result) => result,
                Poll::Pending => panic!("publication failed to settle for {changed}"),
            };
            if changed == "none" {
                assert!(result.is_ok());
            } else {
                assert!(result.is_err(), "{changed}");
            }
            assert_eq!(closes.get(), 1);
        }
        if changed == "none" {
            assert_eq!(lookup(&fs, b"target~").ino, old.ino);
            assert_eq!(read(&fs, b"/target"), b"new");
        } else {
            assert_eq!(
                read(&fs, b"/target"),
                if changed == "target" {
                    b"changed".as_slice()
                } else {
                    b"old"
                }
            );
            assert_eq!(
                read(&fs, b"/target~"),
                if changed == "backup" {
                    b"changed".as_slice()
                } else {
                    b"prior"
                }
            );
        }
    }
}

#[test]
fn invalid_identity_flags_reject_before_pulling_or_closing() {
    let fs = MemoryVfs::new().fuse();
    seed(&fs, b"/target", b"old");
    let closes = Rc::new(Cell::new(0));
    let ready = Rc::new(Cell::new(false));
    let result = run_fuse_future(fs.publish(
        fs.root(),
        b"target",
        Box::new(Gated {
            ready,
            bytes: None,
            closes: closes.clone(),
            close: None,
        }),
        &FusePublicationOptions {
            expected: lookup(&fs, b"target").stat.revision,
            preserve_identity: true,
            backup: Some(backup(&fs, None)),
            ..Default::default()
        },
    ));
    assert!(result.unwrap_err().starts_with("EINVAL:"));
    assert_eq!(closes.get(), 0);
    assert_eq!(read(&fs, b"/target"), b"old");
}

#[test]
fn snapshot_backup_stays_independent_of_original_writers() {
    let fs = MemoryVfs::new().fuse();
    seed(&fs, b"/target", b"old");
    let old = lookup(&fs, b"target");
    let fh = run_fuse_future(fs.open(
        old.ino,
        &FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(fs.publish(
        fs.root(),
        b"target",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &FusePublicationOptions {
            expected: old.stat.revision,
            backup: Some(FusePublicationBackup {
                rename: false,
                ..backup(&fs, None)
            }),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_ne!(lookup(&fs, b"target~").ino, old.ino);
    fs.write(old.ino, fh, 0, b"OLD", &Default::default())
        .unwrap();
    assert_eq!(read(&fs, b"/target~"), b"old");
    fs.release(old.ino, fh, &Default::default()).unwrap();
}

#[test]
fn mount_routes_all_backup_operations_and_refuses_cross_mount_before_pulls() {
    let memory = Arc::new(MemoryVfs::new().fuse());
    let other = Arc::new(MemoryVfs::new().fuse());
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: memory,
            read_only: false,
        },
        FuseMount {
            path: "/other".into(),
            core: other,
            read_only: false,
        },
    ])
    .unwrap();
    for operation in ["file", "symlink", "link"] {
        seed(&fs, b"/target", b"old");
        seed(&fs, b"/source", b"new");
        let old = lookup(&fs, b"target");
        let previous = fs
            .lookup(fs.root(), b"target~", &Default::default())
            .ok()
            .and_then(|e| e.stat.revision);
        let options = FusePublicationOptions {
            expected: old.stat.revision.clone(),
            backup: Some(backup(&fs, previous)),
            ..Default::default()
        };
        let new = match operation {
            "file" => {
                run_fuse_future(fs.publish(
                    fs.root(),
                    b"target",
                    Box::new(Bytes(Some(b"new".to_vec()))),
                    &options,
                ))
                .unwrap()
                .entry
            }
            "symlink" => {
                run_fuse_future(fs.publish_symlink(fs.root(), b"target", b"source", &options))
                    .unwrap()
            }
            _ => run_fuse_future(fs.link(
                lookup(&fs, b"source").ino,
                fs.root(),
                b"target",
                &FuseLinkOptions {
                    expected: FuseExpected::Revision(options.expected.unwrap()),
                    backup: options.backup,
                    ..Default::default()
                },
            ))
            .unwrap(),
        };
        assert_eq!(lookup(&fs, b"target~").ino, old.ino);
        assert_ne!(new.ino, old.ino);
        let closes = Rc::new(Cell::new(0));
        let result = run_fuse_future(fs.publish(
            fs.root(),
            b"target",
            Box::new(Gated {
                ready: Rc::new(Cell::new(false)),
                bytes: None,
                closes: closes.clone(),
                close: None,
            }),
            &FusePublicationOptions {
                expected: new.stat.revision,
                backup: Some(FusePublicationBackup {
                    parent: lookup(&fs, b"other").ino,
                    ..backup(&fs, None)
                }),
                ..Default::default()
            },
        ));
        assert!(result.unwrap_err().starts_with("EXDEV:"));
        assert_eq!(closes.get(), 0);
    }
}

#[test]
fn overlay_displaces_upper_identity_and_refuses_lower_before_sources() {
    for lower_target in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        seed(
            if lower_target {
                lower.as_ref()
            } else {
                upper.as_ref()
            },
            b"/target",
            b"old",
        );
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let old = lookup(&fs, b"target");
        let closes = Rc::new(Cell::new(0));
        let result = run_fuse_future(fs.publish(
            fs.root(),
            b"target",
            Box::new(Gated {
                ready: Rc::new(Cell::new(true)),
                bytes: Some(b"new".to_vec()),
                closes: closes.clone(),
                close: None,
            }),
            &FusePublicationOptions {
                expected: old.stat.revision,
                backup: Some(backup(&fs, None)),
                ..Default::default()
            },
        ));
        if lower_target {
            assert!(result.unwrap_err().starts_with("ENOTSUP:"));
            assert_eq!(closes.get(), 0);
            assert!(
                upper
                    .lookup(upper.root(), b"target", &Default::default())
                    .is_err()
            );
        } else {
            let new = result.unwrap();
            assert_eq!(lookup(&fs, b"target~").ino, old.ino);
            assert_ne!(new.entry.ino, old.ino);
            assert_eq!(read(&fs, b"/target~"), b"old");
            fs.forget(old.ino, 1).unwrap();
            assert_eq!(read(&fs, b"/target"), b"new");
        }
    }
}

#[test]
fn separate_backup_parent_guards_are_atomic_and_quota_refusals_preserve_both_names() {
    for operation in ["file", "symlink", "link"] {
        for full in [false, true] {
            let storage = MemoryVfs::new();
            let fs = storage.fuse();
            seed(&fs, b"/target", b"old");
            seed(&fs, b"/source", b"new");
            let directory =
                run_fuse_future(fs.mkdir(fs.root(), b"backups", None, &Default::default()))
                    .unwrap();
            let old = lookup(&fs, b"target");
            if full {
                storage.set_max_entries(4);
            }
            let options = FusePublicationOptions {
                expected: old.stat.revision.clone(),
                backup: Some(FusePublicationBackup {
                    parent: directory.entry.ino,
                    ..backup(&fs, None)
                }),
                ..Default::default()
            };
            let result = match operation {
                "file" => run_fuse_future(fs.publish(
                    fs.root(),
                    b"target",
                    Box::new(Bytes(Some(b"new".to_vec()))),
                    &options,
                ))
                .map(|e| e.entry),
                "symlink" => {
                    run_fuse_future(fs.publish_symlink(fs.root(), b"target", b"source", &options))
                }
                _ => run_fuse_future(fs.link(
                    lookup(&fs, b"source").ino,
                    fs.root(),
                    b"target",
                    &FuseLinkOptions {
                        expected: FuseExpected::Revision(options.expected.unwrap()),
                        backup: options.backup,
                        ..Default::default()
                    },
                )),
            };
            if full {
                assert!(result.unwrap_err().starts_with("ENOSPC:"));
                assert_eq!(lookup(&fs, b"target").ino, old.ino);
                assert!(
                    fs.lookup(directory.entry.ino, b"target~", &Default::default())
                        .is_err()
                );
            } else {
                result.unwrap();
                assert_eq!(
                    fs.lookup(directory.entry.ino, b"target~", &Default::default())
                        .unwrap()
                        .ino,
                    old.ino
                );
                assert_eq!(read(&fs, b"/target"), b"new");
            }
        }
    }
}
