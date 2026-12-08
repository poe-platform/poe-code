use safe_bash_rust::vfs::fuse::{
    FuseAccess, FuseFileSystem, FuseOpenOptions, FuseOptions, FuseReadiness, FuseSpecialType,
};
use safe_bash_rust::{CancellationToken, MemoryVfs, SafeBashFs};

#[test]
fn fuse_retained_file_survives_rename_unlink_and_forget() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"original").unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let fh = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::ReadWrite,
                special: None,
            },
            &FuseOptions::default(),
        )
        .unwrap();
    storage.rename("/file", "/moved", false).unwrap();
    storage.remove_path("/moved").unwrap();
    storage.write_file("/file", b"replacement").unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert_eq!(
        fs.read(entry.ino, fh, 0, 20, &FuseOptions::default())
            .unwrap(),
        b"original"
    );
    assert_eq!(
        fs.append(entry.ino, fh, b"!", &FuseOptions::default())
            .unwrap()
            .position,
        Some(9)
    );
    assert_eq!(storage.read_file("/file").unwrap(), b"replacement");
    fs.release(entry.ino, fh).unwrap();
    assert!(
        fs.getattr(entry.ino, None, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn fuse_qualifies_references_handles_and_lookup_counts() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"abc").unwrap();
    let fs = storage.fuse();
    let other = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let again = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    assert_eq!(entry.ino, again.ino);
    assert!(fs.forget(entry.ino, 3).unwrap_err().starts_with("EINVAL:"));
    assert!(
        other
            .getattr(entry.ino, None, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let fh = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None,
            },
            &FuseOptions::default(),
        )
        .unwrap();
    assert!(
        fs.write(entry.ino, fh, 0, b"bad", &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(entry.ino, 2).unwrap();
    assert_eq!(
        fs.read(entry.ino, fh, 1, 1, &FuseOptions::default())
            .unwrap(),
        b"b"
    );
    fs.release(entry.ino, fh).unwrap();
    assert!(fs.release(entry.ino, fh).unwrap_err().starts_with("EBADF:"));
}

#[test]
fn fuse_directory_pages_validate_cookies_and_detect_mutation() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/dir").unwrap();
    storage.write_file("/dir/a", b"a").unwrap();
    storage.write_file("/dir/b", b"b").unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    let first = fs
        .readdir(entry.ino, dh, 0, 1, &FuseOptions::default())
        .unwrap();
    assert_eq!(first.entries[0].name, b"a");
    let next = fs
        .readdir(
            entry.ino,
            dh,
            first.entries[0].cookie,
            1,
            &FuseOptions::default(),
        )
        .unwrap();
    assert_eq!(next.entries[0].name, b"b");
    assert_eq!(
        fs.readdir(entry.ino, dh, 0, 1, &FuseOptions::default())
            .unwrap(),
        first
    );
    assert!(
        !fs.readdir(entry.ino, dh, 0, 0, &FuseOptions::default())
            .unwrap()
            .eof
    );
    storage.write_file("/dir/c", b"c").unwrap();
    assert!(
        fs.readdir(entry.ino, dh, 0, 0, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fs.releasedir(entry.ino, dh).unwrap();
    fs.forget(entry.ino, 1).unwrap();
}

#[test]
fn fuse_device_reads_are_bounded_and_report_acquired_semantics() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let dev = fs
        .lookup(fs.root(), b"dev", &FuseOptions::default())
        .unwrap();
    let zero = fs
        .lookup(dev.ino, b"zero", &FuseOptions::default())
        .unwrap();
    let fh = fs
        .open(
            zero.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: Some(FuseSpecialType::Character),
            },
            &FuseOptions::default(),
        )
        .unwrap();
    assert!(
        fs.file_info(zero.ino, fh, &FuseOptions::default())
            .unwrap()
            .seekable
    );
    assert_eq!(
        fs.probe_read(zero.ino, fh, &FuseOptions::default())
            .unwrap(),
        FuseReadiness::Ready
    );
    assert_eq!(
        fs.read(zero.ino, fh, 0, 10, &FuseOptions::default())
            .unwrap(),
        vec![0; 10]
    );
    assert_eq!(
        fs.read(zero.ino, fh, 0, 1_000_000, &FuseOptions::default())
            .unwrap()
            .len(),
        65536
    );
}

#[test]
fn fuse_cancelled_admission_and_destroy_do_not_leak_pins() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"abc").unwrap();
    let fs = storage.fuse();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.lookup(
            fs.root(),
            b"file",
            &FuseOptions {
                cancel: Some(&cancel)
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let fh = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None,
            },
            &FuseOptions::default(),
        )
        .unwrap();
    storage.remove_path("/file").unwrap();
    fs.destroy().unwrap();
    fs.destroy().unwrap();
    assert!(fs.release(entry.ino, fh).unwrap_err().starts_with("EBADF:"));
    assert!(
        fs.lookup(fs.root(), b"file", &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    storage.set_max_total_bytes(3);
    storage.write_file("/replacement", b"abc").unwrap();
}

#[test]
fn fuse_names_do_not_traverse_and_symlinks_are_not_followed() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"abc").unwrap();
    storage.symlink("/file", "/link").unwrap();
    let fs = storage.fuse();
    for name in [b"".as_slice(), b".", b"..", b"a/b", b"a\0b"] {
        assert!(
            fs.lookup(fs.root(), name, &FuseOptions::default())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
    }
    let entry = fs
        .lookup(fs.root(), b"link", &FuseOptions::default())
        .unwrap();
    assert_eq!(
        fs.readlink(entry.ino, &FuseOptions::default()).unwrap(),
        b"/file"
    );
    assert!(
        fs.open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None
            },
            &FuseOptions::default()
        )
        .unwrap_err()
        .starts_with("ELOOP:")
    );
}

