#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, SafeBashFs};

#[test]
fn shared_tree_removal_fixtures_refuse_before_removing_any_entry() {
    for row in include_str!("fixtures/fuse-tree.tsv").lines() {
        let columns: Vec<_> = row.split('\t').collect();
        let [mode, content, expected] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        storage.mkdir_all("/tree").unwrap();
        if *content != "empty" {
            storage.write_file("/tree/a", b"first").unwrap();
        }
        if *content == "locked-child" {
            storage.mkdir_all("/tree/z").unwrap();
            storage.write_file("/tree/z/file", b"last").unwrap();
            storage.chmod("/tree/z", 0o500).unwrap();
        }
        storage.chmod("/tree", mode.parse().unwrap()).unwrap();
        let before = storage.export_entries().unwrap();
        let fs = storage.fuse();
        let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
        let result = fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: Default::default(),
                expected: tree.stat.revision.unwrap(),
            },
        ));
        if *expected == "OK" {
            result.unwrap();
            assert!(storage.lstat("/tree").is_err(), "{row}");
            assert_eq!(
                fs.getattr(tree.ino, None, &Default::default())
                    .unwrap()
                    .metadata
                    .nlink,
                Some(0)
            );
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{expected}:")),
                "{row}"
            );
            let after = storage.export_entries().unwrap();
            assert_eq!(format!("{before:?}"), format!("{after:?}"), "{row}");
        }
    }
}

#[test]
fn tree_removal_preserves_retained_files_and_outside_hardlinks_without_following_symlinks() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree/sub").unwrap();
    storage.write_file("/tree/sub/file", b"retained").unwrap();
    storage.hard_link("/tree/sub/file", "/alias").unwrap();
    storage.mkdir_all("/outside").unwrap();
    storage.write_file("/outside/file", b"outside").unwrap();
    storage.symlink("/outside", "/tree/link").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let sub = fs.lookup(tree.ino, b"sub", &Default::default()).unwrap();
    let file = fs.lookup(sub.ino, b"file", &Default::default()).unwrap();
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
    let dh = fs.opendir(tree.ino, &Default::default()).unwrap();
    fuse_async::block_on(fs.remove_tree(
        fs.root(),
        b"tree",
        &FuseTreeRemoveOptions {
            mutation: Default::default(),
            expected: tree.stat.revision.unwrap(),
        },
    ))
    .unwrap();
    assert_eq!(storage.read_file("/outside/file").unwrap(), b"outside");
    assert_eq!(storage.read_file("/alias").unwrap(), b"retained");
    assert_eq!(
        fs.getattr(file.ino, Some(fh), &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    assert_eq!(
        fs.getattr(sub.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert!(
        fs.readdir(tree.ino, dh, 0, 10, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    storage.mkdir_all("/tree/sub").unwrap();
    storage
        .write_file("/tree/sub/file", b"replacement")
        .unwrap();
    fs.write(file.ino, fh, 0, b"original", &Default::default())
        .unwrap();
    assert_eq!(storage.read_file("/alias").unwrap(), b"original");
    assert_eq!(storage.read_file("/tree/sub/file").unwrap(), b"replacement");
}

#[test]
fn tree_removal_checks_revision_guard_type_and_cancellation_before_effects() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let stale = FuseTreeRemoveOptions {
        mutation: Default::default(),
        expected: tree.stat.revision.unwrap(),
    };
    storage.write_file("/tree/file", b"data").unwrap();
    assert!(
        fuse_async::block_on(fs.remove_tree(fs.root(), b"tree", &stale))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    let current = fs.getattr(tree.ino, None, &Default::default()).unwrap();
    let cancellation = safe_bash_rust::CancellationToken::new();
    cancellation.cancel();
    assert!(
        fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancellation),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                expected: current.revision.clone().unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let file = fs.lookup(tree.ino, b"file", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.remove_tree(
            tree.ino,
            b"file",
            &FuseTreeRemoveOptions {
                mutation: Default::default(),
                expected: file.stat.revision.unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    assert_eq!(storage.read_file("/tree/file").unwrap(), b"data");
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"tree".to_vec(),
        expected: None,
    };
    assert!(
        fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: FuseMutationOptions {
                    entries: &[absent],
                    ..Default::default()
                },
                expected: current.revision.unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert_eq!(storage.read_file("/tree/file").unwrap(), b"data");
}
