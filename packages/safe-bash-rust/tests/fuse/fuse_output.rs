use safe_bash_rust::vfs::dirname_posix_path;
use super::fuse_async;
use safe_bash_rust::vfs::{MemoryVfs, VfsEntryKind};
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn output_admission_precedes_optional_synchronization() {
    for scenario in ["cancel", "budget", "mode", "unsupported"] {
        let storage = MemoryVfs::new();
        let mut fs = PartialFs::new(&storage);
        fs.sync_supported = false;
        run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", b"original", &Default::default())).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        if scenario == "cancel" { cancel.cancel(); }
        let check = || Err("EFBIG: caller budget exhausted".to_owned());
        let options = OpenFuseOutputOptions {
            sync: true,
            mode: (scenario == "mode").then_some(0o10000),
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    check: (scenario == "budget").then_some(&check),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        for path in [b"/file".as_slice(), b"/missing"] {
            let error = match fuse_async::block_on(open_fuse_output(&fs, path, &options)) {
                Ok(mut file) => {
                    file.release(&Default::default()).unwrap();
                    panic!("{scenario} unexpectedly acquired output");
                }
                Err(error) => error,
            };
            let expected = match scenario {
                "cancel" => "ECANCELED:",
                "budget" => "EFBIG: caller budget exhausted",
                "mode" => "EINVAL:",
                _ => "ENOTSUP:",
            };
            assert!(error.starts_with(expected), "{scenario}: {error}");
            let error = fuse_async::block_on(write_fuse_file(&fs, path, b"replacement", &options)).unwrap_err();
            assert!(error.starts_with(expected), "buffered {scenario}: {error}");
        }
        assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), b"original");
        assert!(stat_fuse_path(&storage.fuse(), b"/missing", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert!(fs.creation_modes.lock().unwrap().is_empty());
        assert!(fs.synchronizations.lock().unwrap().is_empty());
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 0);
    }
}

#[test]
fn invalid_output_modes_preserve_contents_and_do_not_create() {
    for mode in [0o10000, 0o100644, u32::MAX] {
        for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append, FuseCreateFlag::WriteExclusive, FuseCreateFlag::AppendExclusive] {
            for path in [b"/file".as_slice(), b"/missing"] {
                let storage = MemoryVfs::new();
                let fs = PartialFs::new(&storage);
                run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", b"original", &Default::default())).unwrap();
                let result = fuse_async::block_on(open_fuse_output(&fs, path, &OpenFuseOutputOptions {
                    mode: Some(mode), flag, ..Default::default()
                }));
                let error = match result {
                    Ok(mut file) => {
                        file.release(&Default::default()).unwrap();
                        panic!("invalid mode {mode:o} opened {path:?} with {flag:?}");
                    }
                    Err(error) => error,
                };
                assert!(error.starts_with("EINVAL:"), "{mode:o}/{flag:?}/{path:?}: {error}");
                assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), b"original");
                assert!(stat_fuse_path(&storage.fuse(), b"/missing", &Default::default()).unwrap_err().starts_with("ENOENT:"));
                assert!(fs.creation_modes.lock().unwrap().is_empty());
                assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 0);
            }
        }
    }
}

