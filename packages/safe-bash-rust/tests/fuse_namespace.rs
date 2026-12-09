#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, SafeBashFs};

#[test]
fn rename_moves_retained_directory_authority_without_retargeting_replaced_handles() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/from/sub").unwrap();
    storage.write_file("/from/sub/file", b"source").unwrap();
    storage.write_file("/destination", b"old").unwrap();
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
    assert_eq!(storage.read_file("/destination").unwrap(), b"source");
    assert_eq!(
        fs.getattr(old.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert!(storage.lstat("/moved/sub/file").is_err());
}

#[test]
fn rename_guards_types_and_cycles_are_checked_before_effects() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/dir/sub").unwrap();
    storage.write_file("/file", b"data").unwrap();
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
    assert!(storage.lstat("/dir/sub").is_ok());
    assert_eq!(storage.read_file("/file").unwrap(), b"data");
}

#[test]
fn hardlinks_share_retained_inodes_and_never_resurrect_unlinked_entries() {
    let storage = MemoryVfs::new();
    storage.write_file("/file", b"original").unwrap();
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
    assert!(storage.lstat("/resurrect").is_err());
    fs.forget(file.ino, 2).unwrap();
}

#[test]
fn conditional_link_replacement_is_atomic_at_entry_limits() {
    let storage = MemoryVfs::new();
    storage.write_file("/source", b"source").unwrap();
    storage.write_file("/target", b"target").unwrap();
    storage.write_file("/third", b"third").unwrap();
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
    assert_eq!(storage.read_file("/target").unwrap(), b"source");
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
    assert_eq!(storage.read_file("/source").unwrap(), b"source");
}

#[test]
fn namespace_moves_and_links_validate_every_derived_key_before_effects() {
    let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_path_components: 4,
        ..Default::default()
    })
    .unwrap();
    storage.mkdir_all("/source/sub").unwrap();
    storage.write_file("/source/sub/file", b"data").unwrap();
    storage.mkdir_all("/a/b/c/d").unwrap();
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
    assert_eq!(storage.read_file("/source/sub/file").unwrap(), b"data");
    assert!(storage.lstat("/a/b/moved").is_err());
    assert!(storage.lstat("/a/b/c/d/alias").is_err());
}

#[test]
fn shared_rename_fixtures_preserve_entry_identity_and_type_rules() {
    for fixture in include_str!("fixtures/fuse-rename.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let storage = MemoryVfs::new();
        storage.mkdir_all("/dir/sub").unwrap();
        storage.mkdir_all("/empty").unwrap();
        storage.write_file("/file", b"data").unwrap();
        storage.symlink("file", "/link").unwrap();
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
