use super::*;

fn path_times(
    host: &mut Host<'_>,
    fd: u32,
    path: &[u8],
    lookup_flags: u32,
    atime: u64,
    mtime: u64,
    flags: u32,
) -> i32 {
    host.call(
        "path_filestat_set_times",
        &[
            Val::I32(fd as i32),
            Val::I32(lookup_flags as i32),
            Val::I32(0),
            Val::I32(path.len() as i32),
            Val::I64(atime as i64),
            Val::I64(mtime as i64),
            Val::I32(flags as i32),
        ],
        &mut path.to_vec(),
    )
    .unwrap()
}

fn fd_times(host: &mut Host<'_>, fd: u32, atime: u64, mtime: u64, flags: u32) -> i32 {
    host.call(
        "fd_filestat_set_times",
        &[
            Val::I32(fd as i32),
            Val::I64(atime as i64),
            Val::I64(mtime as i64),
            Val::I32(flags as i32),
        ],
        &mut [],
    )
    .unwrap()
}

pub(super) fn open(host: &mut Host<'_>, path: &[u8]) -> u32 {
    let mut memory = [0; 1024];
    memory[..path.len()].copy_from_slice(path);
    host.syscall(
        "path_open",
        &[
            Val::I32(3),
            Val::I32(1),
            Val::I32(0),
            Val::I32(path.len() as i32),
            Val::I32(0),
            Val::I64(2),
            Val::I64(0),
            Val::I32(0),
            Val::I32(512),
        ],
        &mut memory,
    )
    .unwrap();
    u32::from_le_bytes(memory[512..516].try_into().unwrap())
}

fn now() -> i128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i128
}

#[test]
fn timestamp_flags_preserve_unchanged_fields_and_nanoseconds() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"hello", &Default::default())).unwrap();
    let entry = resolve_fuse_path(&fs, b"/a", &Default::default()).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let fd = open(&mut host, b"a");

    for by_path in [false, true] {
        for flags in [0, 1, 2, 4, 5, 6, 8, 9, 10] {
            assert_eq!(
                fd_times(&mut host, fd, 123_000_000_001, 456_000_000_002, 5),
                0
            );
            let before = fs
                .getattr(entry.entry.ino, None, &Default::default())
                .unwrap();
            let start = now();
            // WASI timestamps are unsigned, including values above i64::MAX.
            let atime = u64::MAX;
            let mtime = 0;
            let result = if by_path {
                path_times(&mut host, 3, b"a", 1, atime, mtime, flags)
            } else {
                fd_times(&mut host, fd, atime, mtime, flags)
            };
            assert_eq!(result, 0, "path={by_path}, flags={flags}");
            let end = now();
            let after = fs
                .getattr(entry.entry.ino, None, &Default::default())
                .unwrap();
            for (value, previous, explicit, set, current) in [
                (after.atime_ns, before.atime_ns, atime, 1, 2),
                (after.mtime_ns, before.mtime_ns, mtime, 4, 8),
            ] {
                if flags & current != 0 {
                    assert!((start..=end).contains(&value.unwrap()));
                } else {
                    assert_eq!(
                        value,
                        if flags & set != 0 {
                            Some(explicit as i128)
                        } else {
                            previous
                        }
                    );
                }
            }
            if flags == 10 {
                assert_eq!(after.atime_ns, after.mtime_ns);
            }
            if flags == 0 {
                assert_eq!(after, before);
            }
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/a", &Default::default())).unwrap(),
        b"hello"
    );
}

#[test]
fn timestamp_invalid_flags_do_not_mutate_metadata() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"hello", &Default::default())).unwrap();
    let entry = resolve_fuse_path(&fs, b"/a", &Default::default()).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let fd = open(&mut host, b"a");
    let before = fs
        .getattr(entry.entry.ino, None, &Default::default())
        .unwrap();
    for flags in [3, 7, 11, 12, 13, 14, 15, 16, 0x10000, u32::MAX] {
        assert_eq!(fd_times(&mut host, fd, 123, 456, flags), 28);
        assert_eq!(path_times(&mut host, 3, b"a", 1, 123, 456, flags), 28);
    }
    for lookup in [2, 3, u32::MAX] {
        assert_eq!(path_times(&mut host, 3, b"a", lookup, 123, 456, 5), 28);
    }
    assert_eq!(
        fs.getattr(entry.entry.ino, None, &Default::default())
            .unwrap(),
        before
    );
}

