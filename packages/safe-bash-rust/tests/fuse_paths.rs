use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::{FuseFileSystem, FuseOptions};
use safe_bash_rust::vfs::fuse_runtime::{ResolveFusePathOptions, resolve_fuse_path};

#[test]
fn shared_path_resolution_fixtures() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/file";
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
            b"payload",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"sub",
        b"/dir/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/dir/file",
        b"/absolute",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/dir/absolute",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"loop",
        b"/loop",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let directory = fs
        .lookup(fs.root(), b"dir", &FuseOptions::default())
        .unwrap();
    for fixture in include_str!("fixtures/fuse-paths.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let options = ResolveFusePathOptions {
            follow_final: fields[1] != "nofollow",
            root: (fields[2] == "1").then_some(directory.ino),
            ..Default::default()
        };
        match resolve_fuse_path(&fs, fields[0].as_bytes(), &options) {
            Ok(mut path) => {
                assert_eq!(path.canonical_path, fields[3].as_bytes(), "{fixture}");
                path.forget().unwrap();
                path.forget().unwrap();
            }
            Err(error) => assert_eq!(
                error.split(':').next().unwrap(),
                fields[3],
                "{fixture}: {error}"
            ),
        }
    }
    fs.forget(directory.ino, 1).unwrap();
}

