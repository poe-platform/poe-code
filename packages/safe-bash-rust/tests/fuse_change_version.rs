#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use std::sync::Arc;

fn stat(fs: &dyn FuseFileSystem) -> FuseStat {
    let mut entry = resolve_fuse_path(fs, b"/file", &Default::default()).unwrap();
    let stat = fs
        .getattr(entry.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!(entry.entry.stat.metadata.revision, stat.metadata.revision);
    entry.forget().unwrap();
    stat
}
fn write(fs: &dyn FuseFileSystem, bytes: &[u8]) {
    block_on(write_fuse_file(fs, b"/file", bytes, &Default::default())).unwrap();
    block_on(setattr_fuse_path(
        fs,
        b"/file",
        &FuseAttributes {
            mtime_ns: Some(1_700_000_000_000_000_000),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
}
fn changes(fs: &dyn FuseFileSystem) {
    let before = stat(fs);
    assert!(before.metadata.revision.is_some());
    assert_eq!(stat(fs).metadata.revision, before.metadata.revision);
    write(fs, b"edit");
    let after = stat(fs);
    assert_eq!(after.metadata.size, before.metadata.size);
    assert_eq!(after.mtime_ns, before.mtime_ns);
    assert_ne!(
        (&after.metadata.identity, after.metadata.revision),
        (&before.metadata.identity, before.metadata.revision)
    );
    assert_eq!(stat(fs).metadata.revision, after.metadata.revision);
}
#[test]
fn memory_display_version_changes_without_size_or_mtime_changes() {
    let fs = MemoryVfs::new().fuse();
    write(&fs, b"data");
    changes(&fs);
    block_on(fs.destroy()).unwrap();
}
#[test]
fn mounted_display_version_is_forwarded() {
    let core = Arc::new(MemoryVfs::new().fuse());
    write(core.as_ref(), b"data");
    let fs = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: core.clone(),
        read_only: false,
    }])
    .unwrap();
    changes(&fs);
    assert_eq!(
        stat(&fs).metadata.revision,
        stat(core.as_ref()).metadata.revision
    );
    block_on(fs.destroy()).unwrap();
    block_on(core.destroy()).unwrap();
}
#[test]
fn overlay_display_identity_and_version_distinguish_copy_up_and_later_writes() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    write(lower.as_ref(), b"data");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    assert_eq!(
        stat(&fs).metadata.revision,
        stat(lower.as_ref()).metadata.revision
    );
    changes(&fs);
    changes(&fs);
    assert_eq!(
        stat(&fs).metadata.revision,
        stat(upper.as_ref()).metadata.revision
    );
    block_on(fs.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
}
