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
            published_bindings: Default::default(), receipts: Default::default(),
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
    fn write(&self, _ino: FuseInode, _fh: FuseFileHandle, _offset: u64, _bytes: &[u8], _options: &FuseMutationOptions<'_>) -> Result<usize, String> { panic!("unexpected fixture write") }
    fn append(&self, _ino: FuseInode, _fh: FuseFileHandle, _bytes: &[u8], _options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String> { panic!("unexpected fixture append") }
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
