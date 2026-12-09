#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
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
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        parent.ino,
        b"tree",
        tree.ino,
        &Default::default(),
    ))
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
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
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
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    storage.rename("/tree", "/moved", false).unwrap();
    storage.mkdir_all("/tree").unwrap();
    let error = fuse_async::block_on(cleanup.remove(&Default::default())).unwrap_err();
    assert!(error.starts_with("EAGAIN:"));
    assert_eq!(
        fuse_async::block_on(cleanup.remove(&Default::default())).unwrap_err(),
        error
    );
    assert_eq!(fuse_async::block_on(cleanup.close()).unwrap_err(), error);
    assert!(fs
        .check_tree_cleanup(&cleanup, tree.ino, &Default::default())
        .unwrap_err()
        .starts_with("EAGAIN:"));
    block_on(fs.destroy()).unwrap();
    assert!(storage.stat("/tree").is_ok());
    assert!(storage.stat("/moved").is_ok());
}

#[test]
fn cleanup_close_cancellation_and_foreign_leases_preserve_data() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/tree").unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    let other = storage.fuse();
    let foreign = other
        .lookup(other.root(), b"tree", &Default::default())
        .unwrap();
    assert!(other
        .check_tree_cleanup(&cleanup, foreign.ino, &Default::default())
        .unwrap_err()
        .starts_with("EAGAIN:"));
    fuse_async::block_on(cleanup.close()).unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
    assert!(fuse_async::block_on(cleanup.remove(&Default::default()))
        .unwrap_err()
        .starts_with("EBADF:"));
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(fuse_async::block_on(cleanup.remove(&FuseCleanupOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }))
    .unwrap_err()
    .starts_with("ECANCELED:"));
    assert!(fuse_async::block_on(cleanup.remove(&Default::default()))
        .unwrap_err()
        .starts_with("ECANCELED:"));
    block_on(fs.destroy()).unwrap();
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
    let a = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"locked",
        locked.ino,
        &Default::default(),
    ))
    .unwrap();
    let b = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"removable",
        removable.ino,
        &Default::default(),
    ))
    .unwrap();
    storage.chmod("/locked", 0o500).unwrap();
    let error = block_on(fs.destroy()).unwrap_err();
    assert!(error.starts_with("EACCES:"));
    assert_eq!(block_on(fs.destroy()).unwrap_err(), error);
    assert_eq!(
        fuse_async::block_on(a.remove(&Default::default())).unwrap_err(),
        error
    );
    fuse_async::block_on(b.remove(&Default::default())).unwrap();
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
        let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            tree.ino,
            &Default::default(),
        ))
        .unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        cancel.cancel();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let removal = scope.spawn(|| {
                barrier.wait();
                fuse_async::block_on(cleanup.remove(&FuseCleanupOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }))
            });
            barrier.wait();
            block_on(fs.destroy()).unwrap();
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
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            other.ino,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert!(
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"file",
            file.ino,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"tree".to_vec(),
        expected: None,
    };
    assert!(
        fuse_async::block_on(fs.prepare_tree_cleanup(
            fs.root(),
            b"tree",
            tree.ino,
            &FuseMutationOptions {
                entries: &[absent],
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(cleanup.close()).unwrap();
    block_on(fs.destroy()).unwrap();
    let cancelled = safe_bash_rust::CancellationToken::new();
    cancelled.cancel();
    assert!(
        fs.check_tree_cleanup(
            &cleanup,
            tree.ino,
            &FuseOptions {
                cancel: Some(&cancelled),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    assert!(storage.stat("/tree").is_ok());
}

#[test]
fn mkdir_atomically_acquires_cleanup_and_destroy_removes_owned_tree() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"owned",
        Some(0o700),
        &FuseMkdirOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let cleanup = directory.cleanup.unwrap();
    fs.check_tree_cleanup(&cleanup, directory.entry.ino, &Default::default())
        .unwrap();
    storage.write_file("/owned/file", b"private").unwrap();
    fs.forget(directory.entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    assert!(storage.lstat("/owned").is_err());
}

#[test]
fn mkdir_cleanup_refusals_have_no_effect_and_close_keeps_created_directory() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let options = FuseMkdirOptions {
        own_cleanup: true,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"invalid", Some(0o10000), &options))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    storage.set_max_entries(1);
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"full", Some(0o700), &options))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    storage.set_max_entries(3);
    let directory = fuse_async::block_on(fs.mkdir(fs.root(), b"kept", Some(0o700), &options)).unwrap();
    fuse_async::block_on(directory.cleanup.unwrap().close()).unwrap();
    assert!(
        fuse_async::block_on(fs.mkdir(fs.root(), b"kept", Some(0o700), &options))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    block_on(fs.destroy()).unwrap();
    assert!(storage.stat("/kept").is_ok());
    assert!(storage.lstat("/invalid").is_err());
    assert!(storage.lstat("/full").is_err());
}

#[test]
fn detached_cleanup_parent_cannot_retarget_a_recreated_path() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/parent/tree").unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let tree = fs.lookup(parent.ino, b"tree", &Default::default()).unwrap();
    let cleanup = fuse_async::block_on(fs.prepare_tree_cleanup(
        parent.ino,
        b"tree",
        tree.ino,
        &Default::default(),
    ))
    .unwrap();
    storage.remove_path("/parent").unwrap();
    storage.mkdir_all("/parent/tree").unwrap();
    storage
        .write_file("/parent/tree/file", b"replacement")
        .unwrap();
    assert!(fuse_async::block_on(cleanup.remove(&Default::default()))
        .unwrap_err()
        .starts_with("EAGAIN:"));
    assert_eq!(
        storage.read_file("/parent/tree/file").unwrap(),
        b"replacement"
    );
    block_on(fs.destroy()).unwrap();
}

#[test]
fn destruction_attempts_multiple_failures_and_keeps_acquisition_order() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/locked").unwrap();
    storage.write_file("/locked/file", b"data").unwrap();
    storage.mkdir_all("/replaced").unwrap();
    let fs = storage.fuse();
    let locked = fs
        .lookup(fs.root(), b"locked", &Default::default())
        .unwrap();
    let replaced = fs
        .lookup(fs.root(), b"replaced", &Default::default())
        .unwrap();
    let first = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"locked",
        locked.ino,
        &Default::default(),
    ))
    .unwrap();
    let second = fuse_async::block_on(fs.prepare_tree_cleanup(
        fs.root(),
        b"replaced",
        replaced.ino,
        &Default::default(),
    ))
    .unwrap();
    storage.chmod("/locked", 0o500).unwrap();
    storage.rename("/replaced", "/moved", false).unwrap();
    storage.mkdir_all("/replaced").unwrap();
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
    storage.chmod("/locked", 0o700).unwrap();
    storage.remove_path("/replaced").unwrap();
    storage.rename("/moved", "/replaced", false).unwrap();
    assert!(fuse_async::block_on(first.remove(&Default::default()))
        .unwrap_err()
        .starts_with("EACCES:"));
    assert!(fuse_async::block_on(second.remove(&Default::default()))
        .unwrap_err()
        .starts_with("EAGAIN:"));
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
}

