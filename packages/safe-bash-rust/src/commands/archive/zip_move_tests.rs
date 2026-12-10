use super::*;
use crate::vfs::{MemoryVfs, memory::MemoryFuse};
use std::sync::atomic::{AtomicBool, Ordering};

// Model providers whose only generation evidence is the opaque FuseRevision.
struct OpaqueRemovalFs {
    inner: MemoryFuse,
    race_parent: AtomicBool,
}
macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}
impl FuseFileSystem for OpaqueRemovalFs {
    delegate! {
        root() -> FuseInode;
        destroy() -> FuseFuture<'_, ()>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
        observe(condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String>;
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut entry = self.inner.lookup(parent, name, options)?;
        entry.stat.metadata.revision = None;
        Ok(entry)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut stat = self.inner.getattr(ino, fh, options)?;
        stat.metadata.revision = None;
        Ok(stat)
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            if self.race_parent.swap(false, Ordering::SeqCst) {
                self.inner
                    .setattr(
                        parent,
                        &FuseAttributes {
                            mode: Some(0o700),
                            ..Default::default()
                        },
                        None,
                        &Default::default(),
                    )
                    .await?;
            }
            self.inner.unlink(parent, name, options).await
        })
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.rmdir(parent, name, options)
    }
}

fn planned<'a>(fs: &'a dyn FuseFileSystem, budget: &ExecutionBudget, path: &str) -> ZipMove<'a> {
    let receipt = extraction_target(fs, budget, path).unwrap();
    ZipMove {
        path: path.into(),
        source: path.into(),
        directory: receipt.entry.as_ref().unwrap().stat.metadata.kind
            == crate::vfs::VfsEntryKind::Directory,
        receipt,
    }
}

#[test]
fn zip_move_uses_opaque_source_revision_without_numeric_metadata() {
    for changed in [false, true] {
        let storage = MemoryVfs::new();
        let fs = OpaqueRemovalFs {
            inner: storage.fuse(),
            race_parent: AtomicBool::new(false),
        };
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/file",
            b"archived",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let source = planned(&fs, &budget, "/file");
        assert!(
            source
                .receipt
                .entry
                .as_ref()
                .unwrap()
                .stat
                .metadata
                .revision
                .is_none()
        );
        if changed {
            run_fuse_future(write_fuse_file(
                &fs.inner,
                b"/file",
                b"changed",
                &Default::default(),
            ))
            .unwrap();
        }
        let mut warnings = String::new();
        remove_zip_sources(&fs, &budget, vec![source], false, &mut warnings).unwrap();
        if changed {
            assert_eq!(
                collect_operand(&fs.inner, &budget, "/file").unwrap(),
                b"changed"
            );
            assert_eq!(warnings, "\tzip warning: error deleting /file\n");
        } else {
            assert!(
                fs.inner
                    .lookup(fs.root(), b"file", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
            assert!(warnings.is_empty());
        }
    }
}

#[test]
fn zip_move_chains_only_acknowledged_directory_and_hardlink_removals() {
    let storage = MemoryVfs::new();
    let fs = OpaqueRemovalFs {
        inner: storage.fuse(),
        race_parent: AtomicBool::new(false),
    };
    run_fuse_future(mkdir_fuse_path(
        &fs.inner,
        b"/tree/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.inner,
        b"/tree/sub/a",
        b"archived",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &fs.inner,
        b"/tree/sub/a",
        b"/tree/sub/b",
        false,
        &Default::default(),
    ))
    .unwrap();
    let budget = ExecutionBudget::default();
    let moves = ["/tree", "/tree/sub", "/tree/sub/a", "/tree/sub/b"]
        .into_iter()
        .map(|path| planned(&fs, &budget, path))
        .collect();
    let mut warnings = String::new();
    remove_zip_sources(&fs, &budget, moves, false, &mut warnings).unwrap();
    assert!(warnings.is_empty(), "{warnings}");
    assert!(
        fs.inner
            .lookup(fs.root(), b"tree", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

#[test]
fn zip_move_parent_guard_rejects_changes_before_and_during_child_removal() {
    for during_removal in [false, true] {
        let storage = MemoryVfs::new();
        let fs = OpaqueRemovalFs {
            inner: storage.fuse(),
            race_parent: AtomicBool::new(during_removal),
        };
        run_fuse_future(mkdir_fuse_path(&fs.inner, b"/tree", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/tree/file",
            b"archived",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let moves: Vec<_> = ["/tree", "/tree/file"]
            .into_iter()
            .map(|path| planned(&fs, &budget, path))
            .collect();
        if !during_removal {
            run_fuse_future(fs.inner.setattr(
                moves[0].receipt.entry.as_ref().unwrap().ino,
                &FuseAttributes {
                    mode: Some(0o700),
                    ..Default::default()
                },
                None,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut warnings = String::new();
        remove_zip_sources(&fs, &budget, moves, false, &mut warnings).unwrap();
        assert_eq!(
            collect_operand(&fs.inner, &budget, "/tree/file").unwrap(),
            b"archived"
        );
        assert_eq!(warnings, "\tzip warning: error deleting /tree/file\n");
    }
}

#[test]
fn zip_move_does_not_rebase_differing_hardlink_source_generations() {
    let storage = MemoryVfs::new();
    let fs = OpaqueRemovalFs {
        inner: storage.fuse(),
        race_parent: AtomicBool::new(false),
    };
    run_fuse_future(write_fuse_file(
        &fs.inner,
        b"/a",
        b"archived",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &fs.inner,
        b"/a",
        b"/b",
        false,
        &Default::default(),
    ))
    .unwrap();
    let budget = ExecutionBudget::default();
    let first = planned(&fs, &budget, "/a");
    run_fuse_future(write_fuse_file(
        &fs.inner,
        b"/a",
        b"changed",
        &Default::default(),
    ))
    .unwrap();
    let second = planned(&fs, &budget, "/b");
    let mut warnings = String::new();
    remove_zip_sources(&fs, &budget, vec![second, first], false, &mut warnings).unwrap();
    assert_eq!(
        collect_operand(&fs.inner, &budget, "/a").unwrap(),
        b"changed"
    );
    assert_eq!(
        collect_operand(&fs.inner, &budget, "/b").unwrap(),
        b"changed"
    );
    assert_eq!(
        warnings,
        "\tzip warning: error deleting /b\n\tzip warning: error deleting /a\n"
    );
}
