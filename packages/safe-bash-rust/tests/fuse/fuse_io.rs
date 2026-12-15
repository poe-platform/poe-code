use safe_bash_rust::vfs::dirname_posix_path;
use super::fuse_async;
use safe_bash_rust::CancellationToken;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn wc_byte_counts_use_admitted_seekable_lengths_and_keep_streaming_fallback() {
    use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};
    use std::sync::{Arc, atomic::Ordering};

    let storage = MemoryVfs::new();
    let input = vec![b'x'; 65537];
    run_fuse_future(write_fuse_file(&storage.fuse(), b"/input", &input, &Default::default())).unwrap();
    for seekable in [true, false] {
        let mut fs = IoFs::new(&storage, true);
        fs.info.seekable = seekable;
        let fs = Arc::new(fs);
        let mut shell = Shell::new(fs.clone(), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        shell.set_limits(ShellLimits { max_input_bytes: input.len(), ..Default::default() });
        let result = shell.exec("wc -c /input").unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "65537 /input\n", ""));
        assert_eq!(fs.reads.load(Ordering::Relaxed), if seekable { 0 } else { 2 });
        assert_eq!(fs.opens.load(Ordering::Relaxed), 1);
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
        shell.set_limits(ShellLimits { max_input_bytes: input.len() - 1, ..Default::default() });
        assert_eq!(shell.exec("wc -c /input; echo AFTER").unwrap_err(),
            ShellLimits::limit_error("maxInputBytes", input.len() - 1));
        assert_eq!(fs.releases.load(Ordering::Relaxed), 2);
        assert_eq!(fs.forgets.load(Ordering::Relaxed), 2);
    }
}

#[test]
fn collected_files_do_not_retain_chunk_growth_capacity() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    for size in [0, 1, 65535, 65536, 65537, 131071, 131072, 131073] {
        let input: Vec<u8> = (0..size).map(|index| index as u8).collect();
        run_fuse_future(write_fuse_file(&fs, b"/file", &input, &Default::default())).unwrap();
        let output =
            run_fuse_future(read_fuse_file(&fs, b"/file", &Default::default())).unwrap();
        assert_eq!(output, input);
        assert_eq!(output.capacity(), output.len(), "file size {size}");
    }
}

#[test]
fn collection_reads_to_eof_when_open_size_is_stale() {
    let storage = MemoryVfs::new();
    let input = vec![42; 65537];
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        &input,
        &Default::default(),
    ))
    .unwrap();
    for size in [0, 1, 65536, 131072] {
        let mut fs = IoFs::new(&storage, true);
        fs.reported_size = Some(size);
        let output =
            run_fuse_future(read_fuse_file(&fs, b"/file", &Default::default())).unwrap();
        assert_eq!(output, input, "reported size {size}");
        assert_eq!(output.capacity(), input.len());
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
}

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
            chunk_size: Some(3),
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
                chunk_size: Some(1),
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
            chunk_size: Some(2),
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
                chunk_size: Some(2),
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
            chunk_size: Some(3),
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
        chunk_size: Some(2),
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
    read_offsets: std::sync::Mutex<Vec<(u64, usize)>>,
    range_supported: bool,
    range_error: Option<&'static str>,
    range_requests: std::sync::Mutex<Vec<(u64, Option<u64>)>>,
    range_files: std::sync::Mutex<Vec<(FuseFileHandle, u64, Option<u64>)>>,
    opens: std::sync::atomic::AtomicUsize,
    snapshots: std::sync::atomic::AtomicUsize,
    releases: std::sync::atomic::AtomicUsize,
    forgets: std::sync::atomic::AtomicUsize,
    read_error: bool,
    file_mode: Option<u32>,
    reported_size: Option<u64>,
    transfer_hint: Option<u64>,
    oversized: bool,
    fail_release: bool,
    cancel_after_open: Option<CancellationToken>,
    fail_admission: Option<(&'static str, CancellationToken)>,
}

