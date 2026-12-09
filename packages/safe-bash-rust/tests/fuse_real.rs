#![cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::real::RealFuse;
use std::os::unix::{ffi::OsStringExt, fs::symlink};
use std::path::PathBuf;
#[path = "support/fuse_async.rs"]
mod fuse_async;

struct Tree(PathBuf);
impl Tree {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../out/fuse-real-tests")
            .join(format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Tree {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn real_root_and_files_retain_authority_across_namespace_replacement() {
    let tree = Tree::new();
    let root = tree.0.join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("file"), b"original").unwrap();
    let fs = RealFuse::open(&root, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    std::fs::rename(&root, tree.0.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("file"), b"replacement").unwrap();
    assert_eq!(
        read_fuse_file(&fs, b"/file", &Default::default()).unwrap(),
        b"original"
    );
    std::fs::remove_file(tree.0.join("moved/file")).unwrap();
    let handle = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::ReadWrite,
                special: None,
            },
            &Default::default(),
        )
        .unwrap();
    fs.forget(entry.ino, 1).unwrap();
    assert_eq!(
        fs.read(entry.ino, handle, 0, 8, &Default::default())
            .unwrap(),
        b"original"
    );
    fs.write(entry.ino, handle, 0, b"retained", &Default::default())
        .unwrap();
    let appended = fs
        .append(entry.ino, handle, b"!", &Default::default())
        .unwrap();
    assert_eq!(appended.count, 1);
    assert_eq!(appended.position, Some(9));
    assert_eq!(
        fs.read(entry.ino, handle, 0, 20, &Default::default())
            .unwrap(),
        b"retained!"
    );
    fs.fsync(entry.ino, handle, false, &Default::default())
        .unwrap();
    assert_eq!(std::fs::read(root.join("file")).unwrap(), b"replacement");
    fs.release(entry.ino, handle).unwrap();
    assert!(
        fs.getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.getattr(fs.root(), None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn real_symlink_targets_and_byte_names_are_retained_and_confined() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"inside").unwrap();
    symlink("file", tree.0.join("link")).unwrap();
    symlink("../../outside", tree.0.join("escape")).unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let link = fs.lookup(fs.root(), b"link", &Default::default()).unwrap();
    std::fs::remove_file(tree.0.join("link")).unwrap();
    symlink("escape", tree.0.join("link")).unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"file");
    let directory_error = fs.opendir(link.ino, &Default::default()).unwrap_err();
    assert!(directory_error.starts_with("ENOTDIR:"), "{directory_error}");
    assert!(
        read_fuse_file(
            &fs,
            b"/escape",
            &FuseReadOptions {
                resolution: ResolveFusePathOptions {
                    root: Some(fs.root()),
                    ..Default::default()
                },
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("EACCES:")
    );
    let raw = std::ffi::OsString::from_vec(vec![0xff]);
    std::fs::write(tree.0.join(raw), b"raw").unwrap();
    assert_eq!(
        read_fuse_file(&fs, b"/\xff", &Default::default()).unwrap(),
        b"raw"
    );
    assert!(
        fs.open(
            link.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None
            },
            &Default::default()
        )
        .unwrap_err()
        .starts_with("ELOOP:")
    );
    fs.forget(link.ino, 1).unwrap();
}

#[test]
fn real_directory_pages_keep_retained_authority_and_replay_cookies() {
    let tree = Tree::new();
    let root = tree.0.join("root");
    std::fs::create_dir(&root).unwrap();
    for name in ["a", "b", "c"] {
        std::fs::write(root.join(name), b"x").unwrap();
    }
    let fs = RealFuse::open(&root, &Default::default()).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    std::fs::rename(&root, tree.0.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("foreign"), b"x").unwrap();
    let first = fs
        .readdir(fs.root(), dh, 0, 1, &Default::default())
        .unwrap();
    assert_eq!(first.entries.len(), 1);
    let cookie = first.entries[0].cookie;
    let second = fs
        .readdir(fs.root(), dh, cookie, 1, &Default::default())
        .unwrap();
    let replay = fs
        .readdir(fs.root(), dh, cookie, 1, &Default::default())
        .unwrap();
    assert_eq!(second.entries[0].name, replay.entries[0].name);
    assert_ne!(first.entries[0].name, second.entries[0].name);
    let names = read_fuse_directory(&fs, b"/", &Default::default())
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(names, [b"a".to_vec(), b"b".to_vec(), b"c".to_vec()].into());
    assert!(
        !fs.readdir(fs.root(), dh, 0, 0, &Default::default())
            .unwrap()
            .eof
    );
    for index in 0..300 {
        std::fs::write(tree.0.join(format!("moved/extra-{index}")), b"x").unwrap();
    }
    assert_eq!(
        fs.readdir(fs.root(), dh, 0, usize::MAX, &Default::default())
            .unwrap()
            .entries
            .len(),
        256
    );
    fs.releasedir(fs.root(), dh).unwrap();
    assert!(
        fs.readdir(fs.root(), dh, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn real_handles_reject_foreign_authority_access_and_cancellation() {
    let tree = Tree::new();
    std::fs::write(tree.0.join("file"), b"one").unwrap();
    let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let other = RealFuse::open(&tree.0, &Default::default()).unwrap();
    let entry = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(
        other
            .getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(fs.forget(entry.ino, 2).unwrap_err().starts_with("EINVAL:"));
    let handle = fs
        .open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None,
            },
            &Default::default(),
        )
        .unwrap();
    assert!(
        fs.write(entry.ino, handle, 0, b"two", &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let before = fs
        .getattr(entry.ino, Some(handle), &Default::default())
        .unwrap()
        .revision;
    std::fs::write(tree.0.join("file"), b"changed").unwrap();
    assert_ne!(
        fs.getattr(entry.ino, Some(handle), &Default::default())
            .unwrap()
            .revision,
        before
    );
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.read(
            entry.ino,
            handle,
            0,
            3,
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    fs.flush(entry.ino, handle, &Default::default()).unwrap();
    fs.release(entry.ino, handle).unwrap();
    assert!(
        fs.flush(entry.ino, handle, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(entry.ino, 1).unwrap();
}