#[test]
fn output_flags_create_truncate_append_and_refuse_exclusive_replacement() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/file",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"new", &Default::default())).unwrap();
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/file",
        b"+",
        &OpenFuseOutputOptions {
            flag: FuseCreateFlag::Append,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"new+"
    );
    for flag in [
        FuseCreateFlag::WriteExclusive,
        FuseCreateFlag::AppendExclusive,
    ] {
        assert!(
            fuse_async::block_on(write_fuse_file(
                &fs,
                b"/file",
                b"bad",
                &OpenFuseOutputOptions {
                    flag,
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("EEXIST:")
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"new+"
    );
}

#[test]
fn output_resolution_follows_missing_symlink_targets_and_keeps_opened_authority() {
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
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"dir/file",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/link",
        b"old",
        &OpenFuseOutputOptions {
            mode: Some(0o600),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/dir/file",
            &Default::default()
        ))
        .unwrap(),
        b"old"
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir/file", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode,
        0o100600
    );
    let mut opened = fuse_async::block_on(open_fuse_output(
        &fs,
        b"/link",
        &OpenFuseOutputOptions {
            flag: FuseCreateFlag::Append,
            access: FuseAccess::ReadWrite,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(opened.path.canonical_path, b"/dir/file");
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir/file",
        b"/moved",
        false,
        &Default::default(),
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
    fs.append(opened.path.entry.ino, opened.fh, b"+", &Default::default())
        .unwrap();
    opened.release(&Default::default()).unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/moved",
            &Default::default()
        ))
        .unwrap(),
        b"old+"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/dir/file",
            &Default::default()
        ))
        .unwrap(),
        b"replacement"
    );
    assert!(
        fuse_async::block_on(open_fuse_output(
            &fs,
            b"/link",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::WriteExclusive,
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("EEXIST:")
    );
    assert!(
        fuse_async::block_on(open_fuse_output(
            &fs,
            b"/link",
            &OpenFuseOutputOptions {
                resolution: ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("ELOOP:")
    );
}

#[test]
fn output_cleanup_owns_only_exclusive_creation_and_settles_after_writes() {
    let storage = MemoryVfs::new();
    storage.set_max_total_bytes(3);
    let fs = storage.fuse();
    let options = OpenFuseOutputOptions {
        flag: FuseCreateFlag::WriteExclusive,
        own_cleanup: true,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(write_fuse_file(&fs, b"/file", b"oversize", &options))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"abc", &options)).unwrap();
    assert!(
        fuse_async::block_on(open_fuse_output(
            &fs,
            b"/file",
            &OpenFuseOutputOptions {
                own_cleanup: true,
                ..Default::default()
            }
        ))
        .err()
        .unwrap()
        .starts_with("EINVAL:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"abc"
    );
}

#[test]
fn root_output_errors_follow_open_semantics_after_symlinks_and_dotdot() {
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
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/",
        b"/root",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    for path in [b"/".as_slice(), b"/.", b"/dir/..", b"/root"] {
        assert!(
            fuse_async::block_on(open_fuse_output(&fs, path, &Default::default()))
                .err()
                .unwrap()
                .starts_with("EISDIR:"),
            "{}",
            String::from_utf8_lossy(path)
        );
        assert!(
            fuse_async::block_on(open_fuse_output(
                &fs,
                path,
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::WriteExclusive,
                    ..Default::default()
                }
            ))
            .err()
            .unwrap()
            .starts_with("EEXIST:")
        );
    }
}

#[test]
fn refused_first_write_removes_only_new_empty_files_and_owned_success_survives_destroy() {
    let storage = MemoryVfs::new();
    storage.set_max_total_bytes(3);
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(write_fuse_file(
            &fs,
            b"/file",
            b"oversize",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/file",
        b"abc",
        &OpenFuseOutputOptions {
            flag: FuseCreateFlag::WriteExclusive,
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"abc"
    );
}

struct PartialFs {
    permissions: bool,
    creation_modes: std::sync::Mutex<Vec<Option<u32>>>,
    directory_modes: std::sync::Mutex<Vec<Option<u32>>>,
    publication_modes: std::sync::Mutex<Vec<Option<u32>>>,
    publication_error: Option<&'static str>,
    storage: MemoryVfs,
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    maximum: usize,
    transfer_hint: Option<u64>,
    file_mode: Option<u32>,
    invalid_count: bool,
    foreign_before_error: bool,
    after_write: std::sync::Mutex<Option<fn(&MemoryVfs)>>,
    writes: std::sync::Mutex<Vec<usize>>,
    releases: std::sync::atomic::AtomicUsize,
    syncs: std::sync::atomic::AtomicUsize,
    sync_supported: bool,
    synchronizations: std::sync::Mutex<Vec<FuseSynchronization>>,
    refuse_payload: Option<FuseWriteOperation>,
    payload_admissions: std::sync::Mutex<Vec<FuseWriteOperation>>,
    move_parent: bool,
    publication: Option<FusePublicationMode>,
    publish_on_release: bool,
    private_payload: bool,
    pending_payload: std::sync::Mutex<Vec<u8>>,
    fail_second_append: bool,
    cancel_after_append: Option<safe_bash_rust::CancellationToken>,
    cancel_after_write: Option<safe_bash_rust::CancellationToken>,
    cancel_after_create: Option<safe_bash_rust::CancellationToken>,
    cancel_after_truncate: Option<safe_bash_rust::CancellationToken>,
    cancel_after_flush: Option<safe_bash_rust::CancellationToken>,
    truncate_gate: Option<safe_bash_rust::CancellationToken>,
    flush_error: bool,
    flushes: std::sync::atomic::AtomicUsize,
    pending_truncate: std::sync::Mutex<Option<(FuseInode, FuseFileHandle)>>,
    cancel_mutation: Option<(&'static str, safe_bash_rust::CancellationToken)>,
}
impl PartialFs {
    fn new(storage: &MemoryVfs) -> Self {
        Self {
            permissions: true,
            creation_modes: Default::default(),
            directory_modes: Default::default(),
            publication_modes: Default::default(),
            publication_error: None,
            storage: storage.clone(),
            inner: storage.fuse(),
            maximum: 257,
            transfer_hint: None,
            file_mode: None,
            invalid_count: false,
            foreign_before_error: false,
            after_write: Default::default(),
            writes: Default::default(),
            releases: 0.into(),
            syncs: 0.into(),
            sync_supported: true,
            synchronizations: Default::default(),
            refuse_payload: None,
            payload_admissions: Default::default(),
            move_parent: false,
            publication: None,
            publish_on_release: false,
            private_payload: false,
            pending_payload: Default::default(),
            fail_second_append: false,
            cancel_after_append: None,
            cancel_after_write: None,
            cancel_after_create: None,
            cancel_after_truncate: None,
            cancel_after_flush: None,
            truncate_gate: None,
            flush_error: false,
            flushes: 0.into(),
            pending_truncate: Default::default(),
            cancel_mutation: None,
        }
    }
}
macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}
impl FuseFileSystem for PartialFs {
    fn publish<'a>(
        &'a self, parent: FuseInode, name: &'a [u8], source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async move {
            self.publication_modes.lock().unwrap().push(options.mode);
            if !self.permissions && options.mode.is_some() {
                return Err("ENOTSUP: publication permissions unavailable".into());
            }
            if let Some(error) = self.publication_error {
                if error == "ECANCELED" {
                    options.mutation.operation.cancel.unwrap().cancel();
                } else {
                    return Err(format!("{error}: publication refused"));
                }
            }
            self.inner.publish(parent, name, source, options).await
        })
    }
    fn mkdir<'a>(
        &'a self, parent: FuseInode, name: &'a [u8], mode: Option<u32>,
        options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            self.directory_modes.lock().unwrap().push(mode);
            if self.permissions { return Err("ENOTSUP: directory creation unavailable".into()); }
            self.inner.mkdir(parent, name, mode, options).await
        })
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move { self.inner.unlink(parent, name, options).await })
    }

    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    delegate! {
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        check_entries(options: &FuseMutationOptions<'_>) -> Result<(), String>;
        same_inode(ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        let mut info = self.inner.file_info(ino, fh, options)?;
        info.publication = self.publication;
        Ok(info)
    }
    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        self.flushes
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if self.flush_error {
            return Err("EAGAIN: conditional publication conflict".into());
        }
        if let Some((pending_ino, pending_fh)) = self.pending_truncate.lock().unwrap().take() {
            assert_eq!((pending_ino, pending_fh), (ino, fh));
            fuse_async::block_on(self.inner.setattr(
                ino,
                &FuseAttributes {
                    size: Some(0),
                    ..Default::default()
                },
                Some(fh),
                &Default::default(),
            ))?;
        }
        let pending = std::mem::take(&mut *self.pending_payload.lock().unwrap());
        if !pending.is_empty() {
            self.inner.append(ino, fh, &pending, &Default::default())?;
        }
        self.inner.flush(ino, fh, options)?;
        if let Some(cancel) = &self.cancel_after_flush {
            cancel.cancel();
        }
        Ok(())
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        if let Some(operation) = options.write_operation {
            self.payload_admissions.lock().unwrap().push(operation);
            if self.refuse_payload == Some(operation) {
                return Err("ENOTSUP: requested payload operation unavailable".into());
            }
        }
        if let Some(request) = options.synchronization {
            self.synchronizations.lock().unwrap().push(request);
            if !self.sync_supported {
                return Err("ENOTSUP: synchronization unavailable".into());
            }
        }
        self.inner.access(ino, mask, options)
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            if let Some(request) = open.synchronization {
                self.synchronizations.lock().unwrap().push(request);
            }
            if open.synchronization.is_some() && !self.sync_supported {
                return Err("ENOTSUP: synchronization unavailable".into());
            }
            if open.write_operation.is_some() && open.write_operation == self.refuse_payload {
                return Err("ENOTSUP: requested payload operation unavailable".into());
            }
            self.inner.open(ino, open, options).await
        })
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        if let Some(("lookup", token)) = &self.cancel_mutation {
            token.cancel();
            return Err("EIO: lookup failed".into());
        }
        let mut entry = self.inner.lookup(parent, name, options)?;
        entry.stat.atomic_publication = false;
        entry.stat.preserve_identity_publication = false;
        entry.stat.permissions = self.permissions;
        Ok(entry)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        if let Some(("getattr", token)) = &self.cancel_mutation {
            token.cancel();
            return Err("EIO: root getattr failed".into());
        }
        let mut stat = self.inner.getattr(ino, fh, options)?;
        if fh.is_some() {
            stat.metadata.preferred_io_block_size = self.transfer_hint;
            if let Some(mode) = self.file_mode { stat.metadata.mode = mode; }
        }
        stat.atomic_publication = false;
        stat.preserve_identity_publication = false;
        stat.permissions = self.permissions;
        Ok(stat)
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            self.creation_modes.lock().unwrap().push(options.mode);
            if let Some(request) = options.synchronization {
                self.synchronizations.lock().unwrap().push(request);
            }
            if options.synchronization.is_some() && !self.sync_supported {
                return Err("ENOTSUP: synchronization unavailable".into());
            }
            if options.write_operation.is_some() && options.write_operation == self.refuse_payload {
                return Err("ENOTSUP: requested payload operation unavailable".into());
            }
            if let Some(("create", cancel)) = &self.cancel_mutation {
                cancel.cancel();
                return Err("EIO: create failed".into());
            }
            if self.move_parent {
                run_fuse_future(rename_fuse_path(
                    &self.storage.fuse(),
                    b"/dir",
                    b"/moved",
                    false,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(mkdir_fuse_path(
                    &self.storage.fuse(),
                    b"/dir",
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
            }
            let created = self.inner.create(parent, name, options).await?;
            if let Some(cancel) = &self.cancel_after_create {
                cancel.cancel();
            }
            Ok(created)
        })
    }
    fn setattr<'a>(
        &'a self,
        ino: FuseInode,
        changes: &'a FuseAttributes,
        fh: Option<FuseFileHandle>,
        options: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move {
            if let Some(("setattr", cancel)) = &self.cancel_mutation {
                cancel.cancel();
                return Err("EIO: truncate failed".into());
            }
            if self.publication.is_some() && changes.size == Some(0) {
                *self.pending_truncate.lock().unwrap() = Some((ino, fh.unwrap()));
                let mut stat = self.inner.getattr(ino, fh, &safe_bash_rust::vfs::fuse::FuseGetattrOptions { operation: options.mutation.operation.clone(), expected: None })?;
                stat.metadata.size = 0;
                if let Some(cancel) = &self.cancel_after_truncate {
                    cancel.cancel();
                }
                if let Some(gate) = &self.truncate_gate {
                    gate.cancelled().await;
                }
                return Ok(stat);
            }
            let mut stat = self.inner.setattr(ino, changes, fh, options).await?;
            stat.metadata.preferred_io_block_size = self.transfer_hint;
            Ok(stat)
        })
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        if self.refuse_payload == Some(FuseWriteOperation::Write) {
            return Err("ENOTSUP: payload unavailable".into());
        }
        self.writes.lock().unwrap().push(bytes.len());
        if self.foreign_before_error {
            run_fuse_future(write_fuse_file(
                &self.storage.fuse(),
                b"/file",
                b"foreign",
                &Default::default(),
            ))
            .unwrap();
            return Err("ENOSPC: refused write".into());
        }
        if self.invalid_count {
            return Ok(bytes.len() + 1);
        }
        if self.private_payload {
            let mut pending = self.pending_payload.lock().unwrap();
            let count = bytes.len().min(self.maximum);
            let offset = offset as usize;
            let length = pending.len().max(offset + count);
            pending.resize(length, 0);
            pending[offset..offset + count].copy_from_slice(&bytes[..count]);
            return Ok(count);
        }
        let count = self.inner.write(
            ino,
            fh,
            offset,
            &bytes[..bytes.len().min(self.maximum)],
            options,
        )?;
        if let Some(after_write) = self.after_write.lock().unwrap().take() {
            after_write(&self.storage);
        }
        if let Some(cancel) = &self.cancel_after_write { cancel.cancel(); }
        Ok(count)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        if self.refuse_payload == Some(FuseWriteOperation::Append) {
            return Err("ENOTSUP: payload unavailable".into());
        }
        if self.private_payload {
            let mut pending = self.pending_payload.lock().unwrap();
            if self.fail_second_append && !pending.is_empty() {
                return Err("ENOSPC: append failed".into());
            }
            let count = bytes.len().min(self.maximum);
            pending.extend_from_slice(&bytes[..count]);
            if let Some(cancel) = &self.cancel_after_append {
                cancel.cancel();
            }
            return Ok(FuseAppendResult {
                count,
                position: Some(
                    run_fuse_future(read_fuse_file(
                        &self.storage.fuse(),
                        b"/file",
                        &Default::default(),
                    ))
                    .unwrap()
                    .len() as u64
                        + pending.len() as u64
                        - count as u64,
                ),
            });
        }
        self.writes.lock().unwrap().push(bytes.len());
        let result = self.inner
            .append(ino, fh, &bytes[..bytes.len().min(self.maximum)], options)?;
        if let Some(cancel) = &self.cancel_after_append { cancel.cancel(); }
        Ok(result)
    }
    fn supports_fsync(&self) -> bool {
        self.sync_supported
    }
    fn fsync(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        if !self.sync_supported {
            return Err("ENOTSUP: synchronization unavailable".into());
        }
        self.syncs
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.fsync(ino, fh, data_only, options)
    }
    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        let pending = self.pending_truncate.lock().unwrap().take();
        if !options.discard && self.publish_on_release && pending.is_some() {
            fuse_async::block_on(self.inner.setattr(
                ino,
                &FuseAttributes {
                    size: Some(0),
                    ..Default::default()
                },
                Some(fh),
                &Default::default(),
            ))?;
        }
        let payload = std::mem::take(&mut *self.pending_payload.lock().unwrap());
        if !options.discard && !payload.is_empty() {
            self.inner.append(ino, fh, &payload, &Default::default())?;
        }
        self.releases
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.release(ino, fh, options)
    }
}

