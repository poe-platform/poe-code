use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{MemoryFuse, MemoryVfs};
use std::sync::Mutex;

pub struct FreshFs {
    pub inner: MemoryFuse,
    pub input: FuseInode,
    pub selected: Option<FuseInode>,
    pub receiptless: bool,
    pub mutate_on_guard: Mutex<Option<Vec<u8>>>,
    pub mutate_on_read: Mutex<Option<Vec<u8>>>,
    pub mutate_on_publish: Mutex<Option<Vec<u8>>>,
    pub admitted_lookup: Mutex<Option<FuseRevision>>,
    pub admitted_handle: Mutex<Option<FuseRevision>>,
    pub published_expected: Mutex<Vec<Option<FuseRevision>>>,
    pub mutated_expected: Mutex<Vec<Option<FuseRevision>>>,
    pub published_bindings: Mutex<Vec<Vec<FuseEntryBinding>>>,
    receipts: Mutex<Vec<(FuseRevision, FuseRevision)>>,
    handles: Mutex<Vec<(FuseFileHandle, FuseInode)>>,
}

impl FreshFs {
    pub fn new(inner: MemoryFuse, input: FuseInode) -> Self {
        Self {
            inner, input, selected: None, receiptless: false,
            mutate_on_guard: Default::default(), mutate_on_read: Default::default(),
            mutate_on_publish: Default::default(), admitted_lookup: Default::default(),
            admitted_handle: Default::default(), published_expected: Default::default(),
            published_bindings: Default::default(), mutated_expected: Default::default(), receipts: Default::default(),
            handles: Default::default(),
        }
    }

    pub fn fresh(&self, mut stat: FuseStat) -> FuseStat {
        if self.receiptless {
            stat.revision = None;
        } else if let Some(inner) = stat.revision.take() {
            let issuer = MemoryVfs::new().fuse();
            let receipt = issuer.getattr(issuer.root(), None, &Default::default()).unwrap().revision.unwrap();
            self.receipts.lock().unwrap().push((receipt.clone(), inner));
            stat.revision = Some(receipt);
        }
        stat
    }

    pub fn expected(&self, receipt: &FuseRevision) -> Result<FuseRevision, String> {
        self.receipts.lock().unwrap().iter().find(|(issued, _)| issued == receipt)
            .map(|(_, inner)| inner.clone()).ok_or_else(|| "EAGAIN: foreign test receipt".into())
    }

    fn requirement(&self, expected: &FuseExpected) -> Result<FuseExpected, String> {
        match expected {
            FuseExpected::Any => Ok(FuseExpected::Any),
            FuseExpected::Absent => Ok(FuseExpected::Absent),
            FuseExpected::Revision(receipt) => Ok(FuseExpected::Revision(self.expected(receipt)?)),
        }
    }

    pub fn entries(&self, entries: &[FuseEntryBinding]) -> Result<Vec<FuseEntryBinding>, String> {
        entries.iter().map(|entry| Ok(FuseEntryBinding {
            parent: entry.parent, name: entry.name.clone(),
            expected: entry.expected.as_ref().map(|receipt| self.expected(receipt)).transpose()?,
        })).collect()
    }

    fn selected_inode(&self, ino: FuseInode, fh: FuseFileHandle) -> FuseInode {
        self.handles.lock().unwrap().iter().find(|(handle, _)| *handle == fh)
            .map_or(ino, |(_, selected)| *selected)
    }

    fn change(&self, pending: &Mutex<Option<Vec<u8>>>) -> Result<(), String> {
        if let Some(bytes) = pending.lock().unwrap().take() {
            let fh = run_fuse_future(self.inner.open(self.input, &FuseOpenOptions {
                access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None,
            }, &Default::default()))?;
            let result = self.inner.write(self.input, fh, 0, &bytes, &Default::default());
            let release = self.inner.release(self.input, fh, &Default::default());
            result?;
            release?;
        }
        Ok(())
    }
}

