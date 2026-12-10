use safe_bash_rust::vfs::dirname_posix_path;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::CancellationToken;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn stream_reads_retained_inode_incrementally_after_replacement() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let mut stream = fuse_async::block_on(read_fuse_file_stream(
        &fs,
        b"/file",
        &FuseReadOptions {
            chunk_size: 3,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(stream.next().unwrap().unwrap(), b"ori");
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"replacement",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(stream.next().unwrap().unwrap(), b"gin");
    assert_eq!(stream.next().unwrap().unwrap(), b"al");
    assert!(stream.next().is_none());
    stream.close().unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"replacement"
    );
}

#[test]
fn bounded_stream_keeps_the_open_size_and_any_shorter_range() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    for (end, expected) in [(None, b"abc".as_slice()), (Some(2), b"ab")] {
        fuse_async::block_on(write_fuse_file(&fs, b"/input", b"abc", &Default::default())).unwrap();
        let mut stream = fuse_async::block_on(read_fuse_file_stream(
            &fs,
            b"/input",
            &FuseReadOptions {
                end_exclusive: end,
                chunk_size: 1,
                ..Default::default()
            },
        ))
        .unwrap();
        fuse_async::block_on(write_fuse_file(
            &fs,
            b"/input",
            b"new bytes",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::Append,
                ..Default::default()
            },
        ))
        .unwrap();
        stream.limit_to_open_size();
        let chunks = stream.collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(chunks.concat(), expected);
    }
    let mut stream = fuse_async::block_on(read_fuse_file_stream(
        &fs,
        b"/dev/zero",
        &FuseReadOptions {
            chunk_size: 2,
            ..Default::default()
        },
    ))
    .unwrap();
    stream.limit_to_open_size();
    assert_eq!(stream.next().unwrap().unwrap(), vec![0, 0]);
    stream.close().unwrap();
}

#[test]
fn explicit_open_owns_handle_and_lookup_until_released() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let mut opened = fuse_async::block_on(open_fuse_file(
        &fs,
        b"/file",
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::ReadWrite,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let ino = opened.path.entry.ino;
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"replacement",
        &Default::default(),
    ))
    .unwrap();
    fs.write(ino, opened.fh, 0, b"new", &Default::default())
        .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/moved",
            &Default::default()
        ))
        .unwrap(),
        b"new"
    );
    opened.release(&Default::default()).unwrap();
    opened.release(&Default::default()).unwrap();
    assert!(
        fs.getattr(ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn bounded_collection_and_device_streams_preserve_existing_semantics() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(read_fuse_file(
            &fs,
            b"/file",
            &FuseReadOptions {
                max_bytes: Some(5),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EFBIG:")
    );
    assert_eq!(
        fuse_async::block_on(read_fuse_file(
            &fs,
            b"/file",
            &FuseReadOptions {
                max_bytes: Some(6),
                ..Default::default()
            }
        ))
        .unwrap(),
        b"abcdef"
    );
    assert_eq!(
        fuse_async::block_on(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start: 1,
                end_exclusive: Some(4),
                chunk_size: 2,
                ..Default::default()
            }
        ))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap(),
        vec![b"bc".to_vec(), b"d".to_vec()]
    );
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/dev/zero", &Default::default()))
            .unwrap_err()
            .starts_with("EFBIG:")
    );
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/dev/null", &Default::default()))
            .unwrap()
            .is_empty()
    );
    let mut stream = fuse_async::block_on(read_fuse_file_stream(
        &fs,
        b"/dev/zero",
        &FuseReadOptions {
            chunk_size: 3,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(stream.next().unwrap().unwrap(), vec![0; 3]);
    assert_eq!(stream.next().unwrap().unwrap(), vec![0; 3]);
    stream.close().unwrap();
    assert!(stream.next().is_none());
}

#[test]
fn cancellation_and_early_drop_retire_stream_acquisitions() {
    let storage = MemoryVfs::new();
    storage.set_max_total_bytes(6);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let token = CancellationToken::new();
    let options = FuseReadOptions {
        resolution: ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&token),
                ..Default::default()
            },
            ..Default::default()
        },
        chunk_size: 2,
        ..Default::default()
    };
    let mut stream = fuse_async::block_on(read_fuse_file_stream(&fs, b"/file", &options)).unwrap();
    assert_eq!(stream.next().unwrap().unwrap(), b"ab");
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/reuse",
            b"123456",
            &Default::default()
        ))
        .is_err()
    );
    token.cancel();
    assert!(
        stream
            .next()
            .unwrap()
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    assert!(stream.next().is_none());
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/reuse",
        b"123456",
        &Default::default(),
    ))
    .unwrap();
    let mut stream =
        fuse_async::block_on(read_fuse_file_stream(&fs, b"/reuse", &Default::default())).unwrap();
    stream.next().unwrap().unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/reuse",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    drop(stream);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/again",
        b"123456",
        &Default::default(),
    ))
    .unwrap();
}