#[test]
fn acquired_transfer_hints_bound_output_writes_and_appends() {
    for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append] {
        for (hint, mode, expected) in [
            (None, 0o100644, 65536),
            (Some(0), 0o100644, 65536),
            (Some(4096), 0o100644, 65536),
            (Some(4194304), 0o100644, 4194304),
            (Some(u64::MAX), 0o100644, 8388608),
            (Some(4194304), 0o020666, 65536),
        ] {
            let storage = MemoryVfs::new();
            run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", b"", &Default::default())).unwrap();
            let mut fs = PartialFs::new(&storage);
            fs.maximum = usize::MAX;
            fs.transfer_hint = hint;
            fs.file_mode = Some(mode);
            let input = vec![7; expected + 1];
            fuse_async::block_on(write_fuse_file(&fs, b"/file", &input, &OpenFuseOutputOptions {
                flag, ..Default::default()
            })).unwrap();
            assert_eq!(*fs.writes.lock().unwrap(), [expected, 1], "hint {hint:?}, mode {mode:o}, flag {flag:?}");
            assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), input);
            assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        }
    }
}

#[test]
fn bounded_output_handles_short_writes_and_atomic_append_counts() {
    for (flag, hint) in [FuseCreateFlag::Write, FuseCreateFlag::Append].into_iter()
        .flat_map(|flag| [None, Some(4194304)].map(|hint| (flag, hint))) {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"prefix",
            &Default::default(),
        ))
        .unwrap();
        let mut fs = PartialFs::new(&storage);
        fs.transfer_hint = hint;
        let bytes: Vec<u8> = (0..70000).map(|n| n as u8).collect();
        fuse_async::block_on(write_fuse_file(
            &fs,
            b"/file",
            &bytes,
            &OpenFuseOutputOptions {
                flag,
                ..Default::default()
            },
        ))
        .unwrap();
        let expected = if flag == FuseCreateFlag::Append {
            [b"prefix".as_slice(), &bytes].concat()
        } else {
            bytes
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            expected
        );
        let writes = fs.writes.lock().unwrap();
        assert!(writes.len() > 2);
        let maximum = if hint.is_some() { 70000 } else { 65536 };
        assert_eq!(writes[0], maximum);
        assert!(writes.iter().all(|size| *size <= maximum));
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
}

#[test]
fn hinted_output_stops_after_a_committed_write_when_cancelled() {
    for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append] {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(&storage.fuse(), b"/file", b"", &Default::default())).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let mut fs = PartialFs::new(&storage);
        fs.maximum = usize::MAX;
        fs.transfer_hint = Some(4194304);
        fs.cancel_after_write = Some(cancel.clone());
        fs.cancel_after_append = Some(cancel.clone());
        let error = fuse_async::block_on(write_fuse_file(&fs, b"/file", &vec![7; 4194305], &OpenFuseOutputOptions {
            flag,
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { cancel: Some(&cancel), ..Default::default() },
                ..Default::default()
            },
            ..Default::default()
        })).unwrap_err();
        assert!(error.starts_with("ECANCELED:"), "{error}");
        assert_eq!(*fs.writes.lock().unwrap(), [4194304]);
        assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), vec![7; 4194304]);
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    }
}

#[test]
fn invalid_counts_stop_output_and_failed_first_write_preserves_foreign_content() {
    for foreign in [false, true] {
        let storage = MemoryVfs::new();
        let mut fs = PartialFs::new(&storage);
        fs.invalid_count = !foreign;
        fs.foreign_before_error = foreign;
        assert!(
            fuse_async::block_on(write_fuse_file(&fs, b"/file", b"data", &Default::default()))
                .unwrap_err()
                .starts_with(if foreign { "ENOSPC:" } else { "EIO:" })
        );
        assert_eq!(fs.writes.lock().unwrap().len(), 1);
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        if foreign {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                b"foreign"
            );
        }
    }
}

#[test]
fn shared_output_flag_fixtures() {
    for row in include_str!("../fixtures/fuse-output.tsv").lines() {
        let values: Vec<_> = row.split('\t').collect();
        let [initial, flag, data, outcome, expected] = values.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        if *initial != "-" {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                initial.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let fs = storage.fuse();
        let flag = match *flag {
            "w" => FuseCreateFlag::Write,
            "wx" => FuseCreateFlag::WriteExclusive,
            "a" => FuseCreateFlag::Append,
            "ax" => FuseCreateFlag::AppendExclusive,
            _ => unreachable!(),
        };
        let result = fuse_async::block_on(write_fuse_file(
            &fs,
            b"/file",
            if *data == "-" { b"" } else { data.as_bytes() },
            &OpenFuseOutputOptions {
                flag,
                ..Default::default()
            },
        ));
        if *outcome == "OK" {
            result.unwrap();
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{outcome}:")),
                "{row}"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            if *expected == "-" {
                b"".as_slice()
            } else {
                expected.as_bytes()
            },
            "{row}"
        );
    }
}

#[test]
fn stream_output_consumes_incrementally_and_cancels_a_pending_source() {
    use std::task::{Context, Poll};
    struct Source {
        first: bool,
        closes: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            if self.first {
                self.first = false;
                Poll::Ready(Some(Ok(b"abc".to_vec())))
            } else {
                Poll::Pending
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.closes
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Poll::Ready(Ok(()))
        }
    }
    for owned in [false, true] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = OpenFuseOutputOptions {
            flag: FuseCreateFlag::WriteExclusive,
            own_cleanup: owned,
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let closes = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut writing = write_fuse_file_stream(
            &fs,
            b"/file",
            Box::new(Source {
                first: true,
                closes: closes.clone(),
            }),
            &options,
        );
        let mut cx = Context::from_waker(std::task::Waker::noop());
        assert!(writing.as_mut().poll(&mut cx).is_pending());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            b"abc"
        );
        cancel.cancel();
        let Poll::Ready(result) = writing.as_mut().poll(&mut cx) else {
            panic!("pending producer ignored cancellation")
        };
        assert!(result.unwrap_err().starts_with("ECANCELED:"));
        assert_eq!(closes.load(std::sync::atomic::Ordering::Relaxed), 1);
        if owned {
            assert!(
                stat_fuse_path(
                    &storage.fuse(),
                    b"/file",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .map(|stat| stat.metadata)
                .is_err()
            );
        } else {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                b"abc"
            );
        }
    }
}

#[test]
fn streaming_output_rechecks_admission_before_empty_and_pending_pulls() {
    use std::sync::{Arc, atomic::{AtomicBool, AtomicUsize, Ordering}};
    use std::task::{Context, Poll, Waker};

    struct Source {
        pending: bool,
        denied: Arc<AtomicBool>,
        pulls: Arc<AtomicUsize>,
        closes: Arc<AtomicUsize>,
    }
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            match self.pulls.fetch_add(1, Ordering::Relaxed) {
                0 => Poll::Ready(Some(Ok(b"prefix".to_vec()))),
                _ if self.pending => Poll::Pending,
                1 => {
                    self.denied.store(true, Ordering::Relaxed);
                    Poll::Ready(Some(Ok(Vec::new())))
                }
                _ => Poll::Ready(None),
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.closes.fetch_add(1, Ordering::Relaxed);
            Poll::Ready(Ok(()))
        }
    }

    for pending in [false, true] {
        for owned in [false, true] {
            let storage = MemoryVfs::new();
            let fs = PartialFs::new(&storage);
            let denied = Arc::new(AtomicBool::new(false));
            let pulls = Arc::new(AtomicUsize::new(0));
            let closes = Arc::new(AtomicUsize::new(0));
            let check = || if denied.load(Ordering::Relaxed) {
                Err("EFBIG: caller budget exhausted".into())
            } else { Ok(()) };
            let options = OpenFuseOutputOptions {
                flag: FuseCreateFlag::WriteExclusive,
                own_cleanup: owned,
                resolution: ResolveFusePathOptions {
                    operation: FuseOptions { check: Some(&check), ..Default::default() },
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut writing = write_fuse_file_stream(&fs, b"/file", Box::new(Source {
                pending, denied: denied.clone(), pulls: pulls.clone(), closes: closes.clone(),
            }), &options);
            let mut cx = Context::from_waker(Waker::noop());
            if pending {
                assert!(writing.as_mut().poll(&mut cx).is_pending());
                denied.store(true, Ordering::Relaxed);
            }
            let Poll::Ready(result) = writing.as_mut().poll(&mut cx) else {
                panic!("pending producer ignored revoked admission");
            };
            assert_eq!(result.unwrap_err(), "EFBIG: caller budget exhausted");
            assert_eq!(pulls.load(Ordering::Relaxed), 2, "producer polled after admission was revoked");
            assert_eq!(closes.load(Ordering::Relaxed), 1);
            assert_eq!(fs.flushes.load(Ordering::Relaxed), 0);
            assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
            if owned {
                assert!(stat_fuse_path(&storage.fuse(), b"/file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            } else {
                assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), b"prefix");
            }
        }
    }
}

#[test]
fn streaming_output_rechecks_admission_while_closing_a_pending_source() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::task::{Context, Poll, Waker};

    struct Source(Option<Vec<u8>>);
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            Poll::Ready(self.0.take().map(Ok))
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Pending
        }
    }
    for owned in [false, true] {
        let storage = MemoryVfs::new();
        let fs = PartialFs::new(&storage);
        let denied = AtomicBool::new(false);
        let check = || if denied.load(Ordering::Relaxed) {
            Err("EFBIG: caller budget exhausted".into())
        } else { Ok(()) };
        let options = OpenFuseOutputOptions {
            flag: FuseCreateFlag::WriteExclusive,
            own_cleanup: owned,
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { check: Some(&check), ..Default::default() },
                ..Default::default()
            },
            ..Default::default()
        };
        let mut writing = write_fuse_file_stream(&fs, b"/file", Box::new(Source(Some(b"prefix".to_vec()))), &options);
        let mut cx = Context::from_waker(Waker::noop());
        assert!(writing.as_mut().poll(&mut cx).is_pending());
        denied.store(true, Ordering::Relaxed);
        let Poll::Ready(result) = writing.as_mut().poll(&mut cx) else {
            panic!("pending source close ignored revoked admission");
        };
        assert_eq!(result.unwrap_err(), "EFBIG: caller budget exhausted");
        assert_eq!(fs.flushes.load(Ordering::Relaxed), 0);
        assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
        if owned {
            assert!(stat_fuse_path(&storage.fuse(), b"/file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        } else {
            assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), b"prefix");
        }
    }
}

