use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;

#[test]
fn rename_moves_retained_directory_authority_without_retargeting_replaced_handles() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/from/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/from/sub/file";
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
            b"source",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/destination",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let from = fs.lookup(fs.root(), b"from", &Default::default()).unwrap();
    let sub = fs.lookup(from.ino, b"sub", &Default::default()).unwrap();
    let file = fs.lookup(sub.ino, b"file", &Default::default()).unwrap();
    let old = fs
        .lookup(fs.root(), b"destination", &Default::default())
        .unwrap();
    let old_fh = fuse_async::block_on(fs.open(
        old.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(fs.rename(fs.root(), b"from", fs.root(), b"moved", &Default::default()))
        .unwrap();
    fuse_async::block_on(fs.rename(
        sub.ino,
        b"file",
        fs.root(),
        b"destination",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.lookup(fs.root(), b"destination", &Default::default())
            .unwrap()
            .ino,
        file.ino
    );
    assert_eq!(
        fs.read(old.ino, old_fh, 0, 20, &Default::default())
            .unwrap(),
        b"old"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/destination",
            &Default::default()
        ))
        .unwrap(),
        b"source"
    );
    assert_eq!(
        fs.getattr(old.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/moved/sub/file",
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
fn rename_guards_types_and_cycles_are_checked_before_effects() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir/sub",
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
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let sub = fs.lookup(dir.ino, b"sub", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.rename(fs.root(), b"dir", sub.ino, b"cycle", &Default::default()))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert!(
        fuse_async::block_on(fs.rename(fs.root(), b"file", fs.root(), b"dir", &Default::default()))
            .unwrap_err()
            .starts_with("EISDIR:")
    );
    assert!(
        fuse_async::block_on(fs.rename(fs.root(), b"dir", fs.root(), b"file", &Default::default()))
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    assert!(
        fuse_async::block_on(fs.rename(
            fs.root(),
            b"file",
            fs.root(),
            b"file",
            &FuseRenameOptions {
                no_replace: true,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EEXIST:")
    );
    fuse_async::block_on(fs.rename(fs.root(), b"file", fs.root(), b"file", &Default::default()))
        .unwrap();
    let guards = [FuseEntryBinding {
        parent: fs.root(),
        name: b"file".to_vec(),
        expected: None,
    }];
    assert!(
        fuse_async::block_on(fs.rename(
            fs.root(),
            b"dir",
            fs.root(),
            b"new",
            &FuseRenameOptions {
                mutation: FuseMutationOptions {
                    entries: &guards,
                    ..Default::default()
                },
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/dir/sub",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_ok()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
}

#[test]
fn hardlinks_share_retained_inodes_and_never_resurrect_unlinked_entries() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let alias =
        fuse_async::block_on(fs.link(file.ino, fs.root(), b"alias", &Default::default())).unwrap();
    assert_eq!(alias.ino, file.ino);
    assert_eq!(alias.stat.metadata.nlink, Some(2));
    fuse_async::block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
    fuse_async::block_on(fs.unlink(fs.root(), b"alias", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.link(file.ino, fs.root(), b"resurrect", &Default::default()))
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/resurrect",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    fs.forget(file.ino, 2).unwrap();
}

#[test]
fn conditional_link_replacement_is_atomic_at_entry_limits() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/source",
        b"source",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/target",
        b"target",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/third",
        b"third",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let target = fs
        .lookup(fs.root(), b"target", &Default::default())
        .unwrap();
    let third = fs.lookup(fs.root(), b"third", &Default::default()).unwrap();
    storage.set_max_entries(4);
    let options = FuseLinkOptions {
        expected: FuseExpected::Revision(target.stat.revision.unwrap()),
        ..Default::default()
    };
    let alias = fuse_async::block_on(fs.link(source.ino, fs.root(), b"target", &options)).unwrap();
    assert_eq!(alias.ino, source.ino);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/target",
            &Default::default()
        ))
        .unwrap(),
        b"source"
    );
    let current = fs
        .lookup(fs.root(), b"target", &Default::default())
        .unwrap();
    storage.set_max_entries(3);
    assert!(
        fuse_async::block_on(fs.link(
            third.ino,
            fs.root(),
            b"source",
            &FuseLinkOptions {
                expected: FuseExpected::Revision(current.stat.revision.unwrap()),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/source",
            &Default::default()
        ))
        .unwrap(),
        b"source"
    );
}

#[test]
fn namespace_moves_and_links_validate_every_derived_key_before_effects() {
    let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_path_components: 4,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/source/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/source/sub/file";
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
        b"/a/b/c/d",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let a = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    let b = fs.lookup(a.ino, b"b", &Default::default()).unwrap();
    let c = fs.lookup(b.ino, b"c", &Default::default()).unwrap();
    let d = fs.lookup(c.ino, b"d", &Default::default()).unwrap();
    let source = fs
        .lookup(fs.root(), b"source", &Default::default())
        .unwrap();
    let sub = fs.lookup(source.ino, b"sub", &Default::default()).unwrap();
    let file = fs.lookup(sub.ino, b"file", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.rename(fs.root(), b"source", b.ino, b"moved", &Default::default()))
            .unwrap_err()
            .starts_with("ENAMETOOLONG:")
    );
    assert!(
        fuse_async::block_on(fs.link(file.ino, d.ino, b"alias", &Default::default()))
            .unwrap_err()
            .starts_with("ENAMETOOLONG:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/source/sub/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/a/b/moved",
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
            b"/a/b/c/d/alias",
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
fn shared_rename_fixtures_preserve_entry_identity_and_type_rules() {
    for fixture in include_str!("fixtures/fuse-rename.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/dir/sub",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/empty",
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
        run_fuse_future(symlink_fuse_path(
            &storage.fuse(),
            b"file",
            b"/link",
            &Default::default(),
        ))
        .unwrap();
        let fs = storage.fuse();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let sub = fs.lookup(dir.ino, b"sub", &Default::default()).unwrap();
        let source = fs
            .lookup(fs.root(), fields[0].as_bytes(), &Default::default())
            .unwrap();
        let parent = if fields[1] == "root" {
            fs.root()
        } else {
            sub.ino
        };
        let options = FuseRenameOptions {
            no_replace: fields[3] == "true",
            ..Default::default()
        };
        match fuse_async::block_on(fs.rename(
            fs.root(),
            fields[0].as_bytes(),
            parent,
            fields[2].as_bytes(),
            &options,
        )) {
            Ok(()) => {
                assert_eq!(fields[4], "ok", "{fixture}");
                assert_eq!(
                    fs.lookup(parent, fields[2].as_bytes(), &Default::default())
                        .unwrap()
                        .ino,
                    source.ino,
                    "{fixture}"
                );
            }
            Err(error) => assert_eq!(
                error.split(':').next().unwrap(),
                fields[4],
                "{fixture}: {error}"
            ),
        }
    }
}
