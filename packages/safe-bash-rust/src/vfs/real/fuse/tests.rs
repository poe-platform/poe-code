use super::*;

unsafe extern "C" {
    fn memfd_create(name: *const c_char, flags: u32) -> c_int;
}

#[test]
fn successful_writes_invalidate_even_when_metadata_is_identical() {
    for append in [false, true] {
        // Anonymous RAM-backed descriptors avoid filesystem timestamp resolution
        // and disk fixtures. Replay one stat tuple to force a clock collision.
        let file = opened(unsafe { memfd_create(c"revision-test".as_ptr(), 1) }).unwrap();
        file.write_at(b"before", 0).unwrap();
        let fs = RealFuse {
            scope: next_fuse_scope(),
            closing: AtomicBool::new(false),
            session: Arc::new(Mutex::new(Session {
                next: 1,
                ..Default::default()
            })),
        };
        let created = fs
            .acquired_file(
                &mut fs.admit().unwrap(),
                file,
                FuseAccess::ReadWrite,
                FuseCreation::Opened,
            )
            .unwrap();
        let ino = created.entry.ino;
        let fh = created.fh;
        let frozen = fs.admit().unwrap().nodes[&ino.id].metadata.clone();
        let snapshot = || {
            fs.snapshot(&mut fs.admit().unwrap(), ino.id, frozen.clone())
                .unwrap()
                .revision
        };
        let before = snapshot();
        fs.forget(ino, 1).unwrap();
        let mutate = |bytes: &[u8], options: &FuseMutationOptions<'_>| {
            if append {
                fs.append(ino, fh, bytes, options)
                    .map(|result| result.count)
            } else {
                fs.write(ino, fh, 0, bytes, options)
            }
        };
        assert_eq!(mutate(b"", &Default::default()).unwrap(), 0);
        assert_eq!(snapshot(), before);
        let cancel = crate::CancellationToken::new();
        cancel.cancel();
        assert!(
            mutate(
                b"after!",
                &FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                }
            )
            .unwrap_err()
            .starts_with("ECANCELED:")
        );
        assert_eq!(snapshot(), before);
        fs.admit().unwrap().handles.get_mut(&fh.id).unwrap().access = FuseAccess::Read;
        assert!(
            mutate(b"after!", &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        assert_eq!(snapshot(), before);
        fs.admit().unwrap().handles.get_mut(&fh.id).unwrap().access = FuseAccess::ReadWrite;
        assert_eq!(mutate(b"after!", &Default::default()).unwrap(), 6);
        assert_eq!(
            fs.read(ino, fh, 0, 12, &Default::default()).unwrap(),
            if append {
                b"beforeafter!".as_slice()
            } else {
                b"after!".as_slice()
            }
        );
        let fresh = snapshot();
        assert_ne!(fresh, before);
        assert_eq!(snapshot(), fresh);
        // Keep the next getattr tuple equal to the cached tuple too, so only
        // the committed-write revision can reject the stale receipt.
        {
            let mut state = fs.admit().unwrap();
            let node = state.nodes.get_mut(&ino.id).unwrap();
            node.metadata = node.file.metadata().unwrap();
        }
        assert!(
            fs.getattr(
                ino,
                Some(fh),
                &FuseGetattrOptions {
                    expected: before,
                    ..Default::default()
                }
            )
            .unwrap_err()
            .starts_with("EAGAIN:")
        );
        assert_eq!(
            fs.getattr(ino, Some(fh), &Default::default())
                .unwrap()
                .revision,
            fresh
        );
        assert!(
            fs.getattr(
                ino,
                Some(fh),
                &FuseGetattrOptions {
                    expected: fresh,
                    ..Default::default()
                }
            )
            .unwrap_err()
            .starts_with("ENOTSUP:")
        );
        fs.release(ino, fh, &Default::default()).unwrap();
    }
}