#[test]
fn cancellation_during_output_flush_skips_synchronization() {
    struct Source(Option<Vec<u8>>);
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            std::task::Poll::Ready(self.0.take().map(Ok))
        }
        fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> {
            std::task::Poll::Ready(Ok(()))
        }
    }
    for streaming in [false, true] {
        let storage = MemoryVfs::new();
        let cancel = safe_bash_rust::CancellationToken::new();
        let mut fs = PartialFs::new(&storage);
        fs.cancel_after_flush = Some(cancel.clone());
        let options = OpenFuseOutputOptions {
            sync: true,
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { cancel: Some(&cancel), ..Default::default() },
                ..Default::default()
            },
            ..Default::default()
        };
        let result = if streaming {
            fuse_async::block_on(write_fuse_file_stream(
                &fs, b"/file", Box::new(Source(Some(b"data".to_vec()))), &options,
            ))
        } else {
            fuse_async::block_on(write_fuse_file(&fs, b"/file", b"data", &options))
        };
        assert!(result.unwrap_err().starts_with("ECANCELED:"));
        assert_eq!(fs.flushes.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(fs.syncs.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(run_fuse_future(read_fuse_file(
            &storage.fuse(), b"/file", &Default::default(),
        )).unwrap(), b"data");
    }
}

#[test]
fn explicit_synchronization_precedes_release() {
    let storage = MemoryVfs::new();
    let fs = PartialFs::new(&storage);
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/file",
        b"data",
        &OpenFuseOutputOptions {
            sync: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(fs.syncs.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
}

#[test]
fn complete_stream_output_appends_chunks_then_flushes_and_synchronizes() {
    use std::task::{Context, Poll};
    struct Chunks(std::collections::VecDeque<Vec<u8>>);
    impl FuseByteSource for Chunks {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            Poll::Ready(self.0.pop_front().map(Ok))
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"prefix",
        &Default::default(),
    ))
    .unwrap();
    let fs = PartialFs::new(&storage);
    let source = Chunks([b"abc".to_vec(), b"+".to_vec()].into());
    fuse_async::block_on(write_fuse_file_stream(
        &fs,
        b"/file",
        Box::new(source),
        &OpenFuseOutputOptions {
            flag: FuseCreateFlag::Append,
            sync: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"prefixabc+"
    );
    assert_eq!(fs.syncs.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
}

#[test]
fn pending_output_close_is_cancellable_and_owned_creation_is_removed() {
    use std::task::{Context, Poll};
    struct PendingClose;
    impl FuseByteSource for PendingClose {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            Poll::Ready(None)
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Pending
        }
    }
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let cancel = safe_bash_rust::CancellationToken::new();
    let options = OpenFuseOutputOptions {
        flag: FuseCreateFlag::WriteExclusive,
        own_cleanup: true,
        resolution: ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            },
            ..Default::default()
        },
        ..Default::default()
    };
    let mut writing = write_fuse_file_stream(&fs, b"/file", Box::new(PendingClose), &options);
    let mut cx = Context::from_waker(std::task::Waker::noop());
    assert!(writing.as_mut().poll(&mut cx).is_pending());
    cancel.cancel();
    let Poll::Ready(result) = writing.as_mut().poll(&mut cx) else {
        panic!("pending close ignored cancellation")
    };
    assert!(result.unwrap_err().starts_with("ECANCELED:"));
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
}

#[test]
fn absent_optional_flush_keeps_successful_normal_and_owned_writes() {
    for owned in [false, true] {
        let storage = MemoryVfs::new();
        let fs = PartialFs::new(&storage);
        fuse_async::block_on(write_fuse_file(
            &fs,
            b"/file",
            b"data",
            &OpenFuseOutputOptions {
                own_cleanup: owned,
                flag: FuseCreateFlag::WriteExclusive,
                ..Default::default()
            },
        ))
        .unwrap();
        fuse_async::block_on(fs.destroy()).unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            b"data"
        );
    }
}

#[test]
fn unsupported_output_operation_refuses_before_create_truncate_or_source_pull() {
    struct Untouched;
    impl FuseByteSource for Untouched {
        fn poll_next(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            panic!("source must not be pulled");
        }
        fn poll_close(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), String>> {
            panic!("source was not acquired");
        }
    }
    for (existing, synchronize) in [(false, false), (false, true), (true, false), (true, true)] {
        let storage = MemoryVfs::new();
        if existing {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"old",
                &Default::default(),
            ))
            .unwrap();
        }
        let mut fs = PartialFs::new(&storage);
        fs.sync_supported = false;
        fs.refuse_payload = (!synchronize).then_some(FuseWriteOperation::Write);
        let options = OpenFuseOutputOptions {
            sync: synchronize,
            ..Default::default()
        };
        assert!(
            fuse_async::block_on(write_fuse_file(&fs, b"/file", b"new", &options))
                .unwrap_err()
                .starts_with("ENOTSUP:")
        );
        if existing {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                b"old"
            );
        } else {
            assert!(stat_fuse_path(&storage.fuse(), b"/file", &Default::default()).is_err());
        }
        assert!(
            fuse_async::block_on(write_fuse_file_stream(
                &fs,
                b"/file",
                Box::new(Untouched),
                &options
            ))
            .unwrap_err()
            .starts_with("ENOTSUP:")
        );
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 0);
    }
}

#[test]
fn ordinary_create_follows_retained_parent_through_ancestor_rename() {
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
    let mut fs = PartialFs::new(&storage);
    fs.move_parent = true;
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/dir/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/moved/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
    assert!(stat_fuse_path(&storage.fuse(), b"/dir/file", &Default::default()).is_err());
}

#[test]
fn output_acquisition_failures_yield_to_concurrent_cancellation() {
    for operation in ["create", "setattr", "lookup", "getattr"] {
        let storage = MemoryVfs::new();
        if operation == "setattr" {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"old",
                &Default::default(),
            ))
            .unwrap();
        }
        let mut fs = PartialFs::new(&storage);
        let cancel = safe_bash_rust::CancellationToken::new();
        fs.cancel_mutation = Some((operation, cancel.clone()));
        let error = fuse_async::block_on(write_fuse_file(
            &fs,
            b"/file",
            b"new",
            &OpenFuseOutputOptions {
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
        .unwrap_err();
        assert!(error.starts_with("ECANCELED:"), "{operation}: {error}");
        assert_eq!(
            fs.releases.load(std::sync::atomic::Ordering::Relaxed),
            usize::from(operation == "setattr")
        );
        if operation == "setattr" {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                b"old"
            );
        } else {
            assert!(stat_fuse_path(&storage.fuse(), b"/file", &Default::default()).is_err());
        }
    }
}