#[test]
fn resolved_paths_own_all_lookup_references_and_keep_original_authority() {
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/file";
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
            b"old",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = storage.fuse();
    let mut path = resolve_fuse_path(&fs, b"/dir/file", &Default::default()).unwrap();
    let ino = path.entry.ino;
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/moved/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/file";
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
            b"replacement",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert_eq!(
        fs.getattr(ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert_eq!(path.ancestors.len(), 2);
    assert_eq!(path.ancestors[1].ino, ino);
    path.forget().unwrap();
    assert!(
        fs.getattr(ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

use safe_bash_rust::CancellationToken;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::memory::MemoryFuse;
use std::collections::HashSet;
use std::sync::Mutex;

struct ObservedFs {
    inner: MemoryFuse,
    boundary: Option<FuseInode>,
    domain: Mutex<HashSet<FuseInode>>,
    acquired: Mutex<Vec<FuseInode>>,
    forgotten: Mutex<Vec<FuseInode>>,
    cancel_on_lookup: Option<CancellationToken>,
    cancel_on_error: Option<CancellationToken>,
    fail_cleanup: bool,
    failure_override: Option<&'static str>,
    limits: Option<FusePathLimits>,
}

impl ObservedFs {
    fn new(storage: &MemoryVfs) -> Self {
        Self {
            inner: storage.fuse(),
            boundary: None,
            domain: Mutex::new(HashSet::new()),
            acquired: Mutex::new(Vec::new()),
            forgotten: Mutex::new(Vec::new()),
            cancel_on_lookup: None,
            cancel_on_error: None,
            fail_cleanup: false,
            failure_override: None,
            limits: None,
        }
    }
    fn assert_retired(&self) {
        let acquired = self.acquired.lock().unwrap();
        let forgotten = self.forgotten.lock().unwrap();
        assert_eq!(
            acquired.iter().rev().copied().collect::<Vec<_>>(),
            *forgotten
        );
        for ino in acquired.iter() {
            assert!(
                self.inner
                    .getattr(*ino, None, &Default::default())
                    .unwrap_err()
                    .starts_with("EBADF:")
            );
        }
    }
}

// The resolver must never acquire file/directory handles or perform payload IO.
macro_rules! unexpected {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret {
            let _ = ($($arg,)*);
            panic!("unexpected resolver operation: {}", stringify!($name));
        }
    )*};
}

impl FuseFileSystem for ObservedFs {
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
    fn path_limits(&self) -> Option<FusePathLimits> {
        self.limits
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut entry = match self.inner.lookup(parent, name, options) {
            Ok(entry) => entry,
            Err(error) => {
                if let Some(cancel) = &self.cancel_on_error {
                    cancel.cancel();
                }
                return Err(self.failure_override.map(str::to_owned).unwrap_or(error));
            }
        };
        self.acquired.lock().unwrap().push(entry.ino);
        let mut domain = self.domain.lock().unwrap();
        if Some(entry.ino) == self.boundary || domain.contains(&parent) {
            domain.insert(entry.ino);
            if name != b"foreign" {
                entry.boundary = self.boundary;
            }
        }
        if let Some(cancel) = &self.cancel_on_lookup {
            cancel.cancel();
        }
        Ok(entry)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.forgotten.lock().unwrap().push(ino);
        self.inner.forget(ino, count)?;
        if self.fail_cleanup {
            return Err("EIO: injected cleanup failure".into());
        }
        Ok(())
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.inner.access(ino, mask, options)
            .map_err(|error| self.failure_override.map(str::to_owned).unwrap_or(error))
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        self.inner.getattr(ino, fh, options).inspect_err(|_| {
            if let Some(cancel) = &self.cancel_on_error {
                cancel.cancel();
            }
        })
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    unexpected! {
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn symlink_domain_confines_absolute_links_dotdot_and_the_remaining_suffix() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/sandbox/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"outside",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/sandbox/file";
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
            b"inside",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/sandbox/sub/file";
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
            b"narrow",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/sandbox/foreign";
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
            b"foreign",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/sandbox/absolute",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"../file",
        b"/sandbox/escape",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"sub",
        b"/sandbox/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/sandbox/sub/absolute",
        &Default::default(),
    ))
    .unwrap();
    let mut fs = ObservedFs::new(&storage);
    let sandbox = fs
        .inner
        .lookup(fs.root(), b"sandbox", &FuseOptions::default())
        .unwrap();
    fs.boundary = Some(sandbox.ino);
    fs.domain.lock().unwrap().insert(sandbox.ino);
    let path = resolve_fuse_path(&fs, b"/sandbox/absolute", &Default::default()).unwrap();
    assert_eq!(path.canonical_path, b"/sandbox/file");
    assert_eq!(path.entry.stat.metadata.size, 6);
    drop(path);
    for path in [
        b"/sandbox/escape".as_slice(),
        b"/sandbox/link/../../file",
        b"/sandbox/link/../foreign",
    ] {
        let error = resolve_fuse_path(&fs, path, &Default::default())
            .err()
            .unwrap();
        assert!(error.starts_with("EACCES:"), "{error}");
    }
    let sub = fs
        .lookup(sandbox.ino, b"sub", &FuseOptions::default())
        .unwrap();
    let narrow = resolve_fuse_path(
        &fs,
        b"absolute",
        &ResolveFusePathOptions {
            root: Some(sub.ino),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(narrow.canonical_path, b"/file");
    assert_eq!(narrow.entry.stat.metadata.size, 6);
    drop(narrow);
    fs.inner.forget(sub.ino, 1).unwrap();
    fs.inner.forget(sandbox.ino, 1).unwrap();
}

#[test]
fn failed_and_cancelled_walks_retire_each_lookup_even_when_cleanup_fails() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/a/b",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    for failed_cleanup in [false, true] {
        let mut fs = ObservedFs::new(&storage);
        fs.fail_cleanup = failed_cleanup;
        let error = resolve_fuse_path(&fs, b"/a/b/missing", &Default::default())
            .err()
            .unwrap();
        assert!(error.starts_with("ENOENT:"), "{error}");
        assert_eq!(error.contains("cleanup also failed"), failed_cleanup);
        fs.assert_retired();
    }
    let mut fs = ObservedFs::new(&storage);
    let cancel = CancellationToken::new();
    fs.cancel_on_lookup = Some(cancel.clone());
    let options = ResolveFusePathOptions {
        operation: FuseOptions {
            cancel: Some(&cancel),
            ..Default::default()
        },
        ..Default::default()
    };
    let error = resolve_fuse_path(&fs, b"/a/b", &options).err().unwrap();
    assert!(error.starts_with("ECANCELED:"));
    fs.assert_retired();
}

#[test]
fn drop_retires_references_and_explicit_cleanup_failure_is_not_replayed() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/a/b",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = ObservedFs::new(&storage);
    drop(resolve_fuse_path(&fs, b"/a/b", &Default::default()).unwrap());
    fs.assert_retired();
    let mut fs = ObservedFs::new(&storage);
    fs.fail_cleanup = true;
    let mut path = resolve_fuse_path(&fs, b"/a/b", &Default::default()).unwrap();
    let first = path.forget().unwrap_err();
    assert_eq!(path.forget().unwrap_err(), first);
    drop(path);
    fs.assert_retired();
}

#[test]
fn path_walks_preserve_provider_permission_reasons_and_paths() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/locked/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
    for (path, reason, qualified) in [
        (
            "/locked/sub/f",
            "EACCES: directory search denied",
            "EACCES: provider search denied, lookup '/provider/ancestor'",
        ),
        (
            "/locked/.",
            "EACCES: access denied",
            "EACCES: provider search denied, access '/provider/ancestor'",
        ),
        (
            "/locked/..",
            "EACCES: access denied",
            "EACCES: provider search denied, access '/provider/ancestor'",
        ),
        (
            "/locked/",
            "EACCES: access denied",
            "EACCES: provider search denied, access '/provider/ancestor'",
        ),
    ] {
        for replacement in [None, Some("EACCES: permission denied"), Some(qualified)] {
            for target in [false, true] {
                for fail_cleanup in [false, true] {
                    let mut fs = ObservedFs::new(&storage);
                    fs.failure_override = replacement;
                    fs.fail_cleanup = fail_cleanup;
                    let error = if target {
                        resolve_fuse_publication_target(&fs, path.as_bytes(), &Default::default())
                            .err()
                            .unwrap()
                    } else {
                        resolve_fuse_path(&fs, path.as_bytes(), &Default::default())
                            .err()
                            .unwrap()
                    };
                    let mut expected = replacement.unwrap_or(reason).to_owned();
                    if fail_cleanup {
                        expected.push_str(
                            "; lookup cleanup also failed: EIO: injected cleanup failure",
                        );
                    }
                    assert_eq!(error, expected, "{path}, target={target}");
                    fs.assert_retired();
                }
            }
        }
    }
}

#[test]
fn path_limits_include_symlink_expansions_and_search_checks_include_dotdot() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/a/b",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"a/b",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        FusePathLimits {
            max_symlinks: 40,
            max_path_bytes: 7,
            max_path_components: 100,
        },
        FusePathLimits {
            max_symlinks: 40,
            max_path_bytes: 100,
            max_path_components: 2,
        },
    ] {
        let mut fs = ObservedFs::new(&storage);
        fs.limits = Some(limits);
        let error = resolve_fuse_path(&fs, b"/link", &Default::default())
            .err()
            .unwrap();
        assert!(error.starts_with("ENAMETOOLONG:"));
        fs.assert_retired();
    }
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/a",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let fs = ObservedFs::new(&storage);
    let error = resolve_fuse_path(&fs, b"/a/..", &Default::default())
        .err()
        .unwrap();
    assert!(error.starts_with("EACCES:"));
    fs.assert_retired();
}

