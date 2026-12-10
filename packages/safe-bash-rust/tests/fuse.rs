use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::{
    FuseAccess, FuseFileSystem, FuseOpenOptions, FuseOptions, FuseReadiness, FuseSpecialType,
};
use safe_bash_rust::{CancellationToken, MemoryVfs};

#[test]
fn fuse_retained_file_survives_rename_unlink_and_forget() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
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
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/moved",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"replacement",
        &Default::default(),
    ))
    .unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert_eq!(
        fs.read(entry.ino, fh, 0, 20, &FuseOptions::default())
            .unwrap(),
        b"original"
    );
    assert_eq!(
        fs.append(entry.ino, fh, b"!", &Default::default())
            .unwrap()
            .position,
        Some(9)
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"replacement"
    );
    fs.release(entry.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.getattr(entry.ino, None, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn fuse_qualifies_references_handles_and_lookup_counts() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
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
    let fh = fuse_async::block_on(fs.open(
        entry.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.write(entry.ino, fh, 0, b"bad", &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(entry.ino, 2).unwrap();
    assert_eq!(
        fs.read(entry.ino, fh, 1, 1, &FuseOptions::default())
            .unwrap(),
        b"b"
    );
    fs.release(entry.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.release(entry.ino, fh, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn fuse_directory_pages_validate_cookies_and_detect_mutation() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/a";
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
            b"a",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/b";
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
            b"b",
            &Default::default(),
        )
        .await
    })
    .unwrap();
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/c";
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
            b"c",
            &Default::default(),
        )
        .await
    })
    .unwrap();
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
    let fh = fuse_async::block_on(fs.open(
        zero.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: Some(FuseSpecialType::Character),
        },
        &Default::default(),
    ))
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
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.lookup(
            fs.root(),
            b"file",
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let fh = fuse_async::block_on(fs.open(
        entry.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(fs.destroy()).unwrap();
    assert!(
        fs.release(entry.ino, fh, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(
        fs.lookup(fs.root(), b"file", &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    storage.set_max_total_bytes(3);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/replacement",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
}

#[test]
fn fuse_names_do_not_traverse_and_symlinks_are_not_followed() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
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
        fuse_async::block_on(fs.open(
            entry.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None
            },
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ELOOP:")
    );
}

#[test]
fn fuse_append_positions_belong_to_each_concurrent_writer() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"",
        &Default::default(),
    ))
    .unwrap();
    let fs = std::sync::Arc::new(storage.fuse());
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let mut workers = Vec::new();
    for _ in 0..4 {
        let fs = storage.fuse();
        let entry = fs
            .lookup(fs.root(), b"file", &FuseOptions::default())
            .unwrap();
        workers.push(std::thread::spawn(move || {
            let fh = fuse_async::block_on(fs.open(
                entry.ino,
                &FuseOpenOptions {
                    synchronization: None,
                    access: FuseAccess::Write,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            let positions: Vec<_> = (0..100)
                .map(|_| {
                    fs.append(entry.ino, fh, b"x", &Default::default())
                        .unwrap()
                        .position
                        .unwrap()
                })
                .collect();
            fs.release(entry.ino, fh, &Default::default()).unwrap();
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
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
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
    assert_eq!(
        fs.write(entry.ino, fh, 999, b"", &Default::default())
            .unwrap(),
        0
    );
    assert_eq!(
        fs.getattr(entry.ino, Some(fh), &FuseOptions::default())
            .unwrap()
            .metadata
            .size,
        3
    );
    assert!(
        fs.read(entry.ino, fh, u64::MAX, 1, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert!(
        fs.write(entry.ino, fh, u64::MAX, b"a", &Default::default())
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert_eq!(
        fs.write(entry.ino, fh, 0, &vec![b'x'; 100_000], &Default::default())
            .unwrap(),
        100_000
    );
}

#[test]
fn fuse_directory_pin_tracks_rename_and_detachment_without_retargeting() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/moved/file";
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
            b"a",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert!(
        fs.lookup(entry.ino, b"file", &FuseOptions::default())
            .is_ok()
    );
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/moved/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let dh = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/moved",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/replacement";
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
            b"b",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert_eq!(
        fs.getattr(entry.ino, None, &FuseOptions::default())
            .unwrap()
            .metadata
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
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/a";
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
            b"a",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = storage.fuse();
    let entry = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(entry.ino, &FuseOptions::default()).unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseAttributes {
            mode: Some(0o100),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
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
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            initial.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let fs = storage.fuse();
        let entry = fs
            .lookup(fs.root(), b"file", &FuseOptions::default())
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
        run_fuse_future(rename_fuse_path(
            &storage.fuse(),
            b"/file",
            b"/moved",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(remove_fuse_path(
            &storage.fuse(),
            b"/moved",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            replacement.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        fs.forget(entry.ino, 1).unwrap();
        let result = fs
            .append(entry.ino, fh, appended.as_bytes(), &Default::default())
            .unwrap();
        assert_eq!(result.count, appended.len());
        assert_eq!(result.position.unwrap().to_string(), *position);
        assert_eq!(
            fs.read(entry.ino, fh, 0, 100, &FuseOptions::default())
                .unwrap(),
            retained.as_bytes()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            replacement.as_bytes()
        );
        fs.release(entry.ino, fh, &Default::default()).unwrap();
        assert!(
            fs.getattr(entry.ino, None, &FuseOptions::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
        block_on(fs.destroy()).unwrap();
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
        fuse_async::block_on(fs.open(
            zero.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None
            },
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    let fh = fuse_async::block_on(fs.open(
        fs.root(),
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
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

#[test]
fn fuse_snapshot_replacement_keeps_the_root_and_detaches_old_children() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/old",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let root = fs
        .getattr(fs.root(), None, &FuseOptions::default())
        .unwrap();
    let old = fs
        .lookup(fs.root(), b"old", &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(fs.root(), &FuseOptions::default()).unwrap();
    let mut entries = storage.export_entries().unwrap();
    entries[0].path = "/new".into();
    storage.replace_entries(&entries).unwrap();
    assert_eq!(
        fs.getattr(fs.root(), None, &FuseOptions::default())
            .unwrap()
            .metadata
            .identity,
        root.metadata.identity
    );
    assert!(
        fs.lookup(fs.root(), b"new", &FuseOptions::default())
            .is_ok()
    );
    assert_eq!(
        fs.getattr(old.ino, None, &FuseOptions::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert!(
        fs.readdir(fs.root(), dh, 0, 1, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
}

#[test]
fn fuse_directory_cookies_skip_descendants_and_preserve_lexical_siblings() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir/a/deep/nested",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    for name in ["a.", "a0", "b"] {
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = &format!("/dir/{name}");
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
                b"",
                &Default::default(),
            )
            .await
        })
        .unwrap();
    }
    let fs = storage.fuse();
    let dir = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(dir.ino, &FuseOptions::default()).unwrap();
    let mut offset = 0;
    for expected in ["a", "a.", "a0", "b"] {
        let page = fs
            .readdir(dir.ino, dh, offset, 1, &FuseOptions::default())
            .unwrap();
        assert_eq!(page.entries[0].name, expected.as_bytes());
        offset = page.entries[0].cookie;
    }
    assert!(
        fs.readdir(dir.ino, dh, offset, 1, &FuseOptions::default())
            .unwrap()
            .eof
    );
    assert_eq!(
        fs.readdir(dir.ino, dh, 1, 2, &FuseOptions::default())
            .unwrap()
            .entries
            .iter()
            .map(|e| e.name.clone())
            .collect::<Vec<_>>(),
        [b"a.".to_vec(), b"a0".to_vec()]
    );
}

#[test]
fn fuse_failure_precedence_matches_handle_and_directory_lifetime() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    let fh = fuse_async::block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Write,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.read(file.ino, fh, u64::MAX, 1, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.release(file.ino, fh, &Default::default()).unwrap();
    fs.forget(file.ino, 1).unwrap();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.lookup(
            file.ino,
            b".",
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("EBADF:")
    );
    let dh = fs.opendir(fs.root(), &FuseOptions::default()).unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/new",
        b"",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.readdir(fs.root(), dh, u64::MAX, 0, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
}

#[test]
fn fuse_hardlink_aliases_share_one_retained_identity() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/a",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/a",
        b"/b",
        false,
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let first = fs.lookup(fs.root(), b"a", &FuseOptions::default()).unwrap();
    let second = fs.lookup(fs.root(), b"b", &FuseOptions::default()).unwrap();
    assert_eq!(first.ino, second.ino);
    fs.forget(first.ino, 2).unwrap();
    assert!(
        fs.getattr(first.ino, None, &FuseOptions::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn fuse_retained_symlink_link_counts_follow_removal_and_snapshot_replacement() {
    let storage = MemoryVfs::new();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"target",
        b"/a",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/a",
        b"/b",
        false,
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let link = fs.lookup(fs.root(), b"a", &FuseOptions::default()).unwrap();
    assert_eq!(
        fs.getattr(link.ino, None, &FuseOptions::default())
            .unwrap()
            .metadata
            .nlink,
        Some(2)
    );
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/a",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        fs.getattr(link.ino, None, &FuseOptions::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    storage.replace_entries(&[]).unwrap();
    assert_eq!(
        fs.getattr(link.ino, None, &FuseOptions::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert_eq!(
        fs.readlink(link.ino, &FuseOptions::default()).unwrap(),
        b"target"
    );
}

#[test]
fn fuse_shared_payload_sizes_preserve_atomic_append_and_requested_reads() {
    for value in include_str!("fixtures/fuse-payload-sizes.txt").lines() {
        let size: usize = value.parse().unwrap();
        let payload = vec![b'a'; size];
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"",
            &Default::default(),
        ))
        .unwrap();
        let fs = storage.fuse();
        let file = fs
            .lookup(fs.root(), b"file", &FuseOptions::default())
            .unwrap();
        let fh = fuse_async::block_on(fs.open(
            file.ino,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::ReadWrite,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let receipt = fs
            .append(file.ino, fh, &payload, &Default::default())
            .unwrap();
        assert_eq!((receipt.count, receipt.position), (size, Some(size as u64)));
        assert_eq!(
            fs.read(file.ino, fh, 0, size, &FuseOptions::default())
                .unwrap(),
            payload
        );
        assert_eq!(
            fs.append(file.ino, fh, b"!", &Default::default())
                .unwrap()
                .position,
            Some(size as u64 + 1)
        );
        fs.release(file.ino, fh, &Default::default()).unwrap();
        fs.forget(file.ino, 1).unwrap();
    }
}

#[test]
fn fuse_lookup_checks_parent_type_before_name() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs
        .lookup(fs.root(), b"file", &FuseOptions::default())
        .unwrap();
    assert!(
        fs.lookup(file.ino, b"..", &FuseOptions::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
}

#[test]
fn fuse_failed_snapshot_preserves_root_metadata_and_directory_cookies() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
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
    let fs = storage.fuse();
    let root = fs
        .getattr(fs.root(), None, &FuseOptions::default())
        .unwrap();
    let dh = fs.opendir(fs.root(), &FuseOptions::default()).unwrap();
    let page = fs
        .readdir(fs.root(), dh, 0, 10, &FuseOptions::default())
        .unwrap();
    let mut entries = storage.export_entries().unwrap();
    entries.push(entries[0].clone());
    assert!(
        storage
            .replace_entries(&entries)
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert_eq!(
        fs.getattr(fs.root(), None, &FuseOptions::default())
            .unwrap(),
        root
    );
    assert_eq!(
        fs.readdir(fs.root(), dh, 0, 10, &FuseOptions::default())
            .unwrap(),
        page
    );
    entries.pop();
    storage.replace_entries(&entries).unwrap();
    let replaced = fs
        .getattr(fs.root(), None, &FuseOptions::default())
        .unwrap();
    assert_eq!(replaced.metadata.mode, root.metadata.mode);
    assert_eq!(replaced.metadata.atime_ms, root.metadata.atime_ms);
    assert_eq!(replaced.metadata.birthtime_ms, root.metadata.birthtime_ms);
}

#[test]
fn whole_file_collection_capability_is_independent_of_seekability() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"contents",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = fuse_async::block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.file_info(file.ino, fh, &Default::default())
            .unwrap()
            .whole_file
    );
    let dev = fs.lookup(fs.root(), b"dev", &Default::default()).unwrap();
    let zero = fs.lookup(dev.ino, b"zero", &Default::default()).unwrap();
    let fh = fuse_async::block_on(fs.open(
        zero.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: Some(FuseSpecialType::Character),
        },
        &Default::default(),
    ))
    .unwrap();
    let info = fs.file_info(zero.ino, fh, &Default::default()).unwrap();
    assert!(info.seekable);
    assert!(!info.whole_file);
}