#[test]
fn cancelled_output_creation_retires_acquisitions_and_owned_cleanup() {
    for (flag, own_cleanup) in [
        (FuseCreateFlag::Write, false),
        (FuseCreateFlag::Append, false),
        (FuseCreateFlag::WriteExclusive, false),
        (FuseCreateFlag::AppendExclusive, false),
        (FuseCreateFlag::WriteExclusive, true),
        (FuseCreateFlag::AppendExclusive, true),
    ] {
        let storage = MemoryVfs::new();
        let mut fs = PartialFs::new(&storage);
        let cancel = safe_bash_rust::CancellationToken::new();
        fs.cancel_after_create = Some(cancel.clone());
        let result = fuse_async::block_on(open_fuse_output(&fs, b"/file", &OpenFuseOutputOptions {
            flag,
            own_cleanup,
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { cancel: Some(&cancel), ..Default::default() },
                ..Default::default()
            },
            ..Default::default()
        }));
        let error = match result {
            Err(error) => error,
            Ok(_) => panic!("cancelled creation returned an output handle"),
        };
        assert!(error.starts_with("ECANCELED:"), "{error}");
        assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert!(fs.writes.lock().unwrap().is_empty());
        let raw = storage.fuse();
        if own_cleanup {
            assert!(raw.lookup(raw.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        } else {
            let entry = raw.lookup(raw.root(), b"file", &Default::default()).unwrap();
            assert_eq!(entry.stat.metadata.size, 0);
            raw.forget(entry.ino, 1).unwrap();
            assert!(raw.getattr(entry.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        }
    }
}

#[test]
fn output_requests_payload_support_before_create_or_truncate() {
    for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append] {
        for exists in [true, false] {
            for data in [b"new".as_slice(), b""] {
                let storage = MemoryVfs::new();
                if exists {
                    run_fuse_future(write_fuse_file(
                        &storage.fuse(),
                        b"/file",
                        b"original",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let mut fs = PartialFs::new(&storage);
                fs.refuse_payload = Some(match flag {
                    FuseCreateFlag::Write => FuseWriteOperation::Write,
                    FuseCreateFlag::Append => FuseWriteOperation::Append,
                    _ => unreachable!(),
                });
                let error = fuse_async::block_on(write_fuse_file(
                    &fs,
                    b"/file",
                    data,
                    &OpenFuseOutputOptions {
                        flag,
                        ..Default::default()
                    },
                ))
                .unwrap_err();
                assert!(error.starts_with("ENOTSUP:"), "{error}");
                if exists {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &storage.fuse(),
                            b"/file",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"original"
                    );
                } else {
                    assert!(
                        stat_fuse_path(
                            &storage.fuse(),
                            b"/file",
                            &ResolveFusePathOptions {
                                follow_final: false,
                                ..Default::default()
                            }
                        )
                        .map(|stat| stat.metadata)
                        .unwrap_err()
                        .starts_with("ENOENT:")
                    );
                }
                assert_eq!(fs.releases.load(std::sync::atomic::Ordering::Relaxed), 0);
            }
        }
    }
}

#[test]
fn mixed_mount_sync_checks_the_destination_before_effects() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    struct Source {
        data: Option<Vec<u8>>,
        pulls: Arc<AtomicUsize>,
        closes: Arc<AtomicUsize>,
    }
    impl FuseByteSource for Source {
        fn poll_next(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            self.pulls.fetch_add(1, Ordering::Relaxed);
            std::task::Poll::Ready(self.data.take().map(Ok))
        }
        fn poll_close(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), String>> {
            self.closes.fetch_add(1, Ordering::Relaxed);
            std::task::Poll::Ready(Ok(()))
        }
    }
    for nested in [false, true] {
        for existing in [false, true] {
            let root = MemoryVfs::new();
            let unsupported = MemoryVfs::new();
            if existing {
                for path in ["/file", "/stream"] {
                    run_fuse_future(async {
                        let fixture_fs = root.fuse();
                        let fixture_path = path;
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
                    run_fuse_future(async {
                        let fixture_fs = unsupported.fuse();
                        let fixture_path = path;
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
                }
            }
            let supported = Arc::new(PartialFs::new(&root));
            let mut unavailable = PartialFs::new(&unsupported);
            unavailable.sync_supported = false;
            let unavailable = Arc::new(unavailable);
            let inner = Arc::new(
                MountFuse::new(vec![
                    FuseMount {
                        path: "/".into(),
                        core: supported.clone(),
                        read_only: false,
                    },
                    FuseMount {
                        path: "/no-sync".into(),
                        core: unavailable.clone(),
                        read_only: false,
                    },
                ])
                .unwrap(),
            );
            let fs: Arc<dyn FuseFileSystem> = if nested {
                Arc::new(
                    MountFuse::new(vec![
                        FuseMount {
                            path: "/".into(),
                            core: Arc::new(MemoryVfs::new().fuse()),
                            read_only: false,
                        },
                        FuseMount {
                            path: "/outer".into(),
                            core: inner.clone(),
                            read_only: false,
                        },
                    ])
                    .unwrap(),
                )
            } else {
                inner.clone()
            };
            let prefix = if nested { "/outer" } else { "" };
            let mut supported_parent = resolve_fuse_path(
                fs.as_ref(),
                format!("{prefix}/").as_bytes(),
                &Default::default(),
            )
            .unwrap();
            let mut unsupported_parent = resolve_fuse_path(
                fs.as_ref(),
                format!("{prefix}/no-sync").as_bytes(),
                &Default::default(),
            )
            .unwrap();
            for synchronization in [FuseSynchronization::Data, FuseSynchronization::All] {
                let admission = FuseAccessOptions {
                    synchronization: Some(synchronization),
                    ..Default::default()
                };
                fs.access(supported_parent.entry.ino, 2, &admission)
                    .unwrap();
                assert!(
                    fs.access(unsupported_parent.entry.ino, 2, &admission)
                        .unwrap_err()
                        .starts_with("ENOTSUP:")
                );
            }
            supported_parent.forget().unwrap();
            unsupported_parent.forget().unwrap();
            let options = OpenFuseOutputOptions {
                sync: true,
                ..Default::default()
            };
            assert!(
                fuse_async::block_on(write_fuse_file(
                    fs.as_ref(),
                    format!("{prefix}/no-sync/file").as_bytes(),
                    b"new",
                    &options
                ))
                .unwrap_err()
                .starts_with("ENOTSUP:")
            );
            if existing {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &unsupported.fuse(),
                        b"/file",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"old"
                );
            } else {
                assert!(
                    stat_fuse_path(&unsupported.fuse(), b"/file", &Default::default()).is_err()
                );
            }
            let pulls = Arc::new(AtomicUsize::new(0));
            let closes = Arc::new(AtomicUsize::new(0));
            let source = || {
                Box::new(Source {
                    data: Some(b"new".to_vec()),
                    pulls: pulls.clone(),
                    closes: closes.clone(),
                })
            };
            assert!(
                fuse_async::block_on(write_fuse_file_stream(
                    fs.as_ref(),
                    format!("{prefix}/no-sync/stream").as_bytes(),
                    source(),
                    &options
                ))
                .unwrap_err()
                .starts_with("ENOTSUP:")
            );
            if existing {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &unsupported.fuse(),
                        b"/stream",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"old"
                );
            } else {
                assert!(
                    stat_fuse_path(&unsupported.fuse(), b"/stream", &Default::default()).is_err()
                );
            }
            assert_eq!(pulls.load(Ordering::Relaxed), 0);
            assert_eq!(closes.load(Ordering::Relaxed), 0);
            assert!(unavailable.writes.lock().unwrap().is_empty());
            assert_eq!(unavailable.releases.load(Ordering::Relaxed), 0);
            fuse_async::block_on(write_fuse_file(
                fs.as_ref(),
                format!("{prefix}/file").as_bytes(),
                b"new",
                &options,
            ))
            .unwrap();
            fuse_async::block_on(write_fuse_file_stream(
                fs.as_ref(),
                format!("{prefix}/stream").as_bytes(),
                source(),
                &options,
            ))
            .unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(&root.fuse(), b"/file", &Default::default()))
                    .unwrap(),
                b"new"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &root.fuse(),
                    b"/stream",
                    &Default::default()
                ))
                .unwrap(),
                b"new"
            );
            assert_eq!(pulls.load(Ordering::Relaxed), 2);
            assert_eq!(closes.load(Ordering::Relaxed), 1);
            assert_eq!(supported.syncs.load(Ordering::Relaxed), 2);
            let mut parent = resolve_fuse_path(
                fs.as_ref(),
                format!("{prefix}/").as_bytes(),
                &Default::default(),
            )
            .unwrap();
            let created = fuse_async::block_on(fs.create(
                parent.entry.ino,
                b"admission",
                &FuseCreateOptions {
                    synchronization: Some(FuseSynchronization::Data),
                    flag: FuseCreateFlag::WriteExclusive,
                    ..Default::default()
                },
            ))
            .unwrap();
            let opened = fuse_async::block_on(fs.open(
                created.entry.ino,
                &FuseOpenOptions {
                    synchronization: Some(FuseSynchronization::All),
                    access: FuseAccess::Read,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            fs.release(created.entry.ino, opened, &Default::default())
                .unwrap();
            fs.release(created.entry.ino, created.fh, &Default::default())
                .unwrap();
            fs.forget(created.entry.ino, 1).unwrap();
            parent.forget().unwrap();
            assert_eq!(
                *supported.synchronizations.lock().unwrap(),
                [
                    FuseSynchronization::Data,
                    FuseSynchronization::All,
                    FuseSynchronization::All,
                    FuseSynchronization::All,
                    FuseSynchronization::Data,
                    FuseSynchronization::All
                ]
            );
            fuse_async::block_on(fs.destroy()).unwrap();
            fuse_async::block_on(inner.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_payload_admission_uses_the_upper_destination_before_copy_up() {
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::Arc;
    for operation in [FuseWriteOperation::Write, FuseWriteOperation::Append] {
        let lower = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/parent",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = lower.fuse();
            let fixture_path = "/parent/file";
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
        let upper = MemoryVfs::new();
        let mut destination = PartialFs::new(&upper);
        destination.refuse_payload = Some(operation);
        let destination = Arc::new(destination);
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), destination.clone()).unwrap();
        let parent = fs
            .lookup(fs.root(), b"parent", &Default::default())
            .unwrap();
        let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
        let error = fs
            .access(
                file.ino,
                2,
                &FuseAccessOptions {
                    write_operation: Some(operation),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(error.starts_with("ENOTSUP:"), "{error}");
        assert_eq!(*destination.payload_admissions.lock().unwrap(), [operation]);
        assert!(stat_fuse_path(&upper.fuse(), b"/parent", &Default::default()).is_err());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &lower.fuse(),
                b"/parent/file",
                &Default::default()
            ))
            .unwrap(),
            b"original"
        );
        fs.forget(file.ino, 1).unwrap();
        fs.forget(parent.ino, 1).unwrap();
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn conditional_truncation_publishes_before_returning_through_views() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::{Arc, atomic::Ordering};
    for view in ["direct", "mount", "overlay"] {
        for fail in [false, true] {
            let storage = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let mut provider = PartialFs::new(&storage);
            provider.publication = Some(FusePublicationMode::Conditional);
            provider.flush_error = fail;
            let provider = Arc::new(provider);
            let fs: Arc<dyn FuseFileSystem> = match view {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: provider.clone(),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => Arc::new(
                    OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), provider.clone()).unwrap(),
                ),
                _ => provider.clone(),
            };
            let opened =
                fuse_async::block_on(open_fuse_output(fs.as_ref(), b"/file", &Default::default()));
            if fail {
                assert!(
                    matches!(opened, Err(ref reason) if reason.starts_with("EAGAIN:")),
                    "{view} accepted a conflicting truncation"
                );
                assert_eq!(provider.releases.load(Ordering::Relaxed), 1);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &storage.fuse(),
                        b"/file",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"original"
                );
            } else {
                let mut file = opened.unwrap();
                assert_eq!(provider.flushes.load(Ordering::Relaxed), 1, "{view}");
                assert_eq!(file.path.entry.stat.metadata.size, 0);
                assert_eq!(
                    file.path.entry.stat.revision,
                    fs.getattr(file.path.entry.ino, Some(file.fh), &Default::default())
                        .unwrap()
                        .revision
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &storage.fuse(),
                        b"/file",
                        &Default::default()
                    ))
                    .unwrap(),
                    b""
                );
                file.release(&Default::default()).unwrap();
            }
            assert_eq!(provider.flushes.load(Ordering::Relaxed), 1);
            fuse_async::block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn failed_and_dropped_conditional_opens_discard_only_private_changes() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::{Arc, atomic::Ordering};
    for (view, action) in ["direct", "mount", "overlay"]
        .into_iter()
        .flat_map(|view| ["cancel", "drop", "committed"].map(|action| (view, action)))
    {
        let storage = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/file",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let mut provider = PartialFs::new(&storage);
        provider.publication = Some(FusePublicationMode::Conditional);
        provider.publish_on_release = true;
        match action {
            "cancel" => provider.cancel_after_truncate = Some(cancel.clone()),
            "drop" => provider.truncate_gate = Some(safe_bash_rust::CancellationToken::new()),
            _ => provider.cancel_after_flush = Some(cancel.clone()),
        }
        let provider = Arc::new(provider);
        let fs: Arc<dyn FuseFileSystem> = match view {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: provider.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(
                OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), provider.clone()).unwrap(),
            ),
            _ => provider.clone(),
        };
        let options = OpenFuseOutputOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        if action == "drop" {
            let mut pending = Box::pin(open_fuse_output(fs.as_ref(), b"/file", &options));
            assert!(
                pending
                    .as_mut()
                    .poll(&mut std::task::Context::from_waker(std::task::Waker::noop()))
                    .is_pending()
            );
            drop(pending);
        } else {
            let result = fuse_async::block_on(open_fuse_output(fs.as_ref(), b"/file", &options));
            assert!(matches!(result, Err(ref reason) if reason.starts_with("ECANCELED:")));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            if action == "committed" {
                b"".as_slice()
            } else {
                b"original"
            },
            "{view}/{action} discarded the wrong changes"
        );
        assert_eq!(provider.releases.load(Ordering::Relaxed), 1);
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn failed_and_dropped_output_discards_private_payload_through_views() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::{
        sync::{Arc, atomic::Ordering},
        task::{Context, Poll},
    };
    struct Source {
        first: bool,
        action: &'static str,
    }
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            if self.first {
                self.first = false;
                return Poll::Ready(Some(Ok(b"private".to_vec())));
            }
            match self.action {
                "source" => Poll::Ready(Some(Err("EIO: source failed".into()))),
                "drop" => Poll::Pending,
                _ => Poll::Ready(None),
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }
    for view in ["direct", "mount", "overlay"] {
        for action in [
            "flush",
            "write",
            "source",
            "cancel",
            "drop",
            "success",
            "committed",
        ] {
            let storage = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let cancel = safe_bash_rust::CancellationToken::new();
            let mut provider = PartialFs::new(&storage);
            provider.publication = Some(FusePublicationMode::Conditional);
            provider.private_payload = action != "committed";
            provider.flush_error = action == "flush";
            provider.fail_second_append = action == "write";
            if action == "write" {
                provider.maximum = 2;
            }
            if action == "cancel" {
                provider.cancel_after_append = Some(cancel.clone());
            }
            let provider = Arc::new(provider);
            let fs: Arc<dyn FuseFileSystem> = match view {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: provider.clone(),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => Arc::new(
                    OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), provider.clone()).unwrap(),
                ),
                _ => provider.clone(),
            };
            let options = OpenFuseOutputOptions {
                flag: FuseCreateFlag::Append,
                resolution: ResolveFusePathOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                ..Default::default()
            };
            let result = if matches!(action, "flush" | "write" | "success") {
                fuse_async::block_on(write_fuse_file(fs.as_ref(), b"/file", b"private", &options))
            } else {
                let mut future = write_fuse_file_stream(
                    fs.as_ref(),
                    b"/file",
                    Box::new(Source {
                        first: true,
                        action: if action == "committed" {
                            "source"
                        } else {
                            action
                        },
                    }),
                    &options,
                );
                if action == "drop" {
                    assert!(
                        future
                            .as_mut()
                            .poll(&mut Context::from_waker(std::task::Waker::noop()))
                            .is_pending()
                    );
                    drop(future);
                    Err("dropped".into())
                } else {
                    fuse_async::block_on(future)
                }
            };
            assert_eq!(
                result.is_ok(),
                action == "success",
                "{view}/{action}: {result:?}"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                if matches!(action, "success" | "committed") {
                    b"originalprivate".as_slice()
                } else {
                    b"original"
                },
                "{view}/{action} published rejected private bytes"
            );
            assert_eq!(provider.releases.load(Ordering::Relaxed), 1);
            fuse_async::block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn view_teardown_discards_private_writes_but_explicit_release_publishes() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::sync::{Arc, atomic::Ordering};
    for view in ["mount", "overlay"] {
        for action in ["destroy", "drop", "release"] {
            let storage = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/file",
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let mut provider = PartialFs::new(&storage);
            provider.publication = Some(FusePublicationMode::Conditional);
            provider.private_payload = true;
            let provider = Arc::new(provider);
            let fs: Box<dyn FuseFileSystem> = if view == "mount" {
                Box::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: provider.clone(),
                        read_only: false,
                    }])
                    .unwrap(),
                )
            } else {
                Box::new(
                    OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), provider.clone()).unwrap(),
                )
            };
            let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
            let fh = fuse_async::block_on(fs.open(
                file.ino,
                &FuseOpenOptions {
                    access: FuseAccess::Write,
                    special: None,
                    synchronization: None,
                    write_operation: Some(FuseWriteOperation::Append),
                },
                &Default::default(),
            ))
            .unwrap();
            fs.append(file.ino, fh, b"private", &Default::default())
                .unwrap();
            fs.forget(file.ino, 1).unwrap();
            match action {
                "destroy" => fuse_async::block_on(fs.destroy()).unwrap(),
                "release" => fs.release(file.ino, fh, &Default::default()).unwrap(),
                _ => {}
            }
            drop(fs);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                if action == "release" {
                    b"originalprivate".as_slice()
                } else {
                    b"original"
                },
                "{view}/{action}"
            );
            assert_eq!(provider.releases.load(Ordering::Relaxed), 1);
        }
    }
}

