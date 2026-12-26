use super::*;

fn fixture() -> impl FuseFileSystem {
    let fs = MemoryVfs::new().fuse();
    for path in [b"/d1", b"/d2"] {
        run_fuse_future(mkdir_fuse_path(&fs, path, &Default::default())).unwrap();
    }
    run_fuse_future(write_fuse_file(
        &fs,
        b"/d1/a",
        b"hello",
        &Default::default(),
    ))
    .unwrap();
    fs
}

fn mutate(
    host: &mut Host<'_>,
    link: bool,
    source_fd: u32,
    source: &[u8],
    dest_fd: u32,
    dest: &[u8],
    follow: bool,
) -> Result<i32, wasmi::Error> {
    let mut memory = [source, dest].concat();
    let mut args = vec![Val::I32(source_fd as i32)];
    if link {
        args.push(Val::I32(i32::from(follow)));
    }
    args.extend([
        Val::I32(0),
        Val::I32(source.len() as i32),
        Val::I32(dest_fd as i32),
        Val::I32(source.len() as i32),
        Val::I32(dest.len() as i32),
    ]);
    host.call(
        if link { "path_link" } else { "path_rename" },
        &args,
        &mut memory,
    )
}

fn contents(fs: &dyn FuseFileSystem, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap()
}

