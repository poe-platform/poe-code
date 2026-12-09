use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, SafeBashFs};

#[test]
fn cleanup_owns_retained_parent_binding_after_lookup_release_and_rename() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/parent/tree").unwrap();
    storage
        .write_file("/parent/tree/file", b"original")
        .unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let tree = fs.lookup(parent.ino, b"tree", &Default::default()).unwrap();
    let cleanup = fs
        .prepare_tree_cleanup(parent.ino, b"tree", tree.ino, &Default::default())
        .unwrap();
    fs.check_tree_cleanup(&cleanup, tree.ino, &Default::default())
        .unwrap();
    fs.forget(tree.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    storage.rename("/parent", "/moved", false).unwrap();
    storage.mkdir_all("/parent/tree").unwrap();
    storage
        .write_file("/parent/tree/file", b"replacement")
        .unwrap();
    cleanup.remove(&Default::default()).unwrap();
    cleanup.remove(&Default::default()).unwrap();
    cleanup.close().unwrap();
    assert!(storage.lstat("/moved/tree").is_err());
    assert_eq!(
        storage.read_file("/parent/tree/file").unwrap(),
        b"replacement"
    );
}

#[test]
fn cleanup_refuses_replaced_entries_and_failed_removal_stays_retired() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let cleanup = fs
        .prepare_tree_cleanup(fs.root(), b"tree", tree.ino, &Default::default())
        .unwrap();
    storage.rename("/tree", "/moved", false).unwrap();
    storage.mkdir_all("/tree").unwrap();
    let error = cleanup.remove(&Default::default()).unwrap_err();
    assert!(error.starts_with("EAGAIN:"));
    assert_eq!(cleanup.remove(&Default::default()).unwrap_err(), error);
    assert_eq!(cleanup.close().unwrap_err(), error);
    assert!(
        fs.check_tree_cleanup(&cleanup, tree.ino, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fs.destroy().unwrap();
    assert!(storage.stat("/tree").is_ok());
    assert!(storage.stat("/moved").is_ok());
}

#[test]
fn cleanup_close_cancellation_and_foreign_leases_preserve_data() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let cleanup = fs
        .prepare_tree_cleanup(fs.root(), b"tree", tree.ino, &Default::default())
        .unwrap();
    let other = storage.fuse();
    let foreign = other
        .lookup(other.root(), b"tree", &Default::default())
        .unwrap();
    assert!(
        other
            .check_tree_cleanup(&cleanup, foreign.ino, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    cleanup.close().unwrap();
    cleanup.close().unwrap();
    assert!(
        cleanup
            .remove(&Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let cleanup = fs
        .prepare_tree_cleanup(fs.root(), b"tree", tree.ino, &Default::default())
        .unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        cleanup
            .remove(&FuseOptions {
                cancel: Some(&cancel)
            })
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert!(
        cleanup
            .remove(&Default::default())
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    fs.destroy().unwrap();
    assert!(storage.stat("/tree").is_ok());
}

#[test]
fn destruction_attempts_all_owned_cleanup_and_repeats_its_first_failure() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/locked").unwrap();
    storage.write_file("/locked/file", b"locked").unwrap();
    storage.mkdir_all("/removable").unwrap();
    let fs = storage.fuse();
    let locked = fs
        .lookup(fs.root(), b"locked", &Default::default())
        .unwrap();
    let removable = fs
        .lookup(fs.root(), b"removable", &Default::default())
        .unwrap();
    let a = fs
        .prepare_tree_cleanup(fs.root(), b"locked", locked.ino, &Default::default())
        .unwrap();
    let b = fs
        .prepare_tree_cleanup(fs.root(), b"removable", removable.ino, &Default::default())
        .unwrap();
    storage.chmod("/locked", 0o500).unwrap();
    let error = fs.destroy().unwrap_err();
    assert!(error.starts_with("EACCES:"));
    assert_eq!(fs.destroy().unwrap_err(), error);
    assert_eq!(a.remove(&Default::default()).unwrap_err(), error);
    b.remove(&Default::default()).unwrap();
    assert!(storage.lstat("/removable").is_err());
    assert_eq!(storage.read_file("/locked/file").unwrap(), b"locked");
}

#[test]
fn destruction_drains_caller_cleanup_without_reporting_its_cancellation_again() {
    for _ in 0..100 {
        let storage = MemoryVfs::new();
        storage.mkdir_all("/tree").unwrap();
        let fs = storage.fuse();
        let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
        let cleanup = fs
            .prepare_tree_cleanup(fs.root(), b"tree", tree.ino, &Default::default())
            .unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        cancel.cancel();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let removal = scope.spawn(|| {
                barrier.wait();
                cleanup.remove(&FuseOptions {
                    cancel: Some(&cancel),
                })
            });
            barrier.wait();
            fs.destroy().unwrap();
            if let Err(error) = removal.join().unwrap() {
                assert!(error.starts_with("ECANCELED:"));
            }
        });
    }
}

#[test]
fn cleanup_admission_checks_binding_type_guards_and_cancellation() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree").unwrap();
    storage.mkdir_all("/other").unwrap();
    storage.write_file("/file", b"data").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let other = fs.lookup(fs.root(), b"other", &Default::default()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(
        fs.prepare_tree_cleanup(fs.root(), b"tree", other.ino, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert!(
        fs.prepare_tree_cleanup(fs.root(), b"file", file.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"tree".to_vec(),
        expected: None,
    };
    assert!(
        fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            tree.ino,
            &FuseMutationOptions {
                entries: &[absent],
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    let cleanup = fs
        .prepare_tree_cleanup(fs.root(), b"tree", tree.ino, &Default::default())
        .unwrap();
    cleanup.close().unwrap();
    fs.destroy().unwrap();
    let cancelled = safe_bash_rust::CancellationToken::new();
    cancelled.cancel();
    assert!(
        fs.check_tree_cleanup(
            &cleanup,
            tree.ino,
            &FuseOptions {
                cancel: Some(&cancelled)
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    assert!(storage.stat("/tree").is_ok());
}
