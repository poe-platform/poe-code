use safe_bash_rust::CancellationToken;
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::{MemoryVfs, VfsEntryKind};
use std::sync::{
    Mutex,
    atomic::{AtomicUsize, Ordering},
};

struct DirectoryFs {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    pages: Mutex<Vec<FuseDirectoryPage>>,
    requests: Mutex<Vec<(u64, usize)>>,
    releases: AtomicUsize,
    forgets: AtomicUsize,
    fail_release: bool,
    fail_read: bool,
    cancel_read: Option<CancellationToken>,
}
impl DirectoryFs {
    fn new(storage: &MemoryVfs, pages: Vec<FuseDirectoryPage>) -> Self {
        Self {
            inner: storage.fuse(),
            pages: Mutex::new(pages),
            requests: Mutex::new(Vec::new()),
            releases: 0.into(),
            forgets: 0.into(),
            fail_release: false,
            fail_read: false,
            cancel_read: None,
        }
    }
}
macro_rules! unexpected {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { let _ = ($($arg,)*); panic!("unexpected {}", stringify!($name)); }
    )*};
}
impl FuseFileSystem for DirectoryFs {
    fn open<'a>(
        &'a self,
        _ino: FuseInode,
        _open: &'a FuseOpenOptions,
        _options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move { panic!("unexpected open") })
    }

    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn lookup(
        &self,
        ino: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        self.inner.lookup(ino, name, options)
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.inner.access(ino, mask, options)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        self.inner.getattr(ino, fh, options)
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.forgets.fetch_add(1, Ordering::Relaxed);
        self.inner.forget(ino, count)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        self.inner.opendir(ino, options)
    }
    fn readdir(
        &self,
        _: FuseInode,
        _: FuseDirectoryHandle,
        offset: u64,
        maximum: usize,
        _: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        self.requests.lock().unwrap().push((offset, maximum));
        if let Some(token) = &self.cancel_read {
            token.cancel();
        }
        if self.fail_read {
            return Err("EIO: read failed".into());
        }
        Ok(self.pages.lock().unwrap().remove(0))
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.releases.fetch_add(1, Ordering::Relaxed);
        self.inner.releasedir(ino, dh)?;
        if self.fail_release {
            return Err("EIO: release failed".into());
        }
        Ok(())
    }
    unexpected! {
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
    }
}
fn page(names: &[(&[u8], u64)], eof: bool) -> FuseDirectoryPage {
    FuseDirectoryPage {
        entries: names
            .iter()
            .map(|(name, cookie)| FuseDirectoryEntry {
                name: name.to_vec(),
                kind: VfsEntryKind::File,
                cookie: *cookie,
            })
            .collect(),
        eof,
    }
}
fn storage() -> MemoryVfs {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    storage
}
#[test]
fn directory_reads_are_incremental_and_retain_opened_authority() {
    let storage = storage();
    for i in 0..140 {
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = &format!("/dir/{i:03}");
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"",
                &Default::default(),
            )
            .await
        })
        .unwrap();
    }
    let fs = storage.fuse();
    let mut entries = iterate_fuse_directory(&fs, b"/dir", &Default::default()).unwrap();
    assert_eq!(entries.next().unwrap().unwrap().name, b"000");
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/foreign";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let rest = entries.collect::<Result<Vec<_>, _>>().unwrap();
    assert_eq!(rest.len(), 139);
    assert_eq!(rest.last().unwrap().name, b"139");
}
#[test]
fn pages_use_opaque_cookies_and_do_not_prefetch() {
    let storage = storage();
    let fs = DirectoryFs::new(
        &storage,
        vec![
            page(&[(b"a", u64::MAX), (b"b", 2)], false),
            page(&[(b"c", 1)], true),
        ],
    );
    let mut entries = iterate_fuse_directory(&fs, b"/dir", &Default::default()).unwrap();
    assert!(fs.requests.lock().unwrap().is_empty());
    assert_eq!(entries.next().unwrap().unwrap().name, b"a");
    assert_eq!(entries.next().unwrap().unwrap().name, b"b");
    assert_eq!(fs.requests.lock().unwrap().len(), 1);
    assert_eq!(entries.next().unwrap().unwrap().name, b"c");
    assert!(entries.next().is_none());
    assert_eq!(*fs.requests.lock().unwrap(), [(0, 128), (2, 128)]);
    assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
    assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
}
#[test]
fn directory_caps_probe_one_extra_entry_and_count_raw_name_bytes() {
    let storage = storage();
    for (max_entries, max_bytes, expected) in [
        (Some(1), None, "EFBIG:"),
        (None, Some(1), "EFBIG:"),
        (Some(2), Some(2), "ok"),
    ] {
        let fs = DirectoryFs::new(&storage, vec![page(&[(b"a", 1), (&[0xff], 2)], true)]);
        let result = read_fuse_directory(
            &fs,
            b"/dir",
            &FuseReadDirectoryOptions {
                max_entries,
                max_bytes,
                ..Default::default()
            },
        );
        if expected == "ok" {
            assert_eq!(result.unwrap().len(), 2);
        } else {
            assert!(result.unwrap_err().starts_with(expected));
        }
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
    }
    let fs = DirectoryFs::new(&storage, vec![page(&[], true)]);
    assert!(
        read_fuse_directory(
            &fs,
            b"/dir",
            &FuseReadDirectoryOptions {
                max_entries: Some(0),
                ..Default::default()
            }
        )
        .unwrap()
        .is_empty()
    );
    assert_eq!(*fs.requests.lock().unwrap(), [(0, 1)]);
}
#[test]
fn malformed_pages_and_cookie_cycles_fail_without_leaking() {
    let storage = storage();
    let invalid = [b"".as_slice(), b".", b"..", b"a/b", b"a\0"];
    let mut cases: Vec<Vec<FuseDirectoryPage>> = invalid
        .iter()
        .map(|name| vec![page(&[(name, 1)], true)])
        .collect();
    cases.push(vec![page(&[(b"a", 0)], true)]);
    cases.push(vec![page(&[], false)]);
    cases.push(vec![page(&[(b"a", 1), (b"b", 1)], true)]);
    cases.push(vec![page(
        &[(b"a", 1), (b"b", 2), (b"c", 1), (b"d", 2)],
        true,
    )]);
    cases.push(vec![page(&vec![(b"a".as_slice(), 1); 129], true)]);
    for pages in cases {
        let fs = DirectoryFs::new(&storage, pages);
        assert!(
            read_fuse_directory(&fs, b"/dir", &Default::default())
                .unwrap_err()
                .starts_with("EIO:")
        );
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
    }
}
#[test]
fn exhausted_directory_finishes_before_late_cancellation() {
    let storage = storage();
    for (eof, count) in [(true, 1), (false, 1), (true, 2)] {
        let names: &[(&[u8], u64)] = &[(b"a", 1), (b"b", 2)];
        let fs = DirectoryFs::new(&storage, vec![page(&names[..count], eof)]);
        let cancel = CancellationToken::new();
        let options = FuseReadDirectoryOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let mut entries = iterate_fuse_directory(&fs, b"/dir", &options).unwrap();
        assert_eq!(entries.next().unwrap().unwrap().name, b"a");
        cancel.cancel();
        if eof && count == 1 {
            assert!(entries.next().is_none());
        } else {
            assert!(entries.next().unwrap().unwrap_err().starts_with("ECANCELED:"));
        }
        assert!(entries.next().is_none());
        assert_eq!(fs.requests.lock().unwrap().len(), 1);
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
    }
}

#[test]
fn cancellation_close_drop_and_errors_retire_both_acquisitions() {
    let storage = storage();
    let fs = DirectoryFs::new(&storage, vec![page(&[(b"a", 1)], false)]);
    let mut entries = iterate_fuse_directory(&fs, b"/dir", &Default::default()).unwrap();
    entries.next().unwrap().unwrap();
    drop(entries);
    assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
    assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
    let cancel = CancellationToken::new();
    let mut fs = DirectoryFs::new(&storage, vec![page(&[(b"a", 1)], true)]);
    fs.cancel_read = Some(cancel.clone());
    let options = FuseReadDirectoryOptions {
        resolution: ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(
        read_fuse_directory(&fs, b"/dir", &options)
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
    assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
    let mut fs = DirectoryFs::new(&storage, Vec::new());
    fs.fail_release = true;
    fs.fail_read = true;
    let error = read_fuse_directory(&fs, b"/dir", &Default::default()).unwrap_err();
    assert!(error.starts_with("EIO: read failed"));
    assert!(error.contains("release failed"));
    assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
}
