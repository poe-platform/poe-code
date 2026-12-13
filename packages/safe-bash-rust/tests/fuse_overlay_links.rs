#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pair(fs: &dyn FuseFileSystem) {
    block_on(write_fuse_file(
        fs,
        b"/base",
        b"LOWER\n",
        &Default::default(),
    ))
    .unwrap();
    let base = fs.lookup(fs.root(), b"base", &Default::default()).unwrap();
    block_on(fs.setattr(
        base.ino,
        &FuseAttributes {
            mode: Some(0o640),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    let alias = block_on(fs.link(base.ino, fs.root(), b"alias", &Default::default())).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    fs.forget(base.ino, 1).unwrap();
}

#[test]
fn overlay_lower_links_follow_unlink_for_retained_fresh_and_open_inodes() {
    for (removed, survivor) in [
        (b"base".as_slice(), b"alias".as_slice()),
        (b"alias", b"base"),
    ] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        pair(lower.as_ref());
        let before = lower
            .lookup(lower.root(), survivor, &Default::default())
            .unwrap();
        let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
        let retained = fs.lookup(fs.root(), survivor, &Default::default()).unwrap();
        let removed_inode = fs.lookup(fs.root(), removed, &Default::default()).unwrap();
        let fh = block_on(fs.open(
            retained.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(retained.stat.metadata.nlink, Some(2));
        let receipt = block_on(fs.unlink(
            fs.root(),
            removed,
            &FuseRemoveOptions {
                return_receipt: true,
                ..Default::default()
            },
        ))
        .unwrap()
        .unwrap();
        assert_eq!(receipt.entry.metadata.nlink, Some(1));
        for ino in [retained.ino, removed_inode.ino] {
            assert_eq!(
                fs.getattr(ino, None, &Default::default())
                    .unwrap()
                    .metadata
                    .nlink,
                Some(1)
            );
        }
        assert_eq!(
            fs.getattr(retained.ino, Some(fh), &Default::default())
                .unwrap()
                .metadata
                .nlink,
            Some(1)
        );
        fs.release(retained.ino, fh, &Default::default()).unwrap();
        fs.forget(retained.ino, 1).unwrap();
        fs.forget(removed_inode.ino, 1).unwrap();
        assert!(
            block_on(fs.unlink(fs.root(), removed, &Default::default()))
                .unwrap_err()
                .starts_with("ENOENT:")
        );
        let fresh = fs.lookup(fs.root(), survivor, &Default::default()).unwrap();
        assert_eq!(fresh.stat.metadata.nlink, Some(1));
        assert_eq!(fresh.stat.metadata.mode, before.stat.metadata.mode);
        assert_eq!(fresh.stat.metadata.identity, before.stat.metadata.identity);
        // The visible count must not relax the backing hardlink copy-up restriction.
        assert!(
            block_on(fs.link(fresh.ino, fs.root(), b"third", &Default::default()))
                .unwrap_err()
                .starts_with("ENOTSUP:")
        );
        assert!(!fresh.stat.preserve_identity_publication);
        let replacement = block_on(fs.create(fs.root(), removed, &Default::default())).unwrap();
        assert_eq!(replacement.entry.stat.metadata.nlink, Some(1));
        fs.release(replacement.entry.ino, replacement.fh, &Default::default())
            .unwrap();
        fs.forget(replacement.entry.ino, 1).unwrap();
        assert_eq!(
            fs.getattr(fresh.ino, None, &Default::default())
                .unwrap()
                .metadata
                .nlink,
            Some(1)
        );
        block_on(fs.unlink(fs.root(), survivor, &Default::default())).unwrap();
        assert_eq!(
            fs.getattr(fresh.ino, None, &Default::default())
                .unwrap()
                .metadata
                .nlink,
            Some(0)
        );
        fs.forget(fresh.ino, 1).unwrap();
        block_on(fs.destroy()).unwrap();
        assert_eq!(
            lower
                .getattr(before.ino, None, &Default::default())
                .unwrap()
                .metadata,
            before.stat.metadata
        );
        for path in [b"/base".as_slice(), b"/alias"] {
            assert_eq!(
                block_on(read_fuse_file(lower.as_ref(), path, &Default::default())).unwrap(),
                b"LOWER\n"
            );
        }
        lower.forget(before.ino, 1).unwrap();
    }
}

#[test]
fn overlay_link_counts_match_native_shell_unlink_and_name_reuse() {
    for in_upper in [false, true] {
        for (removed, survivor) in [("base", "alias"), ("alias", "base")] {
            for after in [
                String::new(),
                format!("rm -f {removed} && "),
                format!("printf NEW >{removed} && "),
            ] {
                let lower = Arc::new(MemoryVfs::new().fuse());
                let upper = Arc::new(MemoryVfs::new().fuse());
                pair(if in_upper {
                    upper.as_ref()
                } else {
                    lower.as_ref()
                });
                let fs = Arc::new(OverlayFuse::new(lower.clone(), upper).unwrap());
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let script = format!(
                    "stat -c %h base alias && rm {removed} && {after}stat -c %h {survivor} && cat {survivor}"
                );
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
                assert_eq!(result.stderr, "");
                assert_eq!(
                    result.stdout, "2\n2\n1\nLOWER\n",
                    "{script}, upper={in_upper}"
                );
                let entry = fs
                    .lookup(fs.root(), survivor.as_bytes(), &Default::default())
                    .unwrap();
                assert_eq!(entry.stat.metadata.nlink, Some(1));
                fs.forget(entry.ino, 1).unwrap();
                drop(shell);
                block_on(fs.destroy()).unwrap();
                if !in_upper {
                    for name in [b"base".as_slice(), b"alias"] {
                        let entry = lower
                            .lookup(lower.root(), name, &Default::default())
                            .unwrap();
                        assert_eq!(entry.stat.metadata.nlink, Some(2));
                        lower.forget(entry.ino, 1).unwrap();
                    }
                }
            }
        }
    }
}

#[test]
fn overlay_lower_links_reconcile_current_whiteout_bindings_and_hidden_parents() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    pair(lower.as_ref());
    let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
    block_on(fs.unlink(fs.root(), b"base", &Default::default())).unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    block_on(lower.rename(
        lower.root(),
        b"base",
        lower.root(),
        b"moved",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(2)
    );
    block_on(write_fuse_file(
        lower.as_ref(),
        b"/base",
        b"unrelated",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(2)
    );
    block_on(lower.unlink(lower.root(), b"base", &Default::default())).unwrap();
    block_on(lower.rename(
        lower.root(),
        b"moved",
        lower.root(),
        b"base",
        &Default::default(),
    ))
    .unwrap();
    let lower_dir =
        block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    fs.forget(dir.ino, 1).unwrap();
    let lower_alias = lower
        .lookup(lower.root(), b"alias", &Default::default())
        .unwrap();
    let hidden = block_on(lower.link(
        lower_alias.ino,
        lower_dir.entry.ino,
        b"hidden",
        &Default::default(),
    ))
    .unwrap();
    lower.forget(hidden.ino, 1).unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    let replacement_dir =
        block_on(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    fs.forget(replacement_dir.entry.ino, 1).unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    lower.forget(lower_alias.ino, 1).unwrap();
    lower.forget(lower_dir.entry.ino, 1).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_lower_links_survive_collapsed_whiteouts_without_following_symlinks() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    pair(lower.as_ref());
    let lower_dir =
        block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    block_on(lower.rename(
        lower.root(),
        b"base",
        lower_dir.entry.ino,
        b"child",
        &Default::default(),
    ))
    .unwrap();
    let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    block_on(fs.unlink(dir.ino, b"child", &Default::default())).unwrap();
    block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    fs.forget(dir.ino, 1).unwrap();
    let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
    assert_eq!(alias.stat.metadata.nlink, Some(1));
    block_on(lower.rename(
        lower_dir.entry.ino,
        b"child",
        lower.root(),
        b"moved",
        &Default::default(),
    ))
    .unwrap();
    let link = block_on(lower.symlink(
        lower_dir.entry.ino,
        b"child",
        b"/alias",
        &Default::default(),
    ))
    .unwrap();
    lower.forget(link.ino, 1).unwrap();
    assert_eq!(
        fs.getattr(alias.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(2)
    );
    lower.forget(lower_dir.entry.ino, 1).unwrap();
    fs.forget(alias.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_lower_link_metadata_does_not_require_reading_hidden_directories() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    pair(lower.as_ref());
    let dir =
        block_on(lower.mkdir(lower.root(), b"hidden", Some(0o300), &Default::default())).unwrap();
    let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    block_on(fs.rmdir(fs.root(), b"hidden", &Default::default())).unwrap();
    let base = lower
        .lookup(lower.root(), b"base", &Default::default())
        .unwrap();
    let hidden =
        block_on(lower.link(base.ino, dir.entry.ino, b"link", &Default::default())).unwrap();
    lower.forget(hidden.ino, 1).unwrap();
    lower.forget(base.ino, 1).unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
    assert_eq!(alias.stat.metadata.nlink, Some(2));
    fs.forget(alias.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}