struct IoFs {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    info: FuseFileInfo,
    reads: std::sync::atomic::AtomicUsize,
    releases: std::sync::atomic::AtomicUsize,
    forgets: std::sync::atomic::AtomicUsize,
    read_error: bool,
    file_mode: Option<u32>,
    oversized: bool,
    fail_release: bool,
    cancel_after_open: Option<CancellationToken>,
    fail_admission: Option<(&'static str, CancellationToken)>,
}
impl IoFs {
    fn new(storage: &MemoryVfs, whole_file: bool) -> Self {
        Self {
            inner: storage.fuse(),
            info: FuseFileInfo {
                publication: None,
                seekable: false,
                append_position: false,
                whole_file,
            },
            reads: 0.into(),
            releases: 0.into(),
            forgets: 0.into(),
            read_error: false,
            file_mode: None,
            oversized: false,
            fail_release: false,
            cancel_after_open: None,
            fail_admission: None,
        }
    }
}
macro_rules! unexpected {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret {
            let _ = ($($arg,)*);
            panic!("unexpected read operation: {}", stringify!($name));
        }
    )*};
}
impl FuseFileSystem for IoFs {
    fn root(&self) -> FuseInode {
        self.inner.root()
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
        self.inner.lookup(parent, name, options)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.forgets
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.forget(ino, count)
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
        options: &FuseOptions<'_>,
    ) -> Result<FuseStat, String> {
        if fh.is_some()
            && let Some(("getattr", token)) = &self.fail_admission
        {
            token.cancel();
            return Err("EIO: admission failed".into());
        }
        let mut stat = self.inner.getattr(ino, fh, options)?;
        if fh.is_some() && let Some(mode) = self.file_mode {
            stat.metadata.mode = mode;
        }
        Ok(stat)
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            if let Some(("open", token)) = &self.fail_admission {
                token.cancel();
                return Err("EIO: admission failed".into());
            }
            let fh = self.inner.open(ino, open, options).await?;
            if let Some(cancel) = &self.cancel_after_open {
                cancel.cancel();
            }
            Ok(fh)
        })
    }
    fn file_info(
        &self,
        _: FuseInode,
        _: FuseFileHandle,
        _: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        Ok(self.info)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.reads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if self.read_error {
            return Err("EIO: read failed".into());
        }
        if self.oversized {
            return Ok(vec![0; size + 1]);
        }
        self.inner.read(ino, fh, offset, size, options)
    }
    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.releases
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.release(ino, fh, options)?;
        if self.fail_release {
            return Err("EIO: release failed".into());
        }
        Ok(())
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    unexpected! {
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn sequential_whole_file_capability_allows_collection_but_never_seeking_or_cap_bypass() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    let fs = IoFs::new(&storage, true);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"abcdef"
    );
    assert!(
        fuse_async::block_on(read_fuse_file(
            &fs,
            b"/file",
            &FuseReadOptions {
                max_bytes: Some(5),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EFBIG:")
    );
    let reads = fs.reads.load(std::sync::atomic::Ordering::Relaxed);
    assert!(
        fuse_async::block_on(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start: 1,
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("ESPIPE:")
    );
    assert_eq!(fs.reads.load(std::sync::atomic::Ordering::Relaxed), reads);
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 3);
    assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 3);
    let unknown = IoFs::new(&storage, false);
    assert!(
        fuse_async::block_on(read_fuse_file(&unknown, b"/file", &Default::default()))
            .unwrap_err()
            .starts_with("EFBIG:")
    );
    assert_eq!(unknown.reads.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(
            &unknown,
            b"/file",
            &FuseReadOptions {
                max_bytes: Some(6),
                ..Default::default()
            }
        ))
        .unwrap(),
        b"abcdef"
    );
}

