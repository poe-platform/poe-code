#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use std::sync::Arc;

fn admission(stat: &FuseStat) -> [bool; 7] {
    [
        stat.conditional_removal,
        stat.tree_removal,
        stat.tree_cleanup,
        stat.anonymous_files,
        stat.atomic_publication,
        stat.preserve_identity_publication,
        stat.permissions,
    ]
}
fn stat(fs: &dyn FuseFileSystem, path: &[u8]) -> FuseStat {
    let mut entry = resolve_fuse_path(fs, path, &Default::default()).unwrap();
    let observed = fs
        .getattr(entry.entry.ino, None, &Default::default())
        .unwrap();
    assert_eq!(admission(&entry.entry.stat), admission(&observed));
    entry.forget().unwrap();
    observed
}
fn mount(path: &str, core: Arc<dyn FuseFileSystem>, read_only: bool) -> FuseMount {
    FuseMount {
        path: path.into(),
        core,
        read_only,
    }
}

#[test]
fn memory_admission_distinguishes_directories_and_files() {
    let fs = MemoryVfs::new().fuse();
    assert!(fs.supports_atomic_observations());
    assert_eq!(admission(&stat(&fs, b"/")), [true; 7]);
    block_on(write_fuse_file(&fs, b"/file", b"data", &Default::default())).unwrap();
    assert_eq!(
        admission(&stat(&fs, b"/file")),
        [false, false, false, false, false, true, true]
    );
    let dir = block_on(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    assert_eq!(admission(&dir.entry.stat), [true; 7]);
    fs.forget(dir.entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn mount_admission_masks_read_only_and_synthetic_ancestry() {
    let root = Arc::new(MemoryVfs::new().fuse());
    let child = Arc::new(MemoryVfs::new().fuse());
    block_on(mkdir_fuse_path(
        child.as_ref(),
        b"/dir",
        &Default::default(),
    ))
    .unwrap();
    block_on(write_fuse_file(
        child.as_ref(),
        b"/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::new(vec![
        mount("/", root.clone(), false),
        mount("/direct", child.clone(), false),
        mount("/synthetic/deep", child.clone(), false),
        mount("/readonly", child.clone(), true),
    ])
    .unwrap();
    assert!(!fs.supports_atomic_observations());
    assert_eq!(
        admission(&stat(&fs, b"/direct")),
        [true, false, true, true, true, true, true]
    );
    assert_eq!(admission(&stat(&fs, b"/direct/dir")), [true; 7]);
    assert_eq!(admission(&stat(&fs, b"/synthetic")), [false; 7]);
    assert_eq!(
        admission(&stat(&fs, b"/synthetic/deep/dir")),
        [false, true, true, true, true, true, true]
    );
    assert_eq!(
        admission(&stat(&fs, b"/readonly/dir")),
        [false, false, false, false, false, false, true]
    );
    assert_eq!(
        admission(&stat(&fs, b"/readonly/file")),
        [false, false, false, false, false, false, true]
    );
    block_on(fs.destroy()).unwrap();
    block_on(child.destroy()).unwrap();
    block_on(root.destroy()).unwrap();
}

#[test]
fn overlay_admission_tracks_lower_handles_and_hardlinks() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    block_on(write_fuse_file(
        lower.as_ref(),
        b"/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    block_on(write_fuse_file(
        lower.as_ref(),
        b"/shared",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    block_on(link_fuse_path(
        lower.as_ref(),
        b"/shared",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    assert_eq!(
        admission(&stat(&fs, b"/")),
        [true, false, true, true, true, true, true]
    );
    assert!(stat(&fs, b"/file").preserve_identity_publication);
    assert!(!stat(&fs, b"/shared").preserve_identity_publication);
    let mut file = block_on(open_fuse_file(
        &fs,
        b"/file",
        &FuseOpenOptions {
            access: FuseAccess::Read,
            special: None,
            synchronization: None,
            write_operation: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert!(
        !fs.getattr(file.path.entry.ino, Some(file.fh), &Default::default())
            .unwrap()
            .preserve_identity_publication
    );
    assert!(!stat(&fs, b"/file").preserve_identity_publication);
    file.release(&Default::default()).unwrap();
    assert!(stat(&fs, b"/file").preserve_identity_publication);
    block_on(fs.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
}

#[test]
fn overlay_does_not_claim_cross_storage_guards_for_a_mount_layer() {
    let memory = Arc::new(MemoryVfs::new().fuse());
    block_on(mkdir_fuse_path(
        memory.as_ref(),
        b"/dir",
        &Default::default(),
    ))
    .unwrap();
    let lower = Arc::new(MountFuse::new(vec![mount("/", memory.clone(), false)]).unwrap());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    assert_eq!(
        admission(&stat(&fs, b"/")),
        [false, false, true, true, false, true, true]
    );
    assert_eq!(
        admission(&stat(&fs, b"/dir")),
        [false, false, true, true, false, true, true]
    );
    block_on(fs.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
    block_on(memory.destroy()).unwrap();
}

#[test]
fn synthetic_devices_do_not_advertise_memory_namespace_mutations() {
    let fs = MemoryVfs::new().fuse();
    for path in [
        b"/dev".as_slice(),
        b"/dev/null",
        b"/dev/zero",
        b"/dev/random",
    ] {
        assert_eq!(admission(&stat(&fs, path)), [false; 7], "{path:?}");
    }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn prospective_link_admission_uses_both_routes_before_creating_names() {
    let backing = Arc::new(MemoryVfs::new().fuse());
    let mounted = MountFuse::new(vec![
        mount("/", backing.clone(), false),
        mount("/nested/readonly", Arc::new(MemoryVfs::new().fuse()), true),
    ])
    .unwrap();
    let ro = resolve_fuse_path(&mounted, b"/nested/readonly", &Default::default()).unwrap();
    let opts = FuseOptions::default();
    let root = mounted.root();
    mounted
        .check_link(root, b"first", root, b"second", &opts)
        .unwrap();
    for (from, to) in [(root, ro.entry.ino), (ro.entry.ino, root)] {
        assert!(
            mounted
                .check_link(from, b"first", to, b"second", &opts)
                .unwrap_err()
                .starts_with("EROFS:")
        );
    }
    assert!(
        backing
            .lookup(backing.root(), b"first", &opts)
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert!(
        backing
            .lookup(backing.root(), b"second", &opts)
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

#[test]
fn prospective_overlay_links_require_admitted_upper_parents_and_source() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    block_on(mkdir_fuse_path(
        lower.as_ref(),
        b"/dst",
        &Default::default(),
    ))
    .unwrap();
    block_on(write_fuse_file(
        lower.as_ref(),
        b"/lower",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let opts = FuseOptions::default();
    let dir = fs.lookup(fs.root(), b"dst", &opts).unwrap();
    assert!(
        fs.check_link(dir.ino, b"first", dir.ino, b"second", &opts)
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    assert!(
        fs.check_link(fs.root(), b"lower", fs.root(), b"second", &opts)
            .unwrap_err()
            .starts_with("ENOTSUP:")
    );
    fs.check_link(fs.root(), b"planned", fs.root(), b"second", &opts)
        .unwrap();
    for name in [b"dst".as_slice(), b"lower", b"planned", b"second"] {
        assert!(
            upper
                .lookup(upper.root(), name, &opts)
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
    block_on(write_fuse_file(
        upper.as_ref(),
        b"/planned",
        b"content",
        &Default::default(),
    ))
    .unwrap();
    fs.check_link(fs.root(), b"planned", fs.root(), b"second", &opts)
        .unwrap();
    block_on(link_fuse_path(
        &fs,
        b"/planned",
        b"/second",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        block_on(read_fuse_file(&fs, b"/second", &Default::default())).unwrap(),
        b"content"
    );
    fs.forget(dir.ino, 1).unwrap();
}