#[test]
fn timestamp_symlink_follow_and_nofollow_mutate_only_the_selected_inode() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"hello", &Default::default())).unwrap();
    run_fuse_future(symlink_fuse_path(&fs, b"a", b"/link", &Default::default())).unwrap();
    let target = resolve_fuse_path(&fs, b"/a", &Default::default()).unwrap();
    let link = resolve_fuse_path(
        &fs,
        b"/link",
        &ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        },
    )
    .unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let original = fs
        .getattr(target.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!(path_times(&mut host, 3, b"link", 0, 123, 456, 5), 0);
    assert_eq!(
        fs.getattr(target.entry.ino, None, &Default::default())
            .unwrap(),
        original
    );
    let stat = fs
        .getattr(link.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(123), Some(456)));
    assert_eq!(path_times(&mut host, 3, b"link", 1, 789, 987, 5), 0);
    assert_eq!(
        fs.getattr(link.entry.ino, None, &Default::default())
            .unwrap(),
        stat
    );
    let stat = fs
        .getattr(target.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(789), Some(987)));
    run_fuse_future(remove_fuse_path(&fs, b"/a", &Default::default())).unwrap();
    assert_eq!(path_times(&mut host, 3, b"link", 1, 1, 2, 5), 44);
    assert_eq!(path_times(&mut host, 3, b"link", 0, 1, 2, 5), 0);
    let stat = fs
        .getattr(link.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(1), Some(2)));
    assert_eq!(
        fs.readlink(link.entry.ino, &Default::default()).unwrap(),
        b"a"
    );
}

#[test]
fn timestamps_use_retained_descriptors_and_reject_closed_or_missing_handles() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(mkdir_fuse_path(&fs, b"/d", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(&fs, b"/d/a", b"hello", &Default::default())).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let directory = open(&mut host, b"d");
    let fd = open(&mut host, b"d/a");
    let original = resolve_fuse_path(&fs, b"/d/a", &Default::default()).unwrap();
    run_fuse_future(rename_fuse_path(
        &fs,
        b"/d",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(path_times(&mut host, directory, b"a", 1, 123, 456, 5), 0);
    let stat = fs
        .getattr(original.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(123), Some(456)));
    assert_eq!(fd_times(&mut host, directory, 234, 567, 5), 0);
    let dir = resolve_fuse_path(&fs, b"/moved", &Default::default()).unwrap();
    assert_eq!(
        (dir.entry.stat.atime_ns, dir.entry.stat.mtime_ns),
        (Some(234), Some(567))
    );
    run_fuse_future(remove_fuse_path(&fs, b"/moved/a", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/moved/a",
        b"replacement",
        &Default::default(),
    ))
    .unwrap();
    let replacement = resolve_fuse_path(&fs, b"/moved/a", &Default::default()).unwrap();
    assert_eq!(fd_times(&mut host, fd, 345, 678, 5), 0);
    let stat = fs
        .getattr(original.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(345), Some(678)));
    assert_eq!(
        fs.getattr(replacement.entry.ino, None, &Default::default())
            .unwrap(),
        replacement.entry.stat
    );
    assert_eq!(path_times(&mut host, directory, b"missing", 1, 1, 2, 5), 44);
    assert_eq!(path_times(&mut host, fd, b"a", 1, 1, 2, 5), 8);
    assert_eq!(
        path_times(&mut host, directory, b"../outside", 1, 1, 2, 5),
        2
    );
    for path in [b"/moved/a".as_slice(), b"a\0"] {
        assert_eq!(path_times(&mut host, directory, path, 1, 1, 2, 5), 76);
    }
    host.close(fd).unwrap();
    host.close(directory).unwrap();
    for invalid in [0, 1, 2, fd, directory, 255] {
        assert_eq!(fd_times(&mut host, invalid, 1, 2, 5), 8);
        assert_eq!(path_times(&mut host, invalid, b"a", 1, 1, 2, 5), 8);
    }
}

#[test]
fn timestamps_obey_filesystem_budget_and_cancellation() {
    for name in ["fd_filestat_set_times", "path_filestat_set_times"] {
        for cancelled in [false, true] {
            let fs = MemoryVfs::new().fuse();
            let before = fs.getattr(fs.root(), None, &Default::default()).unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    // Root resolution consumes the first operation; mutation needs another.
                    max_filesystem_operations: if cancelled { 10 } else { 1 },
                    ..Default::default()
                },
                None,
            );
            let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args = if name.starts_with("fd_") {
                vec![Val::I32(3), Val::I64(123), Val::I64(456), Val::I32(5)]
            } else {
                vec![
                    Val::I32(3),
                    Val::I32(1),
                    Val::I32(0),
                    Val::I32(1),
                    Val::I64(123),
                    Val::I64(456),
                    Val::I32(5),
                ]
            };
            let error = host.call(name, &args, &mut [b'.']).unwrap_err().to_string();
            assert!(
                error.contains(if cancelled {
                    "cancel"
                } else {
                    "maxFileSystemOperations"
                }),
                "{error}"
            );
            assert_eq!(
                fs.getattr(fs.root(), None, &Default::default()).unwrap(),
                before
            );
        }
    }
}