#[test]
fn buffered_outputs_keep_truncation_and_payload_private_through_views() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use std::{
        sync::{Arc, atomic::Ordering},
        task::{Context, Poll},
    };
    struct Source {
        first: bool,
        action: &'static str,
        storage: MemoryVfs,
        cancel: safe_bash_rust::CancellationToken,
    }
    impl FuseByteSource for Source {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &self.storage.fuse(),
                    b"/file",
                    &Default::default()
                ))
                .unwrap(),
                b"original"
            );
            if self.first {
                self.first = false;
                return Poll::Ready(Some(Ok(b"new".to_vec())));
            }
            match self.action {
                "source" => Poll::Ready(Some(Err("EIO: producer failed".into()))),
                "cancel" => {
                    self.cancel.cancel();
                    Poll::Pending
                }
                "drop" => Poll::Pending,
                _ => Poll::Ready(None),
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            Poll::Ready(Ok(()))
        }
    }
    for view in ["direct", "mount", "overlay"] {
        for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append] {
            for (publication, action) in [
                (FusePublicationMode::Staged, "success"),
                (FusePublicationMode::Staged, "source"),
                (FusePublicationMode::Staged, "cancel"),
                (FusePublicationMode::Staged, "drop"),
                (FusePublicationMode::Staged, "flush"),
                (FusePublicationMode::Conditional, "success"),
                (FusePublicationMode::Conditional, "source"),
                (FusePublicationMode::Conditional, "cancel"),
                (FusePublicationMode::Conditional, "drop"),
                (FusePublicationMode::Conditional, "flush"),
            ] {
                let storage = MemoryVfs::new();
                run_fuse_future(write_fuse_file(
                    &storage.fuse(),
                    b"/file",
                    b"original",
                    &Default::default(),
                ))
                .unwrap();
                let cancel = safe_bash_rust::CancellationToken::new();
                let mut provider = PartialFs::new(&storage);
                provider.publication = Some(publication);
                provider.private_payload = true;
                provider.flush_error = action == "flush";
                let provider = Arc::new(provider);
                let fs: Arc<dyn FuseFileSystem> = match view {
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: provider.clone(),
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => Arc::new(
                        OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), provider.clone())
                            .unwrap(),
                    ),
                    _ => provider.clone(),
                };
                let mut reader = fuse_async::block_on(open_fuse_file(
                    fs.as_ref(),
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
                assert_eq!(
                    fs.file_info(reader.path.entry.ino, reader.fh, &Default::default())
                        .unwrap()
                        .publication,
                    Some(publication)
                );
                reader.release(&Default::default()).unwrap();
                let options = OpenFuseOutputOptions {
                    flag,
                    resolution: ResolveFusePathOptions {
                        operation: FuseOptions {
                            cancel: Some(&cancel),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut future = write_fuse_file_stream(
                    fs.as_ref(),
                    b"/file",
                    Box::new(Source {
                        first: true,
                        action,
                        storage: storage.clone(),
                        cancel: cancel.clone(),
                    }),
                    &options,
                );
                if action == "drop" {
                    assert!(
                        future
                            .as_mut()
                            .poll(&mut Context::from_waker(std::task::Waker::noop()))
                            .is_pending()
                    );
                    drop(future);
                } else {
                    let result = fuse_async::block_on(future);
                    assert_eq!(
                        result.is_ok(),
                        action == "success",
                        "{view}/{flag:?}/{action}: {result:?}"
                    );
                }
                assert_eq!(
                    provider.flushes.load(Ordering::Relaxed),
                    usize::from(matches!(action, "success" | "flush"))
                );
                let expected: &[u8] = if action != "success" {
                    b"original".as_slice()
                } else if flag == FuseCreateFlag::Write {
                    b"new"
                } else {
                    b"originalnew"
                };
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &storage.fuse(),
                        b"/file",
                        &Default::default()
                    ))
                    .unwrap(),
                    expected,
                    "{view}/{flag:?}/{action}"
                );
                fuse_async::block_on(fs.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn apply_patch_repeated_paths_support_ordinary_publication() {
    use safe_bash_rust::{BackendMode, ExecOptions, Shell, ShellOptions};
    use std::sync::Arc;

    let storage = MemoryVfs::new();
    let fs = Arc::new(PartialFs::new(&storage));
    let mut shell = Shell::new(fs, ShellOptions {
        mode: BackendMode::NativeOnly,
        ..Default::default()
    });
    let result = shell.exec_with_options("apply_patch", ExecOptions {
        stdin: Some("*** Begin Patch\n*** Add File: a\n+first\n*** Update File: a\n@@\n-first\n+second\n*** Delete File: a\n*** Add File: a\n+third\n*** Update File: a\n@@\n-third\n+fourth\n*** End Patch\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat /a").unwrap().stdout, "fourth\n");
}

#[test]
fn apply_patch_ordinary_writes_preserve_aliases_modes_and_live_readers() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    let storage = MemoryVfs::new();
    let inner = storage.fuse();
    run_fuse_future(write_fuse_file(
        &inner,
        b"/file",
        b"old\n",
        &OpenFuseOutputOptions {
            mode: Some(0o640),
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &inner,
        b"/file",
        b"/alias",
        true,
        &Default::default(),
    ))
    .unwrap();
    let before = inner
        .lookup(inner.root(), b"file", &Default::default())
        .unwrap();
    let reader = run_fuse_future(inner.open(
        before.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let fs = Arc::new(PartialFs::new(&storage));
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let body = "x".repeat(70_000);
    let result = shell.exec(&format!(
        "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: /file\n+{body}\n*** Add File: /new\n+new\n*** End Patch\nPATCH"
    )).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let expected = format!("{body}\n").into_bytes();
    assert_eq!(
        run_fuse_future(read_fuse_file(&inner, b"/alias", &Default::default(),)).unwrap(),
        expected
    );
    assert_eq!(
        inner
            .read(before.ino, reader, 0, expected.len(), &Default::default(),)
            .unwrap(),
        expected
    );
    let after = inner
        .lookup(inner.root(), b"file", &Default::default())
        .unwrap();
    assert_eq!(after.ino, before.ino);
    assert_eq!(after.stat.metadata.mode, before.stat.metadata.mode);
    let new = inner
        .lookup(inner.root(), b"new", &Default::default())
        .unwrap();
    assert_eq!(new.stat.metadata.mode, 0o100644);
    assert_eq!(
        run_fuse_future(read_fuse_file(&inner, b"/new", &Default::default(),)).unwrap(),
        b"new\n"
    );
    let writes = fs.writes.lock().unwrap();
    assert_eq!(writes[0], 65_536);
    assert!(writes.len() > 2);
    assert!(writes.iter().all(|size| *size <= 65_536));
    inner
        .release(before.ino, reader, &Default::default())
        .unwrap();
    for ino in [before.ino, after.ino, new.ino] {
        inner.forget(ino, 1).unwrap();
    }
}

#[test]
fn apply_patch_ordinary_failure_keeps_prefix_and_stops_later_targets() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_file_bytes: 400,
        ..Default::default()
    })
    .unwrap();
    for path in [b"/file".as_slice(), b"/later"] {
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            path,
            b"old\n",
            &Default::default(),
        ))
        .unwrap();
    }
    let fs = Arc::new(PartialFs::new(&storage));
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(&format!(
        "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: /file\n+{}\n*** Add File: /later\n+changed\n*** End Patch\nPATCH",
        "x".repeat(1000),
    )).unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("file too large: /file"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default(),
        ))
        .unwrap(),
        vec![b'x'; 257]
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/later",
            &Default::default(),
        ))
        .unwrap(),
        b"old\n"
    );
    assert_eq!(fs.writes.lock().unwrap().len(), 2);
    assert_eq!(fs.flushes.load(std::sync::atomic::Ordering::Relaxed), 0);
    assert!(fs.releases.load(std::sync::atomic::Ordering::Relaxed) > 0);
}