#[test]
fn cleanup_attempts_both_acquisitions_and_preserves_read_error() {
    for failure in ["read", "oversized", "release", "cancel"] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"abc",
            &Default::default(),
        ))
        .unwrap();
        let token = CancellationToken::new();
        let mut fs = IoFs::new(&storage, true);
        fs.read_error = failure == "read";
        fs.oversized = failure == "oversized";
        fs.fail_release = true;
        fs.cancel_after_open = (failure == "cancel").then_some(token.clone());
        let options = FuseReadOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&token),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let error = fuse_async::block_on(read_fuse_file(&fs, b"/file", &options)).unwrap_err();
        assert!(
            error.starts_with(match failure {
                "read" => "EIO: read failed",
                "oversized" => "EIO: provider exceeded",
                "cancel" => "ECANCELED:",
                _ => "EIO: release failed",
            }),
            "{error}"
        );
        assert_eq!(
            fs.releases.load(std::sync::atomic::Ordering::Relaxed),
            1,
            "{failure}"
        );
        assert_eq!(
            fs.forgets.load(std::sync::atomic::Ordering::Relaxed),
            1,
            "{failure}"
        );
    }
}

#[test]
fn shared_stream_and_collection_fixtures() {
    for row in include_str!("fixtures/fuse-io.tsv").lines() {
        let values: Vec<_> = row.split('\t').collect();
        let [kind, operation, start, end, cap, outcome, hex] = values.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"abcdef",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/directory",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = storage.fuse();
        let path = match *kind {
            "null" => b"/dev/null".as_slice(),
            "zero" => b"/dev/zero",
            "directory" => b"/directory",
            _ => b"/file",
        };
        let options = FuseReadOptions {
            start: start.parse().unwrap(),
            end_exclusive: (*end != "-").then(|| end.parse().unwrap()),
            max_bytes: (*cap != "-").then(|| cap.parse().unwrap()),
            chunk_size: 2,
            ..Default::default()
        };
        let result = if *operation == "collect" {
            fuse_async::block_on(read_fuse_file(&fs, path, &options))
        } else {
            fuse_async::block_on(read_fuse_file_stream(&fs, path, &options))
                .and_then(|stream| stream.collect::<Result<Vec<_>, _>>())
                .map(|chunks| chunks.concat())
        };
        if *outcome == "OK" {
            let bytes = result.unwrap();
            let actual: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(actual, if *hex == "-" { "" } else { hex }, "{row}");
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{outcome}:")),
                "{row}"
            );
        }
    }
}

#[test]
fn runtime_open_admits_character_devices_from_retained_metadata() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let mut opened = fuse_async::block_on(open_fuse_file(
        &fs,
        b"/dev/zero",
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.read(opened.path.entry.ino, opened.fh, 0, 3, &Default::default())
            .unwrap(),
        vec![0; 3]
    );
    opened.release(&Default::default()).unwrap();
}