fn absent(fs: &dyn FuseFileSystem, path: &[u8]) {
    assert!(
        stat_fuse_path(fs, path, &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

// Literal WASI results: success=0, EBADF=8, ENOENT=44, EACCES=2,
// ENOTCAPABLE=76. These fixtures run the shared native host without a guest
// runtime, TypeScript bridge, host filesystem, or reference commands.
#[test]
fn rename_and_link_resolve_each_directory_descriptor() {
    for link in [false, true] {
        for destination in ["same handle", "same directory", "different directory"] {
            let fs = fixture();
            let budget = ExecutionBudget::new(ShellLimits::default(), None);
            let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
            let source_fd = times::open(&mut host, b"d1");
            let dest_fd = match destination {
                "same handle" => source_fd,
                "same directory" => times::open(&mut host, b"d1"),
                _ => times::open(&mut host, b"d2"),
            };
            let original = stat(&mut host, b"d1/a");
            assert_eq!(
                mutate(&mut host, link, source_fd, b"a", dest_fd, b"b", false).unwrap(),
                0,
                "link={link}, destination={destination}"
            );
            let dest = if destination == "different directory" {
                b"d2/b"
            } else {
                b"d1/b"
            };
            assert_eq!(stat(&mut host, dest), original);
            assert_eq!(contents(&fs, dest), b"hello");
            if link {
                assert_eq!(contents(&fs, b"d1/a"), b"hello");
                run_fuse_future(write_fuse_file(&fs, dest, b"changed", &Default::default()))
                    .unwrap();
                assert_eq!(contents(&fs, b"d1/a"), b"changed");
            } else {
                absent(&fs, b"d1/a");
            }
            if destination == "different directory" {
                absent(&fs, b"d1/b");
            }
            drop(host);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn rename_and_link_keep_both_opened_directories_after_moves_and_replacement() {
    for link in [false, true] {
        let fs = fixture();
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"d2");
        for (source, dest) in [(b"d1", b"moved1"), (b"d2", b"moved2")] {
            assert_eq!(
                mutate(&mut host, false, 3, source, 3, dest, false).unwrap(),
                0
            );
            run_fuse_future(mkdir_fuse_path(&fs, source, &Default::default())).unwrap();
        }
        run_fuse_future(write_fuse_file(
            &fs,
            b"d1/a",
            b"replacement",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            mutate(&mut host, link, source_fd, b"a", dest_fd, b"b", false).unwrap(),
            0
        );
        assert_eq!(contents(&fs, b"moved2/b"), b"hello");
        assert_eq!(contents(&fs, b"d1/a"), b"replacement");
        absent(&fs, b"d2/b");
        if link {
            assert_eq!(stat(&mut host, b"moved1/a"), stat(&mut host, b"moved2/b"));
        } else {
            absent(&fs, b"moved1/a");
        }
    }
}

#[test]
fn rename_and_link_reject_invalid_descriptors_without_side_effects() {
    for link in [false, true] {
        let fs = fixture();
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"d2");
        let file = times::open(&mut host, b"d1/a");
        let closed = times::open(&mut host, b"d1");
        host.close(closed).unwrap();
        for invalid in [0, 1, 2, file, closed, u32::MAX] {
            assert_eq!(
                mutate(&mut host, link, invalid, b"a", dest_fd, b"b", false).unwrap(),
                8
            );
            assert_eq!(
                mutate(&mut host, link, source_fd, b"a", invalid, b"b", false).unwrap(),
                8
            );
        }
        assert_eq!(
            mutate(&mut host, link, source_fd, b"missing", dest_fd, b"b", false).unwrap(),
            44
        );
        assert_eq!(
            mutate(
                &mut host,
                link,
                source_fd,
                b"a",
                dest_fd,
                b"missing/b",
                false
            )
            .unwrap(),
            44
        );
        assert_eq!(contents(&fs, b"d1/a"), b"hello");
        absent(&fs, b"d2/b");
    }
}

#[test]
fn rename_and_link_confine_both_operands_to_their_directory() {
    for link in [false, true] {
        let fs = fixture();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/outside",
            b"untouched",
            &Default::default(),
        ))
        .unwrap();
        for path in [b"d1/escape", b"d2/escape"] {
            run_fuse_future(symlink_fuse_path(&fs, b"..", path, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"d2");
        for (path, errno) in [
            (b"../outside".as_slice(), 2),
            (b"escape/outside", 2),
            (b"/outside", 76),
            (b"a\0", 76),
        ] {
            assert_eq!(
                mutate(&mut host, link, source_fd, path, dest_fd, b"b", true).unwrap(),
                errno
            );
            assert_eq!(
                mutate(&mut host, link, source_fd, b"a", dest_fd, path, true).unwrap(),
                errno
            );
        }
        let long = vec![b'x'; 4097];
        assert_eq!(
            mutate(&mut host, link, source_fd, &long, dest_fd, b"b", true).unwrap(),
            37
        );
        assert_eq!(
            mutate(&mut host, link, source_fd, b"a", dest_fd, &long, true).unwrap(),
            37
        );
        assert_eq!(contents(&fs, b"outside"), b"untouched");
        assert_eq!(contents(&fs, b"d1/a"), b"hello");
        absent(&fs, b"d2/b");
    }
}

#[test]
fn rename_and_link_preserve_symlink_follow_rules() {
    for (link, follow) in [(false, false), (true, false), (true, true)] {
        let fs = fixture();
        run_fuse_future(symlink_fuse_path(&fs, b"a", b"d1/sym", &Default::default())).unwrap();
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"d2");
        let nofollow = ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        };
        let source =
            resolve_fuse_path(&fs, if follow { b"d1/a" } else { b"d1/sym" }, &nofollow).unwrap();
        assert_eq!(
            mutate(&mut host, link, source_fd, b"sym", dest_fd, b"b", follow).unwrap(),
            0
        );
        let dest = resolve_fuse_path(&fs, b"d2/b", &nofollow).unwrap();
        assert_eq!(dest.entry.ino, source.entry.ino);
        if follow {
            assert_eq!(contents(&fs, b"d2/b"), b"hello");
        } else {
            assert_eq!(dest.entry.stat.metadata.kind, VfsEntryKind::Symlink);
            assert_eq!(
                fs.readlink(dest.entry.ino, &Default::default()).unwrap(),
                b"a"
            );
        }
        assert_eq!(contents(&fs, b"d1/a"), b"hello");
        if link {
            assert_eq!(contents(&fs, b"d1/sym"), b"hello");
        } else {
            absent(&fs, b"d1/sym");
        }
    }
}

#[test]
fn rename_replaces_destination_entry_and_link_rejects_existing_entry() {
    for link in [false, true] {
        let fs = fixture();
        run_fuse_future(write_fuse_file(
            &fs,
            b"d2/target",
            b"untouched",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"target",
            b"d2/b",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"d2");
        assert_eq!(
            mutate(&mut host, link, source_fd, b"a", dest_fd, b"b", false).unwrap(),
            if link { 20 } else { 0 }
        );
        assert_eq!(contents(&fs, b"d2/target"), b"untouched");
        assert_eq!(
            contents(&fs, b"d2/b"),
            if link {
                b"untouched".as_slice()
            } else {
                b"hello"
            }
        );
        if link {
            assert_eq!(contents(&fs, b"d1/a"), b"hello");
        } else {
            absent(&fs, b"d1/a");
        }
    }
}

#[test]
fn rename_and_link_reject_cross_mount_operations() {
    use crate::vfs::mount::{FuseMount, MountFuse};

    for link in [false, true] {
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(fixture()),
                read_only: false,
            },
            FuseMount {
                path: "/mounted".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        let budget = ExecutionBudget::new(ShellLimits::default(), None);
        let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
        let source_fd = times::open(&mut host, b"d1");
        let dest_fd = times::open(&mut host, b"mounted");
        assert_eq!(
            mutate(&mut host, link, source_fd, b"a", dest_fd, b"b", false).unwrap(),
            75
        );
        assert_eq!(contents(&fs, b"d1/a"), b"hello");
        absent(&fs, b"mounted/b");
    }
}

#[test]
fn rename_and_link_obey_operation_budget_and_cancellation() {
    for link in [false, true] {
        for cancelled in [false, true] {
            let fs = fixture();
            let budget = ExecutionBudget::new(ShellLimits::default(), None);
            let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
            let source_fd = times::open(&mut host, b"d1");
            let dest_fd = times::open(&mut host, b"d2");
            if cancelled {
                budget.cancel_token.cancel();
            } else {
                // Leave enough for the source operand only; destination admission must fail.
                budget.charge_fs_ops(budget.remaining_fs_ops() - 1).unwrap();
            }
            let error = mutate(&mut host, link, source_fd, b"a", dest_fd, b"b", false)
                .unwrap_err()
                .to_string();
            assert!(
                error.contains(if cancelled {
                    "cancel"
                } else {
                    "maxFileSystemOperations"
                }),
                "{error}"
            );
            assert_eq!(contents(&fs, b"d1/a"), b"hello");
            absent(&fs, b"d2/b");
            drop(host);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