#[test]
fn apply_patch_move_ordinary_failure_or_source_race_keeps_source() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    for race in [false, true] {
        let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
            max_file_bytes: 400,
            ..Default::default()
        })
        .unwrap();
        for path in [b"/source".as_slice(), b"/destination"] {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                path,
                b"old\n",
                &Default::default(),
            ))
            .unwrap();
        }
        let fs = PartialFs::new(&storage);
        if race {
            *fs.after_write.lock().unwrap() = Some(|storage| {
                run_fuse_future(write_fuse_file(
                    &storage.fuse(),
                    b"/source",
                    b"concurrent\n",
                    &Default::default(),
                ))
                .unwrap();
            });
        }
        let fs = Arc::new(fs);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!(
            "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: /source\n*** Move to: /destination\n@@\n-old\n+{}\n*** End Patch\nPATCH",
            "x".repeat(1000),
        )).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 1);
        assert!(
            result
                .stderr
                .contains(if race { "EAGAIN:" } else { "file too large" }),
            "{}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/source",
                &Default::default(),
            ))
            .unwrap(),
            if race {
                b"concurrent\n".as_slice()
            } else {
                b"old\n"
            }
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/destination",
                &Default::default(),
            ))
            .unwrap(),
            vec![b'x'; 257]
        );
        assert_eq!(fs.flushes.load(std::sync::atomic::Ordering::Relaxed), 0);
    }
}

#[test]
fn apply_patch_ordinary_writes_reject_target_parent_and_other_target_races() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    for race in ["target", "parent", "other"] {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/dir",
            &Default::default(),
        ))
        .unwrap();
        for path in [b"/dir/file".as_slice(), b"/other"] {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                path,
                b"old\n",
                &Default::default(),
            ))
            .unwrap();
        }
        let after_write: fn(&MemoryVfs) = match race {
            "target" => |storage| {
                run_fuse_future(rename_fuse_path(
                    &storage.fuse(),
                    b"/dir/file",
                    b"/retained",
                    false,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &storage.fuse(),
                    b"/dir/file",
                    b"foreign",
                    &Default::default(),
                ))
                .unwrap();
            },
            "parent" => |storage| {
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
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &storage.fuse(),
                    b"/dir/file",
                    b"foreign",
                    &Default::default(),
                ))
                .unwrap();
            },
            _ => |storage| {
                run_fuse_future(write_fuse_file(
                    &storage.fuse(),
                    b"/other",
                    b"foreign",
                    &Default::default(),
                ))
                .unwrap();
            },
        };
        let fs = PartialFs::new(&storage);
        *fs.after_write.lock().unwrap() = Some(after_write);
        let fs = Arc::new(fs);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!(
            "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: /dir/file\n+{}\n*** Add File: /other\n+changed\n*** End Patch\nPATCH",
            "x".repeat(1000),
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{race}");
        assert!(
            result.stderr.contains("EAGAIN:"),
            "{race}: {}",
            result.stderr
        );
        let prefix_path = match race {
            "target" => b"/retained".as_slice(),
            "parent" => b"/moved/file",
            _ => b"/dir/file",
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                prefix_path,
                &Default::default(),
            ))
            .unwrap(),
            vec![b'x'; 257],
            "{race}"
        );
        let foreign_path = if race == "other" {
            b"/other".as_slice()
        } else {
            b"/dir/file"
        };
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                foreign_path,
                &Default::default(),
            ))
            .unwrap(),
            b"foreign",
            "{race}"
        );
        if race != "other" {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/other",
                    &Default::default(),
                ))
                .unwrap(),
                b"old\n",
                "{race}"
            );
        }
        assert_eq!(fs.writes.lock().unwrap().len(), 2, "{race}");
        assert_eq!(
            fs.flushes.load(std::sync::atomic::Ordering::Relaxed),
            0,
            "{race}"
        );
    }
}