#[test]
fn completed_range_finishes_before_late_cancellation() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = IoFs::new(&storage, true);
    let cancel = CancellationToken::new();
    let mut stream = fuse_async::block_on(read_fuse_file_stream(
        &fs,
        b"/file",
        &FuseReadOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            end_exclusive: Some(3),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(stream.next().unwrap().unwrap(), b"abc");
    cancel.cancel();
    assert!(stream.next().is_none());
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
}

#[test]
fn stream_admission_failure_remains_primary_over_concurrent_cancellation() {
    for operation in ["open", "getattr"] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"abc",
            &Default::default(),
        ))
        .unwrap();
        let mut fs = IoFs::new(&storage, true);
        let cancel = CancellationToken::new();
        fs.fail_admission = Some((operation, cancel.clone()));
        let error = fuse_async::block_on(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                resolution: ResolveFusePathOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                ..Default::default()
            },
        ))
        .err()
        .unwrap();
        assert!(error.starts_with("EIO:"), "{operation}: {error}");
        assert_eq!(
            fs.releases.load(std::sync::atomic::Ordering::Relaxed),
            usize::from(operation == "getattr")
        );
        assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
}

#[test]
fn read_helpers_honor_retained_root_and_final_symlink_refusal() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/box",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/box/file";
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
        b"/file",
        b"/box/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let mut root = resolve_fuse_path(&fs, b"/box", &Default::default()).unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/box",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/box",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/box/file";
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
    let mut options = FuseReadOptions {
        resolution: ResolveFusePathOptions {
            root: Some(root.entry.ino),
            ..Default::default()
        },
        ..Default::default()
    };
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/link", &options)).unwrap(),
        b"original"
    );
    let chunks = fuse_async::block_on(read_fuse_file_stream(&fs, b"/file", &options))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(chunks.concat(), b"original");
    options.resolution.follow_final = false;
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/link", &options))
            .unwrap_err()
            .starts_with("ELOOP:")
    );
    assert!(
        fuse_async::block_on(read_fuse_file_stream(&fs, b"/link", &options))
            .err()
            .unwrap()
            .starts_with("ELOOP:")
    );
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/../file", &options))
            .unwrap_err()
            .starts_with("EACCES:")
    );
    root.forget().unwrap();
}

#[test]
fn qpdf_argument_files_reject_special_modes_before_reading() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::{Arc, atomic::Ordering};

    for mode in [0o020600, 0o010600, 0o140600] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(), b"/args", b"--version\n", &Default::default(),
        )).unwrap();
        let mut fs = IoFs::new(&storage, true);
        fs.file_mode = Some(mode);
        // A regression fails promptly even if an argument-file read is attempted.
        fs.read_error = true;
        let fs = Arc::new(fs);
        let mut shell = Shell::new(fs.clone(), ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        });
        let result = shell.exec("qpdf @/args").unwrap();
        assert_eq!(result.exit_code, 2, "mode {mode:o}: {}", result.stderr);
        assert_eq!(result.stderr, "qpdf: cannot open /args\n");
        assert_eq!(fs.reads.load(Ordering::Relaxed), 0, "mode {mode:o}");
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1, "mode {mode:o}");
    }
}