impl FuseFileSystem for FreshFs {
    fn supports_atomic_observations(&self) -> bool { true }
    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        match condition {
            FuseAtomicCondition::Entry(binding) => {
                let mapped = self.entries(std::slice::from_ref(binding))?;
                self.inner.observe(FuseAtomicCondition::Entry(&mapped[0]))
            }
            FuseAtomicCondition::Revision { ino, expected } => {
                self.inner.observe(FuseAtomicCondition::Revision { ino, expected: &self.expected(expected)? })
            }
            FuseAtomicCondition::Ancestor(binding) => self.inner.observe(FuseAtomicCondition::Ancestor(binding)),
        }
    }
    fn create<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseCreateOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            self.mutated_expected.lock().unwrap().push(match &options.expected { FuseExpected::Revision(r) => Some(r.clone()), _ => None });
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.mutation.entries)?;
            let mut created = self.inner.create(parent, name, &FuseCreateOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: self.requirement(&options.expected)?, mode: options.mode, flag: options.flag,
                access: options.access, own_cleanup: options.own_cleanup, synchronization: options.synchronization,
                write_operation: options.write_operation,
            }).await?;
            created.entry.stat = self.fresh(created.entry.stat);
            Ok(created)
        })
    }
    fn mkdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], mode: Option<u32>, options: &'a FuseMkdirOptions<'a>) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            let entries = self.entries(options.mutation.entries)?;
            let mut created = self.inner.mkdir(parent, name, mode, &FuseMkdirOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: self.requirement(&options.expected)?, materialize: options.materialize,
                own_cleanup: options.own_cleanup, restore_mode: options.restore_mode,
            }).await?;
            created.entry.stat = self.fresh(created.entry.stat);
            Ok(created)
        })
    }
    fn setattr<'a>(&'a self, ino: FuseInode, changes: &'a FuseAttributes, fh: Option<FuseFileHandle>, options: &'a FuseSetattrOptions<'a>) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move {
            self.mutated_expected.lock().unwrap().push(options.expected.clone());
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.mutation.entries)?;
            let selected = fh.map_or(ino, |fh| self.selected_inode(ino, fh));
            let stat = self.inner.setattr(selected, changes, fh, &FuseSetattrOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: options.expected.as_ref().map(|r| self.expected(r)).transpose()?,
            }).await?;
            Ok(self.fresh(stat))
        })
    }
    fn link<'a>(&'a self, ino: FuseInode, parent: FuseInode, name: &'a [u8], options: &'a FuseLinkOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            assert!(options.backup.is_none());
            self.mutated_expected.lock().unwrap().push(match &options.expected { FuseExpected::Revision(r) => Some(r.clone()), _ => None });
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.mutation.entries)?;
            let mut entry = self.inner.link(ino, parent, name, &FuseLinkOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: self.requirement(&options.expected)?, backup: None,
            }).await?;
            entry.stat = self.fresh(entry.stat);
            Ok(entry)
        })
    }
    fn unlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            self.mutated_expected.lock().unwrap().push(options.expected.clone());
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.mutation.entries)?;
            Ok(self.inner.unlink(parent, name, &FuseRemoveOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: options.expected.as_ref().map(|r| self.expected(r)).transpose()?, return_receipt: options.return_receipt,
            }).await?.map(|receipt| FuseRemovalReceipt { entry: self.fresh(receipt.entry), parent: self.fresh(receipt.parent) }))
        })
    }
    fn rmdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            self.mutated_expected.lock().unwrap().push(options.expected.clone());
            let entries = self.entries(options.mutation.entries)?;
            Ok(self.inner.rmdir(parent, name, &FuseRemoveOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(), entries: &entries,
                    ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: options.expected.as_ref().map(|r| self.expected(r)).transpose()?, return_receipt: options.return_receipt,
            }).await?.map(|receipt| FuseRemovalReceipt { entry: self.fresh(receipt.entry), parent: self.fresh(receipt.parent) }))
        })
    }
    fn publish_batch<'a>(&'a self, files: Vec<FuseBatchFile<'a>>, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(async move {
            let files = files.into_iter().map(|mut file| {
                self.published_expected.lock().unwrap().push(file.expected.clone());
                file.expected = file.expected.as_ref().map(|r| self.expected(r)).transpose()?;
                Ok(file)
            }).collect::<Result<Vec<_>, String>>()?;
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.entries)?;
            Ok(self.inner.publish_batch(files, &FuseMutationOptions {
                operation: options.operation.clone(), entries: &entries,
                ancestors: options.ancestors, observations: options.observations,
            }).await?.into_iter().map(|mut entry| { entry.stat = self.fresh(entry.stat); entry }).collect())
        })
    }
    fn root(&self) -> FuseInode { self.inner.root() }
    fn destroy(&self) -> FuseFuture<'_, ()> { self.inner.destroy() }
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> { self.inner.getpath(ino, options) }
    fn lookup(&self, parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        let mut entry = self.inner.lookup(parent, name, options)?;
        entry.stat = self.fresh(entry.stat);
        if entry.ino == self.input {
            let mut admitted = self.admitted_lookup.lock().unwrap();
            if admitted.is_none() { *admitted = entry.stat.revision.clone(); }
        }
        Ok(entry)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> { self.inner.forget(ino, count) }
    fn access(&self, ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String> { self.inner.access(ino, mask, options) }
    fn same_inode(&self, ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String> { self.inner.same_inode(ino, other, options) }
    fn getattr(&self, ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String> {
        if ino == self.input && fh.is_none() && options.expected.is_some() { self.change(&self.mutate_on_guard)?; }
        let selected = fh.map_or(ino, |fh| self.selected_inode(ino, fh));
        let stat = self.inner.getattr(selected, fh, &FuseGetattrOptions {
            operation: options.operation.clone(),
            expected: options.expected.as_ref().map(|receipt| self.expected(receipt)).transpose()?,
        })?;
        let stat = self.fresh(stat);
        if ino == self.input && fh.is_some() && options.expected.is_none() {
            let mut admitted = self.admitted_handle.lock().unwrap();
            if admitted.is_none() { *admitted = stat.revision.clone(); }
        }
        Ok(stat)
    }
    fn open<'a>(&'a self, ino: FuseInode, open: &'a FuseOpenOptions, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let selected = if ino == self.input { self.selected.unwrap_or(ino) } else { ino };
            let entries = self.entries(options.entries)?;
            let fh = self.inner.open(selected, open, &FuseMutationOptions {
                operation: options.operation.clone(), entries: &entries,
                ancestors: options.ancestors, observations: options.observations,
            }).await?;
            self.handles.lock().unwrap().push((fh, selected));
            Ok(fh)
        })
    }
    fn file_info(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String> { self.inner.file_info(self.selected_inode(ino, fh), fh, options) }
    fn seek_end(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String> { self.inner.seek_end(self.selected_inode(ino, fh), fh, options) }
    fn probe_read(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String> { self.inner.probe_read(self.selected_inode(ino, fh), fh, options) }
    fn read(&self, ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let bytes = self.inner.read(self.selected_inode(ino, fh), fh, offset, size, options)?;
        if ino == self.input { self.change(&self.mutate_on_read)?; }
        Ok(bytes)
    }
    fn write(&self, ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String> {
        let entries = self.entries(options.entries)?;
        self.inner.write(self.selected_inode(ino, fh), fh, offset, bytes, &FuseMutationOptions {
            operation: options.operation.clone(), entries: &entries, ancestors: options.ancestors, observations: options.observations,
        })
    }
    fn append(&self, ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String> {
        let entries = self.entries(options.entries)?;
        self.inner.append(self.selected_inode(ino, fh), fh, bytes, &FuseMutationOptions {
            operation: options.operation.clone(), entries: &entries, ancestors: options.ancestors, observations: options.observations,
        })
    }
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        let entries = self.entries(options.entries)?;
        self.inner.check_entries(&FuseMutationOptions { operation: options.operation.clone(), entries: &entries, ancestors: options.ancestors, observations: options.observations })
    }
    fn publish<'a>(&'a self, parent: FuseInode, name: &'a [u8], source: Box<dyn FuseByteSource + 'a>, options: &'a FusePublicationOptions<'a>) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async move {
            assert!(options.backup.is_none(), "fixture publication expects no backup");
            self.published_expected.lock().unwrap().push(options.expected.clone());
            self.published_bindings.lock().unwrap().push(options.mutation.entries.to_vec());
            self.change(&self.mutate_on_publish)?;
            let entries = self.entries(options.mutation.entries)?;
            let remove = self.entries(options.remove)?;
            let mut published = self.inner.publish(parent, name, source, &FusePublicationOptions {
                mutation: FuseMutationOptions { operation: options.mutation.operation.clone(),
                    entries: &entries, ancestors: options.mutation.ancestors, observations: options.mutation.observations },
                expected: options.expected.as_ref().map(|receipt| self.expected(receipt)).transpose()?,
                max_bytes: options.max_bytes, mode: options.mode, atime_ns: options.atime_ns, mtime_ns: options.mtime_ns,
                own_cleanup: options.own_cleanup, backup: None, remove: &remove,
                preserve_identity: options.preserve_identity, reserve_copy_up_capacity: options.reserve_copy_up_capacity,
            }).await?;
            published.entry.stat = self.fresh(published.entry.stat);
            Ok(published)
        })
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        let result = self.inner.release(self.selected_inode(ino, fh), fh, options);
        self.handles.lock().unwrap().retain(|(handle, _)| *handle != fh);
        result
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> { self.inner.readlink(ino, options) }
    fn opendir(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> { self.inner.opendir(ino, options) }
    fn readdir(&self, ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String> { self.inner.readdir(ino, dh, offset, max_entries, options) }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> { self.inner.releasedir(ino, dh) }
}
