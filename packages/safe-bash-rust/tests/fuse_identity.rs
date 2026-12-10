#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{CancellationToken, MemoryVfs};
use std::sync::Arc;

fn seed(fs: &dyn FuseFileSystem) {
    for path in [b"/file" as &[u8], b"/other"] {
        block_on(write_fuse_file(fs, path, b"same", &Default::default())).unwrap();
    }
    block_on(link_fuse_path(
        fs,
        b"/file",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
}

#[test]
fn memory_compares_live_inodes_and_rejects_retired_or_foreign_tokens() {
    let fs = MemoryVfs::new().fuse();
    seed(&fs);
    let mut file = resolve_fuse_path(&fs, b"/file", &Default::default()).unwrap();
    let mut alias = resolve_fuse_path(&fs, b"/alias", &Default::default()).unwrap();
    let mut other = resolve_fuse_path(&fs, b"/other", &Default::default()).unwrap();
    assert_eq!(
        fs.same_inode(file.entry.ino, alias.entry.ino, &Default::default())
            .unwrap(),
        Some(true)
    );
    assert_eq!(
        fs.same_inode(file.entry.ino, other.entry.ino, &Default::default())
            .unwrap(),
        Some(false)
    );
    let cancel = CancellationToken::default();
    cancel.cancel();
    assert!(
        fs.same_inode(
            file.entry.ino,
            file.entry.ino,
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let foreign = MemoryVfs::new().fuse();
    assert!(
        fs.same_inode(file.entry.ino, foreign.root(), &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    block_on(remove_fuse_path(&fs, b"/file", &Default::default())).unwrap();
    assert_eq!(
        fs.same_inode(file.entry.ino, alias.entry.ino, &Default::default())
            .unwrap(),
        Some(true)
    );
    file.forget().unwrap();
    alias.forget().unwrap();
    assert!(
        fs.same_inode(file.entry.ino, file.entry.ino, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    other.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    assert!(
        fs.same_inode(fs.root(), fs.root(), &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    block_on(foreign.destroy()).unwrap();
}

#[test]
fn mount_compares_aliases_across_separate_views_and_distinct_storage() {
    let storage = MemoryVfs::new();
    let first = Arc::new(storage.fuse());
    let second = Arc::new(storage.fuse());
    let separate = Arc::new(MemoryVfs::new().fuse());
    seed(first.as_ref());
    seed(separate.as_ref());
    let root = Arc::new(MemoryVfs::new().fuse());
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: root.clone(),
            read_only: false,
        },
        FuseMount {
            path: "/first".into(),
            core: first.clone(),
            read_only: false,
        },
        FuseMount {
            path: "/second".into(),
            core: second.clone(),
            read_only: true,
        },
        FuseMount {
            path: "/separate".into(),
            core: separate.clone(),
            read_only: false,
        },
    ])
    .unwrap();
    let mut file = resolve_fuse_path(&fs, b"/first/file", &Default::default()).unwrap();
    let mut alias = resolve_fuse_path(&fs, b"/second/alias", &Default::default()).unwrap();
    let mut other = resolve_fuse_path(&fs, b"/separate/file", &Default::default()).unwrap();
    assert_ne!(file.entry.ino, alias.entry.ino);
    assert_eq!(
        fs.same_inode(file.entry.ino, alias.entry.ino, &Default::default())
            .unwrap(),
        Some(true)
    );
    assert_eq!(
        fs.same_inode(file.entry.ino, other.entry.ino, &Default::default())
            .unwrap(),
        Some(false)
    );
    assert_eq!(
        fs.same_inode(fs.root(), file.entry.ino, &Default::default())
            .unwrap(),
        Some(false)
    );
    assert_eq!(
        fs.same_inode(fs.root(), fs.root(), &Default::default())
            .unwrap(),
        Some(true)
    );
    file.forget().unwrap();
    alias.forget().unwrap();
    other.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    for core in [root, first, second, separate] {
        block_on(core.destroy()).unwrap();
    }
}

#[test]
fn overlay_identity_tracks_copy_up_without_reusing_the_lower_identity() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    block_on(write_fuse_file(
        lower.as_ref(),
        b"/file",
        b"same",
        &Default::default(),
    ))
    .unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let mut visible = resolve_fuse_path(&fs, b"/file", &Default::default()).unwrap();
    let mut backing = resolve_fuse_path(lower.as_ref(), b"/file", &Default::default()).unwrap();
    assert_eq!(
        compare_fuse_inodes(
            &fs,
            visible.entry.ino,
            lower.as_ref(),
            backing.entry.ino,
            &Default::default()
        )
        .unwrap(),
        Some(true)
    );
    block_on(write_fuse_file(&fs, b"/file", b"edit", &Default::default())).unwrap();
    assert_eq!(
        compare_fuse_inodes(
            &fs,
            visible.entry.ino,
            lower.as_ref(),
            backing.entry.ino,
            &Default::default()
        )
        .unwrap(),
        Some(false)
    );
    let mut copied = resolve_fuse_path(upper.as_ref(), b"/file", &Default::default()).unwrap();
    assert_eq!(
        compare_fuse_inodes(
            &fs,
            visible.entry.ino,
            upper.as_ref(),
            copied.entry.ino,
            &Default::default()
        )
        .unwrap(),
        Some(true)
    );
    visible.forget().unwrap();
    backing.forget().unwrap();
    copied.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn real_views_compare_retained_hardlinks_and_replacement_inodes() {
    use safe_bash_rust::vfs::real::RealFuse;
    let directory = std::env::current_dir()
        .unwrap()
        .join("out/fuse-identity-tests")
        .join(format!("{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let result = || {
        std::fs::write(directory.join("file"), b"same").unwrap();
        std::fs::hard_link(directory.join("file"), directory.join("alias")).unwrap();
        let first = RealFuse::open(&directory, &Default::default()).unwrap();
        let second = RealFuse::open(&directory, &Default::default()).unwrap();
        let mut file = resolve_fuse_path(&first, b"/file", &Default::default()).unwrap();
        let mut alias = resolve_fuse_path(&second, b"/alias", &Default::default()).unwrap();
        assert_eq!(
            compare_fuse_inodes(
                &first,
                file.entry.ino,
                &second,
                alias.entry.ino,
                &Default::default()
            )
            .unwrap(),
            Some(true)
        );
        std::fs::remove_file(directory.join("file")).unwrap();
        std::fs::write(directory.join("file"), b"same").unwrap();
        let mut replaced = resolve_fuse_path(&second, b"/file", &Default::default()).unwrap();
        assert_eq!(
            compare_fuse_inodes(
                &first,
                file.entry.ino,
                &second,
                replaced.entry.ino,
                &Default::default()
            )
            .unwrap(),
            Some(false)
        );
        assert_eq!(
            compare_fuse_inodes(
                &first,
                file.entry.ino,
                &second,
                alias.entry.ino,
                &Default::default()
            )
            .unwrap(),
            Some(true)
        );
        file.forget().unwrap();
        alias.forget().unwrap();
        replaced.forget().unwrap();
        block_on(first.destroy()).unwrap();
        block_on(second.destroy()).unwrap();
    };
    let outcome = std::panic::catch_unwind(result);
    std::fs::remove_dir_all(&directory).unwrap();
    if let Err(error) = outcome {
        std::panic::resume_unwind(error);
    }
}

// A host can publish matching display metadata without supplying a private
// storage proof. Those values must never establish inode equality.
struct Unqualified(Arc<dyn FuseFileSystem>);
impl FuseFileSystem for Unqualified {
    fn root(&self) -> FuseInode {
        self.0.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.0.destroy()
    }
    fn lookup(&self, p: FuseInode, n: &[u8], o: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        let mut entry = self.0.lookup(p, n, o)?;
        entry.stat = self.getattr(entry.ino, None, &safe_bash_rust::vfs::fuse::FuseGetattrOptions { operation: o.clone(), expected: None })?;
        Ok(entry)
    }
    fn forget(&self, i: FuseInode, n: u64) -> Result<(), String> {
        self.0.forget(i, n)
    }
    fn access(&self, i: FuseInode, m: u32, o: &FuseAccessOptions<'_>) -> Result<(), String> {
        self.0.access(i, m, o)
    }
    fn getattr(
        &self,
        i: FuseInode,
        h: Option<FuseFileHandle>,
        o: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut stat = self.0.getattr(i, h, o)?;
        stat.metadata.identity = Some(safe_bash_rust::vfs::EntryIdentity::Unix(1, 1));
        Ok(stat)
    }
    fn open<'a>(
        &'a self,
        i: FuseInode,
        op: &'a FuseOpenOptions,
        o: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.0.open(i, op, o)
    }
    fn file_info(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        self.0.file_info(i, h, o)
    }
    fn seek_end(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        self.0.seek_end(i, h, o)
    }
    fn probe_read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        self.0.probe_read(i, h, o)
    }
    fn read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        at: u64,
        n: usize,
        o: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.0.read(i, h, at, n, o)
    }
    fn write(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        at: u64,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        self.0.write(i, h, at, b, o)
    }
    fn append(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        self.0.append(i, h, b, o)
    }
    fn release(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.0.release(i, h, o)
    }
    fn readlink(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.0.readlink(i, o)
    }
    fn opendir(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> {
        self.0.opendir(i, o)
    }
    fn readdir(
        &self,
        i: FuseInode,
        h: FuseDirectoryHandle,
        at: u64,
        n: usize,
        o: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        self.0.readdir(i, h, at, n, o)
    }
    fn releasedir(&self, i: FuseInode, h: FuseDirectoryHandle) -> Result<(), String> {
        self.0.releasedir(i, h)
    }
}

#[test]
fn unqualified_metadata_does_not_prove_storage_identity() {
    let storage = Arc::new(MemoryVfs::new().fuse());
    seed(storage.as_ref());
    let fs = Arc::new(Unqualified(storage.clone()));
    let mut file = resolve_fuse_path(fs.as_ref(), b"/file", &Default::default()).unwrap();
    let mut other = resolve_fuse_path(fs.as_ref(), b"/other", &Default::default()).unwrap();
    assert_eq!(
        file.entry.stat.metadata.identity,
        other.entry.stat.metadata.identity
    );
    assert_eq!(
        fs.same_inode(file.entry.ino, other.entry.ino, &Default::default())
            .unwrap(),
        None
    );
    assert_eq!(
        fs.same_inode(file.entry.ino, file.entry.ino, &Default::default())
            .unwrap(),
        Some(true)
    );
    assert_eq!(
        compare_fuse_inodes(
            fs.as_ref(),
            file.entry.ino,
            storage.as_ref(),
            file.entry.ino,
            &Default::default()
        )
        .unwrap(),
        None
    );
    let mounted = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: fs.clone(),
        read_only: false,
    }])
    .unwrap();
    let mut a = resolve_fuse_path(&mounted, b"/file", &Default::default()).unwrap();
    let mut b = resolve_fuse_path(&mounted, b"/other", &Default::default()).unwrap();
    assert_eq!(
        mounted
            .same_inode(a.entry.ino, b.entry.ino, &Default::default())
            .unwrap(),
        None
    );
    a.forget().unwrap();
    b.forget().unwrap();
    block_on(mounted.destroy()).unwrap();
    file.forget().unwrap();
    other.forget().unwrap();
    block_on(storage.destroy()).unwrap();
}
