#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{CancellationToken, MemoryVfs};
use std::sync::Arc;

fn mkdir(fs: &dyn FuseFileSystem, path: &[u8]) {
    block_on(mkdir_fuse_path(
        fs,
        path,
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
}
fn renamed_directory(fs: &dyn FuseFileSystem) {
    mkdir(fs, b"/old/child");
    let mut child = resolve_fuse_path(fs, b"/old/child", &Default::default()).unwrap();
    assert_eq!(
        fs.getpath(child.entry.ino, &Default::default()).unwrap(),
        b"/old/child"
    );
    block_on(rename_fuse_path(
        fs,
        b"/old",
        b"/new",
        false,
        &Default::default(),
    ))
    .unwrap();
    mkdir(fs, b"/old/child");
    assert_eq!(
        fs.getpath(child.entry.ino, &Default::default()).unwrap(),
        b"/new/child"
    );
    block_on(rmdir_fuse_path(
        fs,
        b"/new/child",
        None,
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.getpath(child.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    child.forget().unwrap();
    assert!(
        fs.getpath(child.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}
#[test]
fn memory_observes_retained_directory_renames_and_removal() {
    let fs = MemoryVfs::new().fuse();
    renamed_directory(&fs);
    assert_eq!(fs.getpath(fs.root(), &Default::default()).unwrap(), b"/");
    block_on(fs.destroy()).unwrap();
    assert!(
        fs.getpath(fs.root(), &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}
#[test]
fn getpath_rejects_files_foreign_authority_and_cancellation() {
    let fs = MemoryVfs::new().fuse();
    let other = MemoryVfs::new().fuse();
    block_on(write_fuse_file(&fs, b"/file", b"text", &Default::default())).unwrap();
    let mut file = resolve_fuse_path(&fs, b"/file", &Default::default()).unwrap();
    assert!(
        fs.getpath(file.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    assert!(
        other
            .getpath(file.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.getpath(
            fs.root(),
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    file.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(other.destroy()).unwrap();
}
#[test]
fn mounts_translate_synthetic_and_backing_directory_names() {
    let root = Arc::new(MemoryVfs::new().fuse());
    let child = Arc::new(MemoryVfs::new().fuse());
    mkdir(child.as_ref(), b"/old");
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: root.clone(),
            read_only: false,
        },
        FuseMount {
            path: "/virtual/mounted".into(),
            core: child.clone(),
            read_only: false,
        },
    ])
    .unwrap();
    for path in [
        b"/".as_slice(),
        b"/virtual",
        b"/virtual/mounted",
        b"/virtual/mounted/old",
    ] {
        let mut held = resolve_fuse_path(&fs, path, &Default::default()).unwrap();
        assert_eq!(
            fs.getpath(held.entry.ino, &Default::default()).unwrap(),
            path
        );
        held.forget().unwrap();
    }
    let mut held = resolve_fuse_path(&fs, b"/virtual/mounted/old", &Default::default()).unwrap();
    block_on(rename_fuse_path(
        child.as_ref(),
        b"/old",
        b"/new",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.getpath(held.entry.ino, &Default::default()).unwrap(),
        b"/virtual/mounted/new"
    );
    held.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(child.destroy()).unwrap();
    block_on(root.destroy()).unwrap();
}
#[test]
fn overlay_observes_upper_renames_and_rejects_hidden_lower_directory() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    mkdir(lower.as_ref(), b"/lower");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    renamed_directory(&fs);
    let mut held = resolve_fuse_path(&fs, b"/lower", &Default::default()).unwrap();
    assert_eq!(
        fs.getpath(held.entry.ino, &Default::default()).unwrap(),
        b"/lower"
    );
    block_on(rmdir_fuse_path(&fs, b"/lower", None, &Default::default())).unwrap();
    mkdir(&fs, b"/lower");
    assert!(
        fs.getpath(held.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    held.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
}