#[test]
fn snapshot_handles_pin_contents_and_metadata_while_ordinary_handles_stay_live() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    let mut writer = run_fuse_future(open_fuse_file(
        &fs,
        b"/file",
        &FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let ino = writer.path.entry.ino;
    let snapshot = run_fuse_future(fs.open_snapshot(ino, &Default::default())).unwrap();
    let captured = fs
        .getattr(ino, Some(snapshot), &Default::default())
        .unwrap();
    fs.write(ino, writer.fh, 0, b"XY", &Default::default())
        .unwrap();
    fs.append(ino, writer.fh, b"gh", &Default::default())
        .unwrap();
    assert_eq!(
        fs.read(ino, writer.fh, 0, 32, &Default::default()).unwrap(),
        b"XYcdefgh"
    );
    run_fuse_future(fs.setattr(
        ino,
        &FuseAttributes {
            size: Some(3),
            ..Default::default()
        },
        Some(writer.fh),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fs.read(ino, writer.fh, 0, 32, &Default::default()).unwrap(),
        b"XYc"
    );
    assert_eq!(
        fs.read(ino, snapshot, 0, 32, &Default::default()).unwrap(),
        b"abcdef"
    );
    assert_eq!(fs.seek_end(ino, snapshot, &Default::default()).unwrap(), 6);
    assert_eq!(
        fs.getattr(ino, Some(snapshot), &Default::default())
            .unwrap(),
        captured
    );
    assert_eq!(
        fs.getattr(ino, Some(writer.fh), &Default::default())
            .unwrap()
            .metadata
            .size,
        3
    );
    assert!(
        fs.write(ino, snapshot, 0, b"bad", &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(
        run_fuse_future(fs.setattr(
            ino,
            &FuseAttributes {
                size: Some(0),
                ..Default::default()
            },
            Some(snapshot),
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EBADF:")
    );
    run_fuse_future(remove_fuse_path(&fs, b"/file", &Default::default())).unwrap();
    assert_eq!(
        fs.read(ino, snapshot, 0, 32, &Default::default()).unwrap(),
        b"abcdef"
    );
    assert_eq!(
        fs.read(ino, writer.fh, 0, 32, &Default::default()).unwrap(),
        b"XYc"
    );
    fs.release(ino, snapshot, &Default::default()).unwrap();
    writer.release(&Default::default()).unwrap();
    assert!(
        fs.getattr(ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn snapshot_streams_keep_overwritten_bytes_and_eof_through_mount_and_overlay() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::Arc;
    for wrapper in ["memory", "mount", "overlay"] {
        let backing = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            backing.as_ref(),
            b"/file",
            b"abcdef",
            &Default::default(),
        ))
        .unwrap();
        let fs: Arc<dyn FuseFileSystem> = match wrapper {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: backing.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(
                OverlayFuse::new(backing.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap(),
            ),
            _ => backing.clone(),
        };
        let mut stream = run_fuse_future(read_fuse_file_stream(
            fs.as_ref(),
            b"/file",
            &FuseReadOptions {
                chunk_size: 2,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(stream.next().unwrap().unwrap(), b"ab", "{wrapper}");
        run_fuse_future(write_fuse_file(
            backing.as_ref(),
            b"/file",
            b"replacement",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            backing.as_ref(),
            b"/file",
            b" appended",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::Append,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(stream.stat().metadata.size, 6, "{wrapper}");
        assert_eq!(stream.next().unwrap().unwrap(), b"cd", "{wrapper}");
        assert_eq!(stream.next().unwrap().unwrap(), b"ef", "{wrapper}");
        assert!(stream.next().is_none(), "{wrapper}");
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/file", &Default::default())).unwrap(),
            b"replacement appended",
            "{wrapper}"
        );
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn snapshot_open_reuses_allocations_and_releases_retained_quota() {
    let storage = MemoryVfs::with_limits(safe_bash_rust::MemoryVfsLimits {
        max_retained_bytes: 80,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/file",
        &[b'a'; 64],
        &Default::default(),
    ))
    .unwrap();
    let mut writer = run_fuse_future(open_fuse_file(
        &fs,
        b"/file",
        &FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let ino = writer.path.entry.ino;
    let snapshot = run_fuse_future(fs.open_snapshot(ino, &Default::default())).unwrap();
    assert!(
        fs.write(ino, writer.fh, 0, b"b", &Default::default())
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert_eq!(
        fs.read(ino, snapshot, 0, 64, &Default::default()).unwrap(),
        [b'a'; 64]
    );
    fs.release(ino, snapshot, &Default::default()).unwrap();
    assert_eq!(
        fs.write(ino, writer.fh, 0, b"b", &Default::default())
            .unwrap(),
        1
    );
    writer.release(&Default::default()).unwrap();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let mut path = resolve_fuse_path(&fs, b"/file", &Default::default()).unwrap();
    assert!(
        run_fuse_future(fs.open_snapshot(
            path.entry.ino,
            &FuseOptions {
                cancel: Some(&cancelled),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    path.forget().unwrap();
    run_fuse_future(fs.destroy()).unwrap();
}