#[test]
fn memory_destroy_closes_admission_before_polling_and_stays_closed_after_drop() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let root = fs.root();
    let directory = fs.opendir(root, &Default::default()).unwrap();
    let destruction = fs.destroy();
    assert!(
        fs.getattr(root, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(destruction);
    assert!(
        fs.opendir(root, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.readdir(root, directory, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn cleanup_rechecks_atomic_observations_and_settles_conflicts() {
    for same_storage in [false, true] {
        for action in ["unchanged", "insert", "destroy"] {
            let storage = MemoryVfs::new(); let fs = storage.fuse();
            let other = if same_storage { storage.clone() } else { MemoryVfs::new() };
            let observed = other.fuse();
            let entry = block_on(fs.mkdir(fs.root(), b"owned", Some(0o755), &FuseMkdirOptions { own_cleanup: true, ..Default::default() })).unwrap();
            let cleanup = entry.cleanup.unwrap(); fs.forget(entry.entry.ino, 1).unwrap();
            let observation = observed.observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: observed.root(), name: b"racer".to_vec(), expected: None })).unwrap();
            match action {
                "insert" => other.write_file("/racer", b"foreign").unwrap(),
                "destroy" => block_on(observed.destroy()).unwrap(),
                _ => {},
            }
            let result = block_on(cleanup.remove(&FuseCleanupOptions { observations: &[observation], ..Default::default() }));
            if action == "unchanged" { result.unwrap(); assert!(!storage.exists("/owned")); }
            else {
                assert!(result.as_ref().unwrap_err().starts_with(if action == "insert" { "EAGAIN:" } else { "EBADF:" }));
                assert_eq!(block_on(cleanup.remove(&Default::default())), result);
                assert!(storage.exists("/owned"));
            }
            block_on(fs.destroy()).unwrap();
            block_on(observed.destroy()).unwrap();
        }
    }
}