#[test]
fn pdf_input_caps_abort_execution_and_close_open_and_stream_failures() {
    use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};
    use std::sync::{Arc, atomic::Ordering};

    let input = include_bytes!("../fixtures/qpdf-json-primary.json");
    for seekable in [true, false] {
        for fail_release in [false, true] {
            for limit in [0, 1, 4096, input.len() - 1] {
                let storage = MemoryVfs::new();
                run_fuse_future(write_fuse_file(&storage.fuse(), b"/in.json", input, &Default::default())).unwrap();
                let mut fs = IoFs::new(&storage, true);
                fs.info.seekable = seekable;
                fs.fail_release = fail_release;
                let fs = Arc::new(fs);
                let mut shell = Shell::new(fs.clone(), ShellOptions {
                    cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
                });
                shell.set_limits(ShellLimits { max_input_bytes: limit, ..Default::default() });
                let result = shell.exec("qpdf --json-input /in.json --pages . 1,1 -- out.pdf; printf AFTER");
                assert_eq!(result.unwrap_err(), ShellLimits::limit_error("maxInputBytes", limit),
                    "seekable={seekable}, fail_release={fail_release}, limit={limit}");
                assert_eq!(fs.reads.load(Ordering::Relaxed), if seekable { 0 } else { limit / 4096 + 1 });
                assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
                assert_eq!(fs.forgets.load(Ordering::Relaxed), 1);
                assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/in.json", &Default::default())).unwrap(), input);
            }
        }
    }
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
            read_offsets: Default::default(),
            range_supported: false,
            range_error: None,
            range_requests: Default::default(),
            range_files: Default::default(),
            opens: 0.into(),
            snapshots: 0.into(),
            releases: 0.into(),
            forgets: 0.into(),
            read_error: false,
            file_mode: None,
            reported_size: None,
            transfer_hint: None,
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
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        if fh.is_some()
            && let Some(("getattr", token)) = &self.fail_admission
        {
            token.cancel();
            return Err("EIO: admission failed".into());
        }
        let mut stat = self.inner.getattr(ino, fh, options)?;
        if fh.is_some() {
            stat.metadata.preferred_io_block_size = self.transfer_hint;
        }
        if let Some(size) = self.reported_size {
            stat.metadata.size = size;
        }
        if fh.is_some()
            && let Some(mode) = self.file_mode
        {
            stat.metadata.mode = mode;
        }
        Ok(stat)
    }
    fn open_snapshot<'a>(
        &'a self,
        _ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            options.check()?;
            self.snapshots
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Err("ENOTSUP: test snapshot unavailable".into())
        })
    }
    fn open_read_range<'a>(
        &'a self,
        ino: FuseInode,
        start: u64,
        end_exclusive: Option<u64>,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            options.check()?;
            self.range_requests
                .lock()
                .unwrap()
                .push((start, end_exclusive));
            if let Some(error) = self.range_error {
                return Err(error.into());
            }
            if !self.range_supported {
                return Err("ENOTSUP: test range unavailable".into());
            }
            if start > i64::MAX as u64
                || end_exclusive.is_some_and(|end| end < start || end > i64::MAX as u64)
            {
                return Err("EINVAL: invalid range".into());
            }
            let fh = self
                .inner
                .open(
                    ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &FuseMutationOptions {
                        operation: options.clone(),
                        ..Default::default()
                    },
                )
                .await?;
            self.range_files
                .lock()
                .unwrap()
                .push((fh, start, end_exclusive));
            if let Some(cancel) = &self.cancel_after_open {
                cancel.cancel();
            }
            Ok(fh)
        })
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            self.opens
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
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
        self.read_offsets.lock().unwrap().push((offset, size));
        let range = self
            .range_files
            .lock()
            .unwrap()
            .iter()
            .find(|(handle, _, _)| *handle == fh)
            .copied();
        let size = if let Some((_, start, end)) = range {
            if offset < start || end.is_some_and(|end| offset > end) {
                return Err("EINVAL: read offset outside range".into());
            }
            (size as u64).min(end.unwrap_or(i64::MAX as u64) - offset) as usize
        } else {
            size
        };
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
        self.range_files
            .lock()
            .unwrap()
            .retain(|(handle, _, _)| *handle != fh);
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
fn acquired_transfer_hints_bound_default_reads_without_overriding_stream_controls() {
    let storage = MemoryVfs::new();
    let bytes = vec![7; 4 * 1024 * 1024 + 1];
    run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", &bytes, &Default::default())).unwrap();
    for (hint, seekable, mode, expected) in [
        (None, true, 0o100644, 65536),
        (Some(4096), true, 0o100644, 65536),
        (Some(0), true, 0o100644, 65536),
        (Some(4 * 1024 * 1024), true, 0o100644, 4 * 1024 * 1024),
        (Some(u64::MAX), true, 0o100644, 8 * 1024 * 1024),
        (Some(4 * 1024 * 1024), false, 0o100644, 65536),
        (Some(4 * 1024 * 1024), true, 0o020666, 65536),
    ] {
        for collecting in [false, true] {
            let mut fs = IoFs::new(&storage, true);
            fs.transfer_hint = hint;
            fs.info.seekable = seekable;
            fs.file_mode = Some(mode);
            let options = FuseReadOptions { max_bytes: Some(16 * 1024 * 1024), ..Default::default() };
            let output = if collecting {
                run_fuse_future(read_fuse_file(&fs, b"/file", &options)).unwrap()
            } else {
                run_fuse_future(read_fuse_file_stream(&fs, b"/file", &options)).unwrap()
                    .collect::<Result<Vec<_>, _>>().unwrap().concat()
            };
            assert_eq!(output, bytes);
            let reads = fs.read_offsets.lock().unwrap();
            assert_eq!(reads[0], (0, expected), "hint {hint:?}, seekable {seekable}, mode {mode:o}, collecting {collecting}");
            assert_eq!(reads.len(), bytes.len().div_ceil(expected) + 1);
            assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
            assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 1);
        }
    }
}