#[test]
fn shared_publication_targets_retain_bindings_without_creating_files() {
    use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_publication_target;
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/file";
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
            b"original",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/dir/new",
        b"/alias",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/dir/file",
        b"/absolute",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    for fixture in include_str!("fixtures/fuse-targets.tsv").lines() {
        let fields: Vec<_> = fixture.split('\t').collect();
        let options = ResolveFusePathOptions {
            follow_final: fields[1] != "nofollow",
            ..Default::default()
        };
        match resolve_fuse_publication_target(&fs, fields[0].as_bytes(), &options) {
            Ok(mut target) => {
                assert_eq!(target.name, fields[2].as_bytes(), "{fixture}");
                assert_eq!(target.entry.is_some(), fields[3] == "existing", "{fixture}");
                assert!(
                    fs.getattr(target.parent, None, &Default::default())
                        .is_ok()
                );
                if fields[0] == "/alias" {
                    assert_eq!(target.ancestors.len(), 2);
                }
                target.forget().unwrap();
                target.forget().unwrap();
            }
            Err(error) => assert_eq!(
                error.split(':').next().unwrap(),
                fields[2],
                "{fixture}: {error}"
            ),
        }
    }
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/dir/new",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .unwrap_err()
        .starts_with("ENOENT:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/dir/file",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
}

#[test]
fn dropping_a_walk_after_destroy_does_not_write_process_stderr() {
    if std::env::var_os("FUSE_DROP_PROBE").is_some() {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/a/b",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = storage.fuse();
        let path = resolve_fuse_path(&fs, b"/a/b", &Default::default()).unwrap();
        block_on(fs.destroy()).unwrap();
        drop(path);
        return;
    }
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "dropping_a_walk_after_destroy_does_not_write_process_stderr",
            "--nocapture",
        ])
        .env("FUSE_DROP_PROBE", "1")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn memory_fuse_preserves_its_configured_symlink_hop_limit() {
    let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_symlink_hops: 2,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"file",
        b"/one",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"one",
        b"/two",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"two",
        b"/three",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/three", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap_err()
            .starts_with("ELOOP:")
    );
    assert!(
        resolve_fuse_path(&fs, b"/three", &Default::default())
            .err()
            .unwrap()
            .starts_with("ELOOP:")
    );
    assert!(resolve_fuse_path(&fs, b"/two", &Default::default()).is_ok());
}