#[test]
fn apply_patch_ordinary_output_budget_fails_before_truncation() {
    use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};
    use std::sync::Arc;

    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old\n",
        &Default::default(),
    ))
    .unwrap();
    let fs = Arc::new(PartialFs::new(&storage));
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let result = shell.exec(&format!(
        "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: /file\n+{}\n*** End Patch\nPATCH",
        "x".repeat(1000),
    ));
    let error = match result {
        Ok(output) => {
            assert_ne!(output.exit_code, 0);
            output.stderr
        }
        Err(error) => error,
    };
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default(),
        ))
        .unwrap(),
        b"old\n"
    );
    assert!(fs.writes.lock().unwrap().is_empty());
}


#[test]
fn creation_admission_omits_default_modes_and_refuses_private_effects() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;
    for script in [
        "umask 077; : > /private",
        "umask 077; : >> /private",
        "mkdir -m 0 /private",
        "mkdir -p -m 755 /private/nested",
        "umask 077; mkdir /private",
        "umask 077; mkdir -p /private/nested",
        "mktemp /denied.XXXXXX",
        "mktemp -d /denied.XXXXXX",
        "mktemp",
        "ssh-keygen -t ed25519 -N '' -f /private/id",
        "gpg --batch --passphrase '' --quick-generate-key alpha default default never",
    ] {
        let storage = MemoryVfs::new();
        let mut provider = PartialFs::new(&storage);
        provider.permissions = false;
        let fs = Arc::new(provider);
        let mut shell = Shell::new(fs.clone(), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        let result = shell.exec(script).unwrap();
        assert_ne!(result.exit_code, 0, "{script}: {result:?}");
        assert!(result.stdout.is_empty(), "{script}: {result:?}");
        assert!(fs.creation_modes.lock().unwrap().is_empty(), "{script}");
        assert!(fs.directory_modes.lock().unwrap().is_empty(), "{script}");
    }
    let storage = MemoryVfs::new();
    let mut provider = PartialFs::new(&storage);
    provider.permissions = false;
    let fs = Arc::new(provider);
    let mut shell = Shell::new(fs.clone(), ShellOptions {
        cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
    });
    let result = shell.exec("set -C; printf data > /new; : > /empty; mkdir -p /parent/child").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(*fs.creation_modes.lock().unwrap(), [None, None]);
    assert_eq!(*fs.directory_modes.lock().unwrap(), [None, None]);
    let result = shell.exec("printf replaced > /new").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(run_fuse_future(read_fuse_file(&storage.fuse(), b"/new", &Default::default())).unwrap(), b"data");
}

#[test]
fn mkdir_omits_modes_without_provider_permissions() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    for script in [
        "mkdir /parent; mkdir /parent/child",
        "mkdir -p /parent/child",
        "mkdir -pv /parent/child",
        "env mkdir -p /parent/child",
    ] {
        let storage = MemoryVfs::new();
        let mut provider = PartialFs::new(&storage);
        provider.permissions = false;
        let fs = Arc::new(provider);
        let mut shell = Shell::new(fs.clone(), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(*fs.directory_modes.lock().unwrap(), [None, None], "{script}");
        let created = stat_fuse_path(&storage.fuse(), b"/parent/child", &Default::default()).unwrap();
        assert_eq!(created.metadata.kind, VfsEntryKind::Directory, "{script}");
    }
}

#[test]
fn compression_publication_respects_permission_capability_and_preserves_failures() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::{Arc, atomic::Ordering};

    for permissions in [true, false] {
        for error in [None, Some("EACCES"), Some("ENOTSUP"), Some("ECANCELED")] {
            for keep in [true, false] {
                for decompress in [true, false] {
                    let storage = MemoryVfs::new();
                    let (input, output, data) = if decompress {
                        (
                            "/source.gz",
                            "/source",
                            safe_bash_rust::commands::codecs::gzip_compress(b"data\0"),
                        )
                    } else {
                        ("/source", "/source.gz", b"data\0".to_vec())
                    };
                    run_fuse_future(write_fuse_file(
                        &storage.fuse(),
                        input.as_bytes(),
                        &data,
                        &OpenFuseOutputOptions {
                            mode: Some(0o755),
                            ..Default::default()
                        },
                    ))
                    .unwrap();
                    if error.is_some() {
                        run_fuse_future(write_fuse_file(
                            &storage.fuse(),
                            output.as_bytes(),
                            b"existing",
                            &OpenFuseOutputOptions {
                                mode: Some(0o640),
                                ..Default::default()
                            },
                        ))
                        .unwrap();
                    }
                    let initial_entries = read_fuse_directory(&storage.fuse(), b"/", &Default::default()).unwrap().len();
                    let mut provider = PartialFs::new(&storage);
                    provider.permissions = permissions;
                    provider.publication_error = error;
                    let fs = Arc::new(provider);
                    let mut shell = Shell::new(
                        fs.clone(),
                        ShellOptions {
                            cwd: Some("/".into()),
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    let result = shell.exec(&format!(
                        "gzip -f {} {} {input}",
                        if keep { "-k" } else { "" },
                        if decompress { "-d" } else { "" }
                    ));
                    assert_eq!(
                        *fs.publication_modes.lock().unwrap(),
                        [permissions.then_some(0o755)]
                    );
                    assert_eq!(fs.releases.load(Ordering::Relaxed), 1);
                    if let Some(error) = error {
                        let diagnostic = match result {
                            Ok(result) => {
                                assert_ne!(result.exit_code, 0);
                                result.stderr
                            }
                            Err(error) => error,
                        };
                        assert!(
                            diagnostic.contains(if error == "ECANCELED" {
                                "cancel"
                            } else {
                                error
                            }),
                            "{diagnostic}"
                        );
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                &storage.fuse(),
                                input.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            data
                        );
                        assert_eq!(
                            stat_fuse_path(&storage.fuse(), input.as_bytes(), &Default::default())
                                .unwrap()
                                .metadata
                                .mode
                                & 0o777,
                            0o755
                        );
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                &storage.fuse(),
                                output.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            b"existing"
                        );
                        assert_eq!(
                            stat_fuse_path(&storage.fuse(), output.as_bytes(), &Default::default())
                                .unwrap()
                                .metadata
                                .mode
                                & 0o777,
                            0o640
                        );
                    } else {
                        let result = result.unwrap();
                        assert_eq!(result.exit_code, 0, "{result:?}");
                        let bytes = run_fuse_future(read_fuse_file(
                            &storage.fuse(),
                            output.as_bytes(),
                            &Default::default(),
                        ))
                        .unwrap();
                        assert_eq!(
                            if decompress {
                                bytes
                            } else {
                                safe_bash_rust::commands::codecs::gzip_decompress(&bytes).unwrap()
                            },
                            b"data\0"
                        );
                        assert_eq!(
                            stat_fuse_path(&storage.fuse(), input.as_bytes(), &Default::default())
                                .is_ok(),
                            keep
                        );
                    }
                    assert_eq!(
                        read_fuse_directory(&storage.fuse(), b"/", &Default::default())
                            .unwrap()
                            .len(),
                        initial_entries + usize::from(keep && error.is_none())
                    );
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn patch_ordinary_backups_preserve_source_mode_when_created_or_replaced() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;

    for mode in [0o600, 0o640, 0o644, 0o755] {
        for existing in [false, true] {
            for atomic in ["", "--atomic"] {
                let storage = MemoryVfs::new();
                let inner = storage.fuse();
                for (path, bytes, mode) in [
                    (b"/target".as_slice(), b"old\n".as_slice(), mode),
                    (b"/target.orig", b"previous backup\n", 0o666),
                ] {
                    if path == b"/target.orig" && !existing {
                        continue;
                    }
                    run_fuse_future(write_fuse_file(
                        &inner,
                        path,
                        bytes,
                        &OpenFuseOutputOptions {
                            mode: Some(mode),
                            ..Default::default()
                        },
                    ))
                    .unwrap();
                }
                let fs = Arc::new(PartialFs::new(&storage));
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell.exec(&format!(
                    "patch -s -b {atomic} target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\nPATCH"
                )).unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                for (path, expected) in [
                    (b"/target".as_slice(), b"new\n"),
                    (b"/target.orig", b"old\n"),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&inner, path, &Default::default())).unwrap(),
                        expected
                    );
                    assert_eq!(
                        stat_fuse_path(&inner, path, &Default::default())
                            .unwrap()
                            .metadata
                            .mode
                            & 0o7777,
                        mode
                    );
                }
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}