#[test]
fn hinted_reads_preserve_explicit_sizes_ranges_limits_and_cancellation() {
    let storage = MemoryVfs::new();
    let bytes = vec![7; 65537];
    run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", &bytes, &Default::default())).unwrap();
    for chunk_size in [Some(0), Some(2), Some(65536), None] {
        let mut fs = IoFs::new(&storage, true);
        fs.transfer_hint = Some(4 * 1024 * 1024);
        fs.info.seekable = true;
        let cancel = CancellationToken::new();
        let options = FuseReadOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { cancel: Some(&cancel), ..Default::default() },
                ..Default::default()
            },
            chunk_size,
            ..Default::default()
        };
        let result = run_fuse_future(read_fuse_file_stream(&fs, b"/file", &options));
        if chunk_size == Some(0) {
            assert!(result.err().unwrap().starts_with("EINVAL:"));
            assert_eq!(fs.opens.load(std::sync::atomic::Ordering::Relaxed), 0);
            assert!(fs.read_offsets.lock().unwrap().is_empty());
            continue;
        }
        let mut stream = result.unwrap();
        let expected = chunk_size.unwrap_or(4 * 1024 * 1024);
        assert_eq!(stream.next().unwrap().unwrap().len(), expected.min(bytes.len()));
        assert_eq!(*fs.read_offsets.lock().unwrap(), [(0, expected)]);
        cancel.cancel();
        assert!(stream.next().unwrap().unwrap_err().starts_with("ECANCELED:"));
        assert!(stream.next().is_none());
        assert_eq!(fs.read_offsets.lock().unwrap().len(), 1);
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
    let mut fs = IoFs::new(&storage, true);
    fs.transfer_hint = Some(4 * 1024 * 1024);
    fs.info.seekable = true;
    let output = run_fuse_future(read_fuse_file(&fs, b"/file", &FuseReadOptions {
        max_bytes: Some(bytes.len()), ..Default::default()
    })).unwrap();
    assert_eq!(output, bytes);
    assert_eq!(*fs.read_offsets.lock().unwrap(), [(0, bytes.len() + 1), (bytes.len() as u64, 1)]);
    fs.read_offsets.lock().unwrap().clear();
    assert!(run_fuse_future(read_fuse_file(&fs, b"/file", &FuseReadOptions {
        max_bytes: Some(bytes.len() - 1), ..Default::default()
    })).unwrap_err().starts_with("EFBIG:"));
    assert!(fs.read_offsets.lock().unwrap().is_empty());
    let output = run_fuse_future(read_fuse_file_stream(&fs, b"/file", &FuseReadOptions {
        start: 1, end_exclusive: Some(4), max_bytes: Some(3), ..Default::default()
    })).unwrap().collect::<Result<Vec<_>, _>>().unwrap().concat();
    assert_eq!(output, bytes[1..4]);
    assert_eq!(*fs.read_offsets.lock().unwrap(), [(1, 3)]);
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 3);
    assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 3);
}