#[test]
fn caller_path_limits_intersect_provider_limits_during_expansion() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/a/b",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"a/b",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let options = ResolveFusePathOptions {
        path_limits: Some(FusePathLimits {
            max_path_bytes: 100,
            max_path_components: 2,
            max_symlinks: 40,
        }),
        ..Default::default()
    };
    assert!(
        resolve_fuse_path(&fs, b"/link", &options)
            .err()
            .unwrap()
            .starts_with("ENAMETOOLONG:")
    );
}

#[test]
fn publication_target_failures_preserve_primary_error_and_retire_all_lookups() {
    use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_publication_target;
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    for target_mode in [false, true] {
        let cancel = CancellationToken::new();
        let mut fs = ObservedFs::new(&storage);
        fs.cancel_on_error = Some(cancel.clone());
        fs.fail_cleanup = true;
        let options = ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        };
        let error = if target_mode {
            resolve_fuse_publication_target(&fs, b"/locked/new", &options)
                .err()
                .unwrap()
        } else {
            resolve_fuse_path(&fs, b"/locked/new", &options)
                .err()
                .unwrap()
        };
        assert!(
            error.starts_with(if target_mode { "EACCES:" } else { "ECANCELED:" }),
            "{error}"
        );
        assert!(error.contains("cleanup also failed"));
        fs.assert_retired();
    }
    let cancel = CancellationToken::new();
    let mut fs = ObservedFs::new(&storage);
    fs.cancel_on_lookup = Some(cancel.clone());
    let options = ResolveFusePathOptions {
        operation: FuseOptions {
            cancel: Some(&cancel),
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(
        resolve_fuse_publication_target(&fs, b"/locked/new", &options)
            .err()
            .unwrap()
            .starts_with("ECANCELED:")
    );
    fs.assert_retired();
}

#[test]
fn publication_targets_obey_roots_and_provider_domains_without_acquiring_handles() {
    use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_publication_target;
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/sandbox/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/new",
        b"/sandbox/absolute",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"../new",
        b"/sandbox/escape",
        &Default::default(),
    ))
    .unwrap();
    let mut fs = ObservedFs::new(&storage);
    let sandbox = fs
        .inner
        .lookup(fs.root(), b"sandbox", &FuseOptions::default())
        .unwrap();
    fs.boundary = Some(sandbox.ino);
    fs.domain.lock().unwrap().insert(sandbox.ino);
    let target =
        resolve_fuse_publication_target(&fs, b"/sandbox/absolute", &Default::default()).unwrap();
    assert_eq!(target.parent, sandbox.ino);
    assert_eq!(target.name, b"new");
    assert!(target.entry.is_none());
    drop(target);
    assert!(
        resolve_fuse_publication_target(&fs, b"/sandbox/escape", &Default::default())
            .err()
            .unwrap()
            .starts_with("EACCES:")
    );
    let options = ResolveFusePathOptions {
        root: Some(sandbox.ino),
        ..Default::default()
    };
    let target = resolve_fuse_publication_target(&fs, b"/absolute", &options).unwrap();
    assert_eq!(target.parent, sandbox.ino);
    drop(target);
    assert!(
        resolve_fuse_publication_target(&fs, b"../new", &options)
            .err()
            .unwrap()
            .starts_with("EACCES:")
    );
    fs.inner.forget(sandbox.ino, 1).unwrap();
}

#[test]
fn root_observation_cancellation_has_the_same_precedence_as_lookup_failure() {
    use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_publication_target;
    let storage = MemoryVfs::new();
    for target in [false, true] {
        let cancel = CancellationToken::new();
        let mut fs = ObservedFs::new(&storage);
        fs.cancel_on_error = Some(cancel.clone());
        block_on(fs.destroy()).unwrap();
        let options = ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        };
        let error = if target {
            resolve_fuse_publication_target(&fs, b"/file", &options)
                .err()
                .unwrap()
        } else {
            resolve_fuse_path(&fs, b"/file", &options).err().unwrap()
        };
        assert!(
            error.starts_with(if target { "EBADF:" } else { "ECANCELED:" }),
            "{error}"
        );
    }
}
