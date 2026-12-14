use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{CancellationToken, MemoryVfs};

fn check_reads(snapshot: bool) {
    for unlinked in [false, true] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(&fs, b"/file", b"abc", &Default::default())).unwrap();
        let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let fh = if snapshot {
            run_fuse_future(fs.open_snapshot(entry.ino, &Default::default())).unwrap()
        } else {
            run_fuse_future(fs.open(
                entry.ino,
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    special: None,
                    write_operation: None,
                },
                &Default::default(),
            ))
            .unwrap()
        };
        if unlinked {
            run_fuse_future(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
        }
        for row in include_str!("../fixtures/fuse-read-atime.tsv").lines() {
            let columns: Vec<_> = row.split('\t').collect();
            let [offset, size, expected, atime] = columns.as_slice() else {
                panic!("{row}")
            };
            run_fuse_future(fs.setattr(
                entry.ino,
                &FuseAttributes {
                    atime_ns: Some(1_000_000_000),
                    ..Default::default()
                },
                None,
                &Default::default(),
            ))
            .unwrap();
            // Snapshot getattr returns frozen metadata; inspect the backing inode instead.
            let before = fs.getattr(entry.ino, None, &Default::default()).unwrap();
            assert_eq!(before.metadata.nlink, Some(usize::from(!unlinked)));
            assert_eq!(
                fs.read(
                    entry.ino,
                    fh,
                    offset.parse().unwrap(),
                    size.parse().unwrap(),
                    &Default::default()
                )
                .unwrap(),
                expected.as_bytes(),
                "{row}"
            );
            let mut after = fs.getattr(entry.ino, None, &Default::default()).unwrap();
            if *atime == "updated" {
                assert!(after.atime_ns > before.atime_ns, "{row}");
                after.atime_ns = before.atime_ns;
                after.metadata.atime_ms = before.metadata.atime_ms;
            }
            assert_eq!(
                after, before,
                "snapshot={snapshot}, unlinked={unlinked}, {row}"
            );
        }
        let before = fs.getattr(entry.ino, None, &Default::default()).unwrap();
        assert!(
            fs.read(fs.root(), fh, 0, 0, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        assert!(
            fs.read(entry.ino, fh, u64::MAX, 0, &Default::default())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(
            fs.read(
                entry.ino,
                fh,
                0,
                0,
                &FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                }
            )
            .unwrap_err()
            .starts_with("ECANCELED:")
        );
        fs.release(entry.ino, fh, &Default::default()).unwrap();
        assert!(
            fs.read(entry.ino, fh, 0, 0, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        let writer = run_fuse_future(fs.open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Write,
                synchronization: None,
                special: None,
                write_operation: None,
            },
            &Default::default(),
        ))
        .unwrap();
        assert!(
            fs.read(entry.ino, writer, 0, 0, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        fs.release(entry.ino, writer, &Default::default()).unwrap();
        assert_eq!(
            fs.getattr(entry.ino, None, &Default::default()).unwrap(),
            before
        );
        fs.forget(entry.ino, 1).unwrap();
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn ordinary_reads_preserve_zero_length_metadata_and_validate_requests() {
    check_reads(false);
}

#[test]
fn snapshot_reads_preserve_zero_length_metadata_and_validate_requests() {
    check_reads(true);
}