#[test]
fn sequential_whole_file_capability_allows_finite_prefix_reads_without_seeking_or_cap_bypass() {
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
    fs.read_offsets.lock().unwrap().clear();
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
    assert!(fs.read_offsets.lock().unwrap().is_empty());
    let stream = fuse_async::block_on(read_fuse_file_stream(
        &fs,
        b"/file",
        &FuseReadOptions {
            start: 3,
            end_exclusive: Some(5),
            chunk_size: Some(2),
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(fs.read_offsets.lock().unwrap().is_empty());
    assert_eq!(
        stream.collect::<Result<Vec<_>, _>>().unwrap().concat(),
        b"de"
    );
    assert_eq!(*fs.read_offsets.lock().unwrap(), [(0, 2), (2, 1), (3, 2)]);
    assert!(!fs.info.seekable);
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
    for row in include_str!("../fixtures/fuse-io.tsv").lines() {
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
            chunk_size: Some(2),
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
            &storage.fuse(),
            b"/args",
            b"--version\n",
            &Default::default(),
        ))
        .unwrap();
        let mut fs = IoFs::new(&storage, true);
        fs.file_mode = Some(mode);
        // A regression fails promptly even if an argument-file read is attempted.
        fs.read_error = true;
        let fs = Arc::new(fs);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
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
                chunk_size: Some(2),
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

#[test]
fn read_range_handles_keep_absolute_offsets_full_metadata_and_wrapper_cleanup() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::{Arc, atomic::Ordering};
    for wrapper in ["direct", "mount", "overlay"] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"abcdef",
            &Default::default(),
        ))
        .unwrap();
        let mut provider = IoFs::new(&storage, true);
        provider.range_supported = true;
        let provider = Arc::new(provider);
        let fs: Arc<dyn FuseFileSystem> = match wrapper {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: provider.clone(),
                    read_only: true,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(
                OverlayFuse::new(provider.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap(),
            ),
            _ => provider.clone(),
        };
        let stream = run_fuse_future(read_fuse_file_stream(
            fs.as_ref(),
            b"/file",
            &FuseReadOptions {
                start: 2,
                end_exclusive: Some(5),
                chunk_size: Some(2),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(stream.stat().metadata.size, 6, "{wrapper}");
        assert_eq!(
            stream.collect::<Result<Vec<_>, _>>().unwrap().concat(),
            b"cde",
            "{wrapper}"
        );
        assert_eq!(
            *provider.range_requests.lock().unwrap(),
            [(2, Some(5))],
            "{wrapper}"
        );
        assert_eq!(
            *provider.read_offsets.lock().unwrap(),
            [(2, 2), (4, 1)],
            "{wrapper}"
        );
        assert_eq!(provider.snapshots.load(Ordering::Relaxed), 0, "{wrapper}");
        assert_eq!(provider.opens.load(Ordering::Relaxed), 0, "{wrapper}");
        assert_eq!(provider.releases.load(Ordering::Relaxed), 1, "{wrapper}");

        let mut path = resolve_fuse_path(fs.as_ref(), b"/file", &Default::default()).unwrap();
        let ino = path.entry.ino;
        let fh = run_fuse_future(fs.open_read_range(ino, 2, Some(5), &Default::default())).unwrap();
        assert!(!fs.file_info(ino, fh, &Default::default()).unwrap().seekable);
        assert_eq!(
            fs.getattr(ino, Some(fh), &Default::default())
                .unwrap()
                .metadata
                .size,
            6
        );
        assert!(
            fs.read(ino, fh, 1, 1, &Default::default())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
        assert!(
            fs.read(ino, fh, 5, 1, &Default::default())
                .unwrap()
                .is_empty()
        );
        assert!(
            fs.read(ino, fh, 6, 1, &Default::default())
                .unwrap_err()
                .starts_with("EINVAL:")
        );
        fs.release(ino, fh, &Default::default()).unwrap();
        path.forget().unwrap();

        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/file", &Default::default())).unwrap(),
            b"abcdef"
        );
        assert_eq!(provider.range_requests.lock().unwrap().len(), 2);
        assert_eq!(provider.snapshots.load(Ordering::Relaxed), 1);
        assert_eq!(provider.opens.load(Ordering::Relaxed), 1);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn read_range_errors_cancellation_and_raw_devices_do_not_fall_through() {
    use std::sync::atomic::Ordering;
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    for scenario in ["error", "cancel", "invalid"] {
        let token = CancellationToken::new();
        let mut fs = IoFs::new(&storage, true);
        fs.range_supported = true;
        if scenario == "error" {
            fs.range_error = Some("EIO: range unavailable");
        }
        if scenario == "cancel" {
            fs.cancel_after_open = Some(token.clone());
        }
        let result = run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                resolution: ResolveFusePathOptions {
                    operation: FuseOptions {
                        cancel: Some(&token),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                start: 2,
                end_exclusive: Some(if scenario == "invalid" { 1 } else { 5 }),
                ..Default::default()
            },
        ));
        let error = result.err().unwrap();
        let prefix = match scenario {
            "error" => "EIO:",
            "cancel" => "ECANCELED:",
            _ => "EINVAL:",
        };
        assert!(error.starts_with(prefix), "{scenario}: {error}");
        assert_eq!(fs.opens.load(Ordering::Relaxed), 0);
        assert_eq!(fs.snapshots.load(Ordering::Relaxed), 0);
        assert_eq!(
            fs.releases.load(Ordering::Relaxed),
            usize::from(scenario == "cancel")
        );
        assert!(fs.range_files.lock().unwrap().is_empty());
    }
    let fs = IoFs::new(&MemoryVfs::with_null_device(), true);
    assert!(
        run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/dev/null",
            &FuseReadOptions {
                start: 1,
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("ESPIPE:")
    );
    assert!(fs.range_requests.lock().unwrap().is_empty());
    assert_eq!(fs.reads.load(Ordering::Relaxed), 0);
}

#[test]
fn sequential_range_prefix_stops_at_eof_empty_ranges_and_output_limits() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    for (start, end) in [
        (6, None),
        (20, None),
        (u32::MAX as u64 + 1, None),
        (2, Some(2)),
    ] {
        let fs = IoFs::new(&storage, true);
        let stream = run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start,
                end_exclusive: end,
                chunk_size: Some(2),
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(
            stream
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
                .concat()
                .is_empty()
        );
        let offsets = fs.read_offsets.lock().unwrap();
        if end == Some(start) {
            assert!(offsets.is_empty());
        } else {
            assert_eq!(*offsets, [(0, 2), (2, 2), (4, 2), (6, 2)]);
        }
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
    for maximum in [2, 3] {
        let fs = IoFs::new(&storage, true);
        let stream = run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start: 3,
                end_exclusive: Some(6),
                chunk_size: Some(2),
                max_bytes: Some(maximum),
                ..Default::default()
            },
        ))
        .unwrap();
        let result = stream.collect::<Result<Vec<_>, _>>();
        if maximum == 3 {
            assert_eq!(result.unwrap().concat(), b"def");
        } else {
            assert!(result.unwrap_err().starts_with("EFBIG:"));
        }
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
    let mut fs = IoFs::new(&storage, true);
    fs.read_error = true;
    let mut stream = run_fuse_future(read_fuse_file_stream(
        &fs,
        b"/file",
        &FuseReadOptions {
            start: 3,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(stream.next().unwrap().unwrap_err().starts_with("EIO:"));
    assert!(stream.next().is_none());
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
}

#[test]
fn seekable_stream_byte_limit_applies_to_the_selected_extent() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/file",
        b"abcdef",
        &Default::default(),
    ))
    .unwrap();
    for (start, end, maximum, expected) in [
        (1, Some(3), 2, b"bc".as_slice()),
        (6, None, 0, b""),
        (9, None, 0, b""),
    ] {
        let stream = run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start,
                end_exclusive: end,
                max_bytes: Some(maximum),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            stream.collect::<Result<Vec<_>, _>>().unwrap().concat(),
            expected
        );
    }
    assert!(
        run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/file",
            &FuseReadOptions {
                start: 1,
                end_exclusive: Some(3),
                max_bytes: Some(1),
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("EFBIG:")
    );
    assert!(
        run_fuse_future(read_fuse_file(
            &fs,
            b"/file",
            &FuseReadOptions {
                max_bytes: Some(2),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EFBIG:")
    );
}


#[test]
fn guarded_getattr_checks_selected_snapshot_and_unlinked_live_handle() {
    let fs = MemoryVfs::new().fuse();
    let created = run_fuse_future(fs.create(fs.root(), b"guarded", &FuseCreateOptions {
        access: FuseAccess::ReadWrite, ..Default::default()
    })).unwrap();
    let ino = created.entry.ino;
    fs.write(ino, created.fh, 0, b"before", &Default::default()).unwrap();
    let snapshot = run_fuse_future(fs.open_snapshot(ino, &Default::default())).unwrap();
    let before = fs.getattr(ino, Some(snapshot), &Default::default()).unwrap();
    let guard = FuseGetattrOptions { expected: before.revision.clone(), ..Default::default() };
    assert!(guard.expected.is_some());
    fs.write(ino, created.fh, 0, b"after!", &Default::default()).unwrap();
    assert!(fs.getattr(ino, Some(created.fh), &guard).unwrap_err().starts_with("EAGAIN:"));
    assert!(fs.getattr(ino, None, &guard).unwrap_err().starts_with("EAGAIN:"));
    assert_eq!(fs.getattr(ino, Some(snapshot), &guard).unwrap(), before);
    let foreign = MemoryVfs::new().fuse();
    let foreign_guard = FuseGetattrOptions {
        expected: foreign.getattr(foreign.root(), None, &Default::default()).unwrap().revision,
        ..Default::default()
    };
    assert!(fs.getattr(ino, Some(snapshot), &foreign_guard).unwrap_err().starts_with("EAGAIN:"));
    run_fuse_future(fs.unlink(fs.root(), b"guarded", &Default::default())).unwrap();
    let live_guard = FuseGetattrOptions {
        expected: fs.getattr(ino, Some(created.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    fs.forget(ino, 1).unwrap();
    assert!(fs.getattr(ino, Some(created.fh), &live_guard).is_ok());
    assert!(fs.getattr(ino, Some(snapshot), &guard).is_ok());
    fs.release(ino, snapshot, &Default::default()).unwrap();
    assert!(fs.getattr(ino, Some(snapshot), &guard).unwrap_err().starts_with("EBADF:"));
    fs.release(ino, created.fh, &Default::default()).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
    run_fuse_future(foreign.destroy()).unwrap();
}


#[test]
fn guarded_getattr_accepts_anonymous_handle_after_lookup_retirement() {
    let fs = MemoryVfs::new().fuse();
    let file = run_fuse_future(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"private", &Default::default()).unwrap();
    let guard = FuseGetattrOptions {
        expected: fs.getattr(file.entry.ino, Some(file.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    assert!(guard.expected.is_some());
    fs.forget(file.entry.ino, 1).unwrap();
    assert!(fs.getattr(file.entry.ino, Some(file.fh), &guard).is_ok());
    fs.write(file.entry.ino, file.fh, 0, b"changed", &Default::default()).unwrap();
    assert!(fs.getattr(file.entry.ino, Some(file.fh), &guard).unwrap_err().starts_with("EAGAIN:"));
    fs.release(file.entry.ino, file.fh, &Default::default()).unwrap();
    run_fuse_future(fs.destroy()).unwrap();
}