#[test]
fn fuse_append_positions_belong_to_each_concurrent_writer() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"").unwrap();
    let fs = std::sync::Arc::new(storage.fuse());
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let mut workers = Vec::new();
    for _ in 0..4 {
        let fs = fs.clone();
        workers.push(std::thread::spawn(move || {
            let fh = fs
                .open(
                    entry.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Write,
                        special: None,
                    },
                    &FuseOptions::default(),
                )
                .unwrap();
            let positions: Vec<_> = (0..100)
                .map(|_| {
                    fs.append(entry.ino, fh, b"x", &FuseOptions::default())
                        .unwrap()
                        .position
                        .unwrap()
                })
                .collect();
            fs.release(entry.ino, fh).unwrap();
            positions
        }));
    }
    let mut positions: Vec<_> = workers
        .into_iter()
        .flat_map(|w| w.join().unwrap())
        .collect();
    positions.sort();
    assert_eq!(positions, (1..=400).collect::<Vec<_>>());
    fs.forget(entry.ino, 1).unwrap();
}

#[test]
fn fuse_zero_writes_and_large_offsets_do_not_extend_files() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"abc").unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let fh = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::ReadWrite,
                special: None,
            },
            &FuseOptions::default(),
        )
        .unwrap();
    assert_eq!(
        fs.write(entry.ino, fh, 999, b"", &FuseOptions::default())
            .unwrap(),
        0
    );
    assert_eq!(
        fs.getattr(entry.ino, Some(fh), &FuseOptions::default())
            .unwrap()
            .size,
        3
    );
    assert!(
        fs.read(entry.ino, fh, u64::MAX, 1, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert!(
        fs.write(entry.ino, fh, u64::MAX, b"a", &FuseOptions::default())
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert_eq!(
        fs.write(
            entry.ino,
            fh,
            0,
            &vec![b'x'; 100_000],
            &FuseOptions::default()
        )
        .unwrap(),
        65536
    );
}

#[test]
fn fuse_directory_pin_tracks_rename_and_detachment_without_retargeting() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/dir").unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    storage.rename("/dir", "/moved", false).unwrap();
    storage.write_file("/moved/file", b"a").unwrap();
    assert!(
        fs.lookup(entry.ino, b"file", &FuseOptions::default())
            .is_ok()
    );
    storage.remove_path("/moved/file").unwrap();
    let dh = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    storage.remove_path("/moved").unwrap();
    storage.mkdir_all("/dir").unwrap();
    storage.write_file("/dir/replacement", b"b").unwrap();
    assert_eq!(
        fs.getattr(entry.ino, None, &FuseOptions::default())
            .unwrap()
            .nlink,
        Some(0)
    );
    assert!(
        fs.lookup(entry.ino, b"replacement", &FuseOptions::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert!(
        fs.readdir(entry.ino, dh, 0, 5, &FuseOptions::default())
            .unwrap()
            .eof
    );
    fs.releasedir(entry.ino, dh).unwrap();
    let detached = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    assert!(
        fs.readdir(entry.ino, detached, 0, 5, &FuseOptions::default())
            .unwrap()
            .eof
    );
}

#[test]
fn fuse_directory_metadata_changes_do_not_invalidate_pages() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/dir").unwrap();
    storage.write_file("/dir/a", b"a").unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    storage.chmod("/dir", 0o100).unwrap();
    assert_eq!(
        fs.readdir(entry.ino, dh, 0, 5, &FuseOptions::default())
            .unwrap()
            .entries[0]
            .name,
        b"a"
    );
    assert!(
        fs.opendir(entry.ino, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EACCES:")
    );
}

#[test]
fn fuse_shared_retained_inode_fixtures() {
    for fixture in include_str!("fixtures/fuse-retained.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let [initial, appended, replacement, retained, position] = fields.as_slice() else {
            panic!("invalid fixture")
        };
        let storage = MemoryVfs::new();
        storage.write_file("/file", initial.as_bytes()).unwrap();
        let fs = storage.fuse();
        let entry = fs
            .lookup(fs.root(), b"file", &FuseOptions::default())
            .unwrap();
        let fh = fs
            .open(
                entry.ino,
                &FuseOpenOptions {
                    access: FuseAccess::ReadWrite,
                    special: None,
                },
                &FuseOptions::default(),
            )
            .unwrap();
        storage.rename("/file", "/moved", false).unwrap();
        storage.remove_path("/moved").unwrap();
        storage.write_file("/file", replacement.as_bytes()).unwrap();
        fs.forget(entry.ino, 1).unwrap();
        let result = fs
            .append(entry.ino, fh, appended.as_bytes(), &FuseOptions::default())
            .unwrap();
        assert_eq!(result.count, appended.len());
        assert_eq!(result.position.unwrap().to_string(), *position);
        assert_eq!(
            fs.read(entry.ino, fh, 0, 100, &FuseOptions::default())
                .unwrap(),
            retained.as_bytes()
        );
        assert_eq!(storage.read_file("/file").unwrap(), replacement.as_bytes());
        fs.release(entry.ino, fh).unwrap();
        assert!(
            fs.getattr(entry.ino, None, &FuseOptions::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        fs.destroy().unwrap();
    }
}

#[test]
fn fuse_device_admission_and_memory_byte_names_match_the_shared_contract() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    assert!(
        fs.lookup(fs.root(), &[255], &FuseOptions::default())
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    assert!(
        fs.lookup(fs.root(), &vec![b'x'; 256], &FuseOptions::default())
            .unwrap_err()
            .starts_with("ENAMETOOLONG:")
    );
    let dev = fs
        .lookup(fs.root(), b"dev", &FuseOptions::default())
        .unwrap();
    let zero = fs
        .lookup(dev.ino, b"zero", &FuseOptions::default())
        .unwrap();
    assert!(
        fs.open(
            zero.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None
            },
            &FuseOptions::default()
        )
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    let fh = fs
        .open(
            fs.root(),
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None,
            },
            &FuseOptions::default(),
        )
        .unwrap();
    assert!(
        !fs.file_info(fs.root(), fh, &FuseOptions::default())
            .unwrap()
            .seekable
    );
    assert_eq!(
        fs.seek_end(fs.root(), fh, &FuseOptions::default()).unwrap(),
        i64::MAX as u64
    );
    assert!(
        fs.read(fs.root(), fh, 0, 1, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EISDIR:")
    );
}
