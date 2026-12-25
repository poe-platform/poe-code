use crate::vfs::fuse::*;

/// Apply each command's umask without changing retained filesystem authority.
pub(super) struct CommandFuse<'a> {
    pub(super) inner: &'a dyn FuseFileSystem,
    pub(super) mask: u32,
}

impl CommandFuse<'_> {
    fn creation_mode(&self, parent: FuseInode, mode: Option<u32>, default_mode: u32, operation: &FuseOptions<'_>) -> Result<Option<u32>, String> {
        if mode.is_some() { return Ok(mode); }
        let parent = self.inner.getattr(parent, None, &FuseGetattrOptions {
            operation: operation.clone(), expected: None,
        })?;
        Ok(parent.permissions.then_some(default_mode & !self.mask))
    }
}

impl FuseFileSystem for CommandFuse<'_> {
    fn same_inode(&self, ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String> {
        self.inner.same_inode(ino, other, options)
    }
    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        self.inner.storage_identity(ino, options)
    }
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn supports_atomic_observations(&self) -> bool {
        self.inner.supports_atomic_observations()
    }
    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        self.inner.observe(condition)
    }
    fn path_limits(&self) -> Option<FusePathLimits> {
        self.inner.path_limits()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn lookup(&self, parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        self.inner.lookup(parent, name, options)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.inner.forget(ino, count)
    }
    fn access(&self, ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String> {
        self.inner.access(ino, mask, options)
    }
    fn getattr(&self, ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String> {
        self.inner.getattr(ino, fh, options)
    }
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.getpath(ino, options)
    }
    fn open_snapshot<'a>(&'a self, ino: FuseInode, options: &'a FuseOptions<'a>) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open_snapshot(ino, options)
    }
    fn open_read_range<'a>(&'a self, ino: FuseInode, start: u64, end_exclusive: Option<u64>, options: &'a FuseOptions<'a>) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open_read_range(ino, start, end_exclusive, options)
    }
    fn open<'a>(&'a self, ino: FuseInode, open: &'a FuseOpenOptions, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn set_noatime(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.set_noatime(ino, fh, options)
    }
    fn file_info(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String> {
        self.inner.file_info(ino, fh, options)
    }
    fn seek_end(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String> {
        self.inner.seek_end(ino, fh, options)
    }
    fn probe_read(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String> {
        self.inner.probe_read(ino, fh, options)
    }
    fn read(&self, ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.read(ino, fh, offset, size, options)
    }
    fn write(&self, ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String> {
        self.inner.write(ino, fh, offset, bytes, options)
    }
    fn append(&self, ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String> {
        self.inner.append(ino, fh, bytes, options)
    }
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        self.inner.check_entries(options)
    }
    fn create<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseCreateOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let selected = FuseCreateOptions {
                mode: self.creation_mode(parent, options.mode, 0o666, &options.mutation.operation)?,
                synchronization: options.synchronization,
                write_operation: options.write_operation,
                mutation: FuseMutationOptions {
                    operation: options.mutation.operation.clone(),
                    entries: options.mutation.entries, ancestors: options.mutation.ancestors,
                    observations: options.mutation.observations,
                },
                expected: options.expected.clone(),
                flag: options.flag,
                access: options.access,
                own_cleanup: options.own_cleanup,
            };
            self.inner.create(parent, name, &selected).await
        })
    }
    fn mkdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], mode: Option<u32>, options: &'a FuseMkdirOptions<'a>) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            let mode = self.creation_mode(parent, mode, 0o777, &options.mutation.operation)?;
            self.inner.mkdir(parent, name, mode, options).await
        })
    }
    fn unlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.unlink(parent, name, options)
    }
    fn rmdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.rmdir(parent, name, options)
    }
    fn prepare_tree_cleanup<'a>(&'a self, parent: FuseInode, name: &'a [u8], ino: FuseInode, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, std::sync::Arc<dyn FuseTreeCleanup>> {
        self.inner.prepare_tree_cleanup(parent, name, ino, options)
    }
    fn check_tree_cleanup(&self, cleanup: &std::sync::Arc<dyn FuseTreeCleanup>, ino: FuseInode, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.check_tree_cleanup(cleanup, ino, options)
    }
    fn remove_recursive<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.remove_recursive(parent, name, options)
    }
    fn remove_tree<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseTreeRemoveOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.remove_tree(parent, name, options)
    }
    fn trash_put<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.trash_put(parent, name, options)
    }
    fn trash_list<'a>(&'a self, directory: FuseInode, options: &'a FuseOptions<'a>) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        self.inner.trash_list(directory, options)
    }
    fn trash_restore<'a>(&'a self, directory: FuseInode, item: &'a str, options: &'a FuseOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.trash_restore(directory, item, options)
    }
    fn symlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        self.inner.symlink(parent, name, target, options)
    }
    fn publish<'a>(&'a self, parent: FuseInode, name: &'a [u8], source: Box<dyn FuseByteSource + 'a>, options: &'a FusePublicationOptions<'a>) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async move {
            if options.mode.is_some() || options.preserve_identity {
                return self.inner.publish(parent, name, source, options).await;
            }
            let selected = FusePublicationOptions {
                mode: self.creation_mode(parent, None, 0o666, &options.mutation.operation)?,
                mutation: FuseMutationOptions {
                    operation: options.mutation.operation.clone(),
                    entries: options.mutation.entries, ancestors: options.mutation.ancestors,
                    observations: options.mutation.observations,
                },
                expected: options.expected.clone(),
                max_bytes: options.max_bytes,
                atime_ns: options.atime_ns,
                mtime_ns: options.mtime_ns,
                own_cleanup: options.own_cleanup,
                backup: options.backup.as_ref().map(|backup| FusePublicationBackup {
                    rename: backup.rename, mutation: FuseMutationOptions {
                    operation: backup.mutation.operation.clone(),
                    entries: backup.mutation.entries, ancestors: backup.mutation.ancestors,
                    observations: backup.mutation.observations,
                },
                    parent: backup.parent, name: backup.name.clone(), expected: backup.expected.clone(),
                }),
                remove: options.remove,
                preserve_identity: options.preserve_identity,
                reserve_copy_up_capacity: options.reserve_copy_up_capacity,
            };
            self.inner.publish(parent, name, source, &selected).await
        })
    }
    fn publish_batch<'a>(&'a self, files: Vec<FuseBatchFile<'a>>, mutation: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(async move {
            let mut files = files;
            for file in &mut files {
                file.mode = self.creation_mode(file.parent, file.mode, 0o666, &mutation.operation)?;
            }
            self.inner.publish_batch(files, mutation).await
        })
    }
    fn supports_symlink_publication(&self) -> bool {
        self.inner.supports_symlink_publication()
    }
    fn publish_symlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FusePublicationOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        self.inner.publish_symlink(parent, name, target, options)
    }
    fn rename<'a>(&'a self, parent: FuseInode, name: &'a [u8], destination: FuseInode, new_name: &'a [u8], options: &'a FuseRenameOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.rename(parent, name, destination, new_name, options)
    }
    fn check_link(&self, source_parent: FuseInode, source_name: &[u8], target_parent: FuseInode, target_name: &[u8], options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.check_link(source_parent, source_name, target_parent, target_name, options)
    }
    fn link<'a>(&'a self, ino: FuseInode, parent: FuseInode, name: &'a [u8], options: &'a FuseLinkOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        self.inner.link(ino, parent, name, options)
    }
    fn create_anonymous<'a>(&'a self, parent: FuseInode, mode: u32, options: &'a FuseOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        self.inner.create_anonymous(parent, mode, options)
    }
    fn setattr<'a>(&'a self, ino: FuseInode, changes: &'a FuseAttributes, fh: Option<FuseFileHandle>, options: &'a FuseSetattrOptions<'a>) -> FuseFuture<'a, FuseStat> {
        self.inner.setattr(ino, changes, fh, options)
    }
    fn flush(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.flush(ino, fh, options)
    }
    fn supports_fsync(&self) -> bool {
        self.inner.supports_fsync()
    }
    fn fsync(&self, ino: FuseInode, fh: FuseFileHandle, data_only: bool, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.fsync(ino, fh, data_only, options)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        self.inner.release(ino, fh, options)
    }
    fn getxattr(&self, ino: FuseInode, name: &str, options: &FuseOptions<'_>) -> Result<Option<Vec<u8>>, String> {
        self.inner.getxattr(ino, name, options)
    }
    fn listxattr(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        self.inner.listxattr(ino, options)
    }
    fn ioctl(&self, ino: FuseInode, fh: FuseFileHandle, operation: &str, input: &[u8], options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.ioctl(ino, fh, operation, input, options)
    }
    fn confirm_follow(&self, proof: &FuseFollowConfirmation, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.confirm_follow(proof, options)
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    fn opendir(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> {
        self.inner.opendir(ino, options)
    }
    fn readdir(&self, ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String> {
        self.inner.readdir(ino, dh, offset, max_entries, options)
    }
    fn fsyncdir(&self, ino: FuseInode, dh: FuseDirectoryHandle, data_only: bool, options: &FuseOptions<'_>) -> Result<(), String> {
        self.inner.fsyncdir(ino, dh, data_only, options)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(ino, dh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::{MemoryVfs, fuse_runtime as io};
    use crate::vfs::fuse_runtime::run_fuse_future;
    use std::collections::BTreeMap;

    fn mode(fs: &dyn FuseFileSystem, path: &[u8]) -> u32 {
        io::stat_fuse_path(fs, path, &Default::default()).unwrap().metadata.mode & 0o7777
    }

    #[test]
    fn command_dispatch_applies_default_and_custom_umasks_to_pdf_outputs() {
        for mask in [None, Some(0o077), Some(0o002)] {
            let fs = MemoryVfs::new().fuse();
            let mut env = BTreeMap::new();
            if let Some(mask) = mask { env.insert("\0umask".into(), format!("{mask:o}")); }
            for (command, args) in [
                ("qpdf", vec!["--empty", "input.pdf"]),
                ("exiftool", vec!["-Title=changed", "-o", "output.pdf", "input.pdf"]),
            ] {
                let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
                let result = crate::commands::try_run_command(command, &args, "", &mut "/".to_owned(),
                    &mut env, &fs, &crate::ExecutionBudget::default(), &Default::default(), 0,
                    |_, _, _, _| panic!("unexpected child command")).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            }
            for path in [b"/input.pdf".as_slice(), b"/output.pdf"] {
                assert_eq!(mode(&fs, path), 0o666 & !mask.unwrap_or(0o022));
            }
        }
    }

    #[test]
    fn creation_modes_remain_local_and_explicit_modes_survive_nested_commands() {
        let fs = MemoryVfs::new().fuse();
        let outer = CommandFuse { inner: &fs, mask: 0o077 };
        run_fuse_future(io::write_fuse_file(&outer, b"/outer", b"one", &Default::default())).unwrap();
        {
            let inner = CommandFuse { inner: &outer, mask: 0o002 };
            run_fuse_future(io::write_fuse_file(&inner, b"/inner", b"two", &Default::default())).unwrap();
            run_fuse_future(io::mkdir_fuse_path(&inner, b"/inner-directory", &Default::default())).unwrap();
            run_fuse_future(io::mkdir_fuse_path(&inner, b"/zero-directory",
                &io::FuseMkdirPathOptions { mode: Some(0), ..Default::default() })).unwrap();
        }
        run_fuse_future(io::write_fuse_file(&outer, b"/after", b"three", &Default::default())).unwrap();
        run_fuse_future(io::write_fuse_file(&outer, b"/explicit", b"before",
            &io::OpenFuseOutputOptions { mode: Some(0o666), ..Default::default() })).unwrap();
        run_fuse_future(io::mkdir_fuse_path(&outer, b"/directory", &Default::default())).unwrap();
        run_fuse_future(io::mkdir_fuse_path(&outer, b"/explicit-directory",
            &io::FuseMkdirPathOptions { mode: Some(0o770), ..Default::default() })).unwrap();
        for (path, expected) in [
            (b"/outer".as_slice(), 0o600), (b"/inner", 0o664), (b"/after", 0o600),
            (b"/explicit", 0o666), (b"/directory", 0o700), (b"/explicit-directory", 0o770),
            (b"/inner-directory", 0o775), (b"/zero-directory", 0),
        ] { assert_eq!(mode(&fs, path), expected); }
        let entry = fs.lookup(fs.root(), b"explicit", &Default::default()).unwrap();
        let published = run_fuse_future(outer.publish(fs.root(), b"explicit",
            Box::new(crate::commands::FuseBytesSource::new(b"after")),
            &FusePublicationOptions {
                expected: entry.stat.revision.clone(), preserve_identity: true, ..Default::default()
            })).unwrap();
        assert_eq!(published.entry.ino, entry.ino);
        assert_eq!(mode(&fs, b"/explicit"), 0o666);
        fs.forget(entry.ino, 1).unwrap();
        fs.forget(published.entry.ino, 1).unwrap();
        assert_eq!(outer.supports_atomic_observations(), fs.supports_atomic_observations());
        assert_eq!(outer.supports_fsync(), fs.supports_fsync());
        assert_eq!(outer.supports_symlink_publication(), fs.supports_symlink_publication());
    }

    #[test]
    fn command_scope_masks_only_implicit_batch_modes() {
        let fs = MemoryVfs::new().fuse();
        let scoped = CommandFuse { inner: &fs, mask: 0o077 };
        let files = [(b"implicit".as_slice(), None), (b"explicit", Some(0o640))]
            .into_iter().map(|(name, mode)| FuseBatchFile {
                parent: fs.root(), name: name.to_vec(),
                source: Box::new(crate::commands::FuseBytesSource::new(b"payload")),
                expected: None, mode, max_bytes: None, atime_ns: None, mtime_ns: None,
            }).collect();
        let entries = run_fuse_future(scoped.publish_batch(files, &Default::default())).unwrap();
        for entry in entries { fs.forget(entry.ino, 1).unwrap(); }
        assert_eq!(mode(&fs, b"/implicit"), 0o600);
        assert_eq!(mode(&fs, b"/explicit"), 0o640);
    }
}
