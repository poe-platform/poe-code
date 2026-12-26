#[cfg(test)]
use crate::vfs::fuse_async;
pub(super) mod atomic;
mod publication;
mod restore;
use restore::{
    MemoryModeRestore, RestoreAuthority, RestoreBinding, RestoreParent, RestoreRegistry,
};
mod cleanup;
use super::*;
use crate::vfs::fuse::*;
use cleanup::{CleanupRegistry, MemoryTreeCleanup, OutputOwnership};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};

// Pins refer to the existing memory storage. They never resolve an old spelling
// to recover authority after rename, unlink, or replacement.
#[derive(Clone)]
enum Pin {
    File(Arc<RetainedFile>),
    Directory(Arc<descriptor::RetainedDirectory>),
    Symlink {
        node: MemoryNode,
        stat: FileStat,
    },
    Device {
        name: String,
        stat: FileStat,
        mounted: bool,
    },
}

impl Pin {
    fn stat(&self, fs: &MemoryVfs, storage: &MemoryState) -> Result<FileStat, String> {
        match self {
            Pin::File(file) => Ok(file.stat_locked(storage)),
            Pin::Directory(dir) => {
                let held = dir
                    .location
                    .lock()
                    .map_err(|_| "EIO: directory lock poisoned")?;
                match &held.path {
                    Some(path) => fs
                        .resolved_metadata(storage, path)
                        .ok_or_else(|| "ENOENT: detached directory".into()),
                    None => Ok(held.stat.metadata.clone()),
                }
            }
            Pin::Device { stat, .. } => Ok(stat.clone()),
            Pin::Symlink { node, stat } => {
                let mut stat = stat.clone();
                if let MemoryNode::Symlink { status, .. } = node {
                    stat.nlink = Some(status.nlink.load(Ordering::Relaxed) as usize);
                    stat.mode = status.mode.load(Ordering::Relaxed);
                    stat.revision = Some(status.revision.load(Ordering::Relaxed));
                    stat.ctime_ms = Some(f64::from_bits(status.ctime_bits.load(Ordering::Relaxed)));
                    let times = status.times.lock().unwrap();
                    stat.atime_ms = timestamp_ms(times.0);
                    stat.mtime_ms = timestamp_ms(times.1);
                }
                Ok(stat)
            }
        }
    }
}

struct Inode {
    identity: EntryIdentity,
    pin: Pin,
    lookups: u64,
    handles: u64,
}

struct FileHandle {
    _charge: Reservation,
    ino: u64,
    access: FuseAccess,
    ownership: Option<Arc<OutputOwnership>>,
    snapshot: Option<(Arc<Allocation>, FuseStat)>,
    noatime: bool,
}
struct DirectoryHandle {
    _charge: Reservation,
    ino: u64,
    generation: u64,
    // Retains one name per emitted entry until releasedir (up to the namespace
    // entry limit per handle), so any issued cookie can be resumed or replayed.
    cookies: Vec<String>,
}

#[derive(Default)]
struct Session {
    next: u64,
    destruction: Option<Result<(), String>>,
    inodes: HashMap<u64, Inode>,
    identities: BTreeMap<EntryIdentity, u64>,
    files: HashMap<u64, FileHandle>,
    directories: HashMap<u64, DirectoryHandle>,
    publications: BTreeMap<u64, crate::CancellationToken>,
}

/// One FUSE admission/lifetime domain borrowing a MemoryVfs storage core.
/// Explicit destruction removes active owned cleanup trees and retires this
/// session's pins without destroying shared storage. Dropping the view alone
/// leaves externally held cleanup leases live; call destroy to drain them.
pub struct MemoryFuse {
    #[cfg(test)]
    pub(crate) storage_identity_lookups: std::sync::atomic::AtomicUsize,
    storage: MemoryVfs,
    scope: u64,
    closing: AtomicBool,
    publication_abort: crate::CancellationToken,
    session: Mutex<Session>,
    cleanups: Arc<CleanupRegistry>,
    restores: Arc<RestoreRegistry>,
}

impl MemoryVfs {
    pub fn fuse(&self) -> MemoryFuse {
        let fs = MemoryFuse {
            #[cfg(test)]
            storage_identity_lookups: std::sync::atomic::AtomicUsize::new(0),
            storage: self.clone(),
            scope: next_fuse_scope(),
            closing: AtomicBool::new(false),
            publication_abort: crate::CancellationToken::new(),
            session: Mutex::new(Session::default()),
            cleanups: Arc::default(),
            restores: Arc::default(),
        };
        {
            let mut session = fs.session.lock().unwrap();
            let mut storage = self.state.write().unwrap();
            fs.retain(&mut session, &mut storage, "/")
                .expect("memory root exists");
        }
        fs
    }
}

impl Session {
    fn allocate(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    fn collect(&mut self, id: u64) {
        if id != 1
            && self
                .inodes
                .get(&id)
                .is_some_and(|n| n.lookups == 0 && n.handles == 0)
        {
            let inode = self.inodes.remove(&id).unwrap();
            self.identities.remove(&inode.identity);
        }
    }
}

impl MemoryFuse {
    fn fuse_stat(&self, mut metadata: FileStat, pin: &Pin, storage: &MemoryState) -> FuseStat {
        let device = matches!(pin, Pin::Device { .. });
        if device && metadata.kind == VfsEntryKind::File {
            metadata.kind = VfsEntryKind::Character;
        }
        let directory = !device && metadata.kind == VfsEntryKind::Directory;
        let mut stat = FuseStat::new(self.scope, metadata);
        match pin {
            Pin::File(file) => {
                let file = &storage.files[&file.ino];
                stat.atime_ns = Some(file.atime_ns);
                stat.mtime_ns = Some(file.mtime_ns);
            }
            Pin::Directory(dir) => {
                let held = dir.location.lock().unwrap();
                if let Some(path) = &held.path {
                    let MemoryNode::Directory { atime_ns, mtime_ns, .. } = &storage.nodes[path] else { unreachable!() };
                    stat.atime_ns = Some(*atime_ns);
                    stat.mtime_ns = Some(*mtime_ns);
                } else {
                    stat.atime_ns = held.stat.atime_ns;
                    stat.mtime_ns = held.stat.mtime_ns;
                }
            }
            Pin::Symlink { node, .. } => {
                let MemoryNode::Symlink { status, .. } = node else { unreachable!() };
                let times = status.times.lock().unwrap();
                stat.atime_ns = Some(times.0);
                stat.mtime_ns = Some(times.1);
            }
            Pin::Device { .. } => {}
        }
        stat.conditional_removal = directory;
        stat.tree_removal = directory;
        stat.tree_cleanup = directory;
        stat.anonymous_files = directory;
        stat.atomic_publication = directory;
        stat.preserve_identity_publication = !device;
        stat.permissions = !device;
        stat
    }
    fn admit(&self) -> Result<MutexGuard<'_, Session>, String> {
        let session = self
            .session
            .lock()
            .map_err(|_| "EIO: FUSE session lock poisoned")?;
        if self.closing.load(Ordering::Acquire) {
            return Err("EBADF: filesystem destroyed".into());
        }
        Ok(session)
    }

    fn inode<'a>(&self, session: &'a Session, ino: FuseInode) -> Result<&'a Inode, String> {
        if ino.scope != self.scope {
            return Err("EBADF: foreign inode".into());
        }
        session
            .inodes
            .get(&ino.id)
            .ok_or_else(|| "EBADF: retired inode".into())
    }

    fn file<'a>(
        &self,
        session: &'a Session,
        ino: FuseInode,
        fh: FuseFileHandle,
    ) -> Result<(&'a Inode, FuseAccess), String> {
        if ino.scope != self.scope || fh.scope != self.scope {
            return Err("EBADF: foreign file handle".into());
        }
        let file = session
            .files
            .get(&fh.id)
            .filter(|f| f.ino == ino.id)
            .ok_or("EBADF: invalid file handle")?;
        Ok((&session.inodes[&ino.id], file.access))
    }

    fn stat(&self, inode: &Inode) -> Result<FileStat, String> {
        let storage = self
            .storage
            .state
            .read()
            .map_err(|_| "EIO: storage lock poisoned")?;
        inode.pin.stat(&self.storage, &storage)
    }

    // Caller holds the namespace lock while observing or changing a binding.
    fn directory(&self, inode: &Inode) -> Result<String, String> {
        match &inode.pin {
            Pin::Directory(dir) => dir
                .location
                .lock()
                .map_err(|_| "EIO: directory lock poisoned")?
                .path
                .clone()
                .ok_or_else(|| "ENOENT: detached directory".into()),
            Pin::Device { name, stat, .. } if stat.kind == VfsEntryKind::Directory => {
                Ok(name.clone())
            }
            _ => Err("ENOTDIR: expected a directory".into()),
        }
    }

    fn retain(
        &self,
        session: &mut Session,
        storage: &mut MemoryState,
        path: &str,
    ) -> Result<FuseEntry, String> {
        let stat = self
            .storage
            .resolved_metadata(storage, path)
            .ok_or("ENOENT: missing entry")?;
        let identity = stat.identity.clone().unwrap();
        if let Some(&id) = session.identities.get(&identity) {
            let inode = session.inodes.get_mut(&id).unwrap();
            inode.lookups = inode
                .lookups
                .checked_add(1)
                .ok_or("EOVERFLOW: lookup count overflow")?;
            return Ok(FuseEntry {
                ino: FuseInode {
                    scope: self.scope,
                    id,
                },
                stat: self.fuse_stat(stat, &session.inodes[&id].pin, storage),
                boundary: None,
            });
        }
        let pin = if let Some(name) = storage.devices.entry(path) {
            Pin::Device {
                mounted: storage.devices == Devices::Mounted,
                name: if name.is_empty() {
                    path.to_owned()
                } else {
                    name.to_owned()
                },
                stat: stat.clone(),
            }
        } else {
            match storage.nodes.get_mut(path).unwrap() {
                MemoryNode::File { ino } => {
                    let ino = *ino;
                    storage.files.get_mut(&ino).unwrap().opens += 1;
                    Pin::File(Arc::new(RetainedFile {
                        fs: self.storage.clone(),
                        ino,
                    }))
                }
                MemoryNode::Directory {
                    retained,
                    inode_charge,
                    generation,
                    atime_ns,
                    mtime_ns,
                    ..
                } => {
                    let location = retained.upgrade().unwrap_or_else(|| {
                        let location = Arc::new(Mutex::new(DirectoryReadState {
                            _inode_charge: inode_charge.clone(),
                            generation: *generation,
                            path: Some(path.to_owned()),
                            stat: {
                                let mut stat = FuseStat::new(self.scope, stat.clone());
                                stat.atime_ns = Some(*atime_ns);
                                stat.mtime_ns = Some(*mtime_ns);
                                stat
                            },
                        }));
                        *retained = Arc::downgrade(&location);
                        location
                    });
                    Pin::Directory(Arc::new(descriptor::RetainedDirectory {
                        location,
                    }))
                }
                node @ MemoryNode::Symlink { .. } => Pin::Symlink {
                    node: node.clone(),
                    stat: stat.clone(),
                },
            }
        };
        let id = session.allocate();
        session.identities.insert(identity.clone(), id);
        session.inodes.insert(
            id,
            Inode {
                identity,
                pin,
                lookups: 1,
                handles: 0,
            },
        );
        Ok(FuseEntry {
            ino: FuseInode {
                scope: self.scope,
                id,
            },
            stat: self.fuse_stat(stat, &session.inodes[&id].pin, storage),
            boundary: None,
        })
    }

    fn location(
        &self,
        session: &Session,
        storage: &MemoryState,
        parent: FuseInode,
        name: &[u8],
    ) -> Result<(String, FileStat), String> {
        let inode = self.inode(session, parent)?;
        validate_name(name)?;
        let name = std::str::from_utf8(name).map_err(|_| "ENOTSUP: memory names must be UTF-8")?;
        let directory = self.directory(inode)?;
        let stat = self
            .storage
            .resolved_metadata(storage, &directory)
            .ok_or("ENOENT: detached parent")?;
        Ok((
            if directory == "/" {
                format!("/{name}")
            } else {
                format!("{directory}/{name}")
            },
            stat,
        ))
    }

    fn check_expected(
        &self,
        current: Option<&FileStat>,
        expected: &FuseExpected,
    ) -> Result<(), String> {
        match expected {
            FuseExpected::Any => Ok(()),
            FuseExpected::Absent if current.is_none() => Ok(()),
            FuseExpected::Absent => Err("EEXIST: entry must be absent".into()),
            FuseExpected::Revision(receipt)
                if current.is_some_and(|stat| receipt.matches(self.scope, stat)) =>
            {
                Ok(())
            }
            FuseExpected::Revision(_) => Err("EAGAIN: entry revision changed".into()),
        }
    }

    fn check_guards(
        &self,
        session: &Session,
        storage: &MemoryState,
        options: &FuseMutationOptions<'_>,
    ) -> Result<(), String> {
        options.operation.check()?;
        let guard_error = |error: String| {
            if error.starts_with("ENOENT:") || error.starts_with("ENOTDIR:") {
                "EAGAIN: guarded parent changed".into()
            } else {
                error
            }
        };
        for binding in options.entries {
            let (path, parent) = self
                .location(session, storage, binding.parent, &binding.name)
                .map_err(guard_error)?;
            if parent.mode & 0o100 == 0 {
                return Err("EACCES: guarded parent search denied".into());
            }
            let current = self.storage.resolved_metadata(storage, &path);
            let matches = match (&binding.expected, current.as_ref()) {
                (None, None) => true,
                (Some(receipt), Some(stat)) => receipt.matches(self.scope, stat),
                _ => false,
            };
            if !matches {
                return Err("EAGAIN: guarded entry changed".into());
            }
        }
        for binding in options.ancestors {
            let expected = self.inode(session, binding.ino)?;
            let (path, parent) = self
                .location(session, storage, binding.parent, &binding.name)
                .map_err(guard_error)?;
            if !self
                .storage
                .resolved_metadata(storage, &path)
                .is_some_and(|stat| stat.identity.as_ref() == Some(&expected.identity))
            {
                return Err("EAGAIN: retained ancestor moved".into());
            }
            if parent.mode & 0o100 == 0 {
                return Err("EACCES: guarded parent search denied".into());
            }
        }
        Ok(())
    }

    fn mutation_location(
        &self,
        session: &Session,
        storage: &MemoryState,
        parent: FuseInode,
        name: &[u8],
        options: &FuseMutationOptions<'_>,
        create: bool,
    ) -> Result<(String, Option<FileStat>), String> {
        self.check_guards(session, storage, options)?;
        let (path, parent_stat) = self.location(session, storage, parent, name)?;
        let current = self.storage.resolved_metadata(storage, &path);
        let mask = if create && current.is_some() {
            0o100
        } else {
            0o300
        };
        if parent_stat.mode & mask != mask {
            return Err("EACCES: parent mutation denied".into());
        }
        if storage.devices == Devices::Mounted {
            return Err("EROFS: read-only device namespace".into());
        }
        if matches!(self.inode(session, parent)?.pin, Pin::Device { .. }) {
            return Err("ENOTSUP: device namespace mutation unavailable".into());
        }
        if storage.devices.entry(&path).is_some() {
            return Err("EBUSY: protected device entry".into());
        }
        if current.is_none() {
            storage.admit_namespace_path(&path)?;
        }
        Ok((path, current))
    }

    // A constructor already owns the complete payload. It can install it under
    // the retained parent without allocating a user-visible file handle.
    #[cfg(feature = "shell-wasm")]
    pub(crate) fn seed_regular_file(
        &self,
        target: &crate::vfs::fuse_runtime::FusePublicationTarget<'_>,
        bytes: &[u8],
        mode: u32,
    ) -> Result<(), String> {
        if mode > 0o7777 {
            return Err("EINVAL: invalid creation mode".into());
        }
        let mutation = FuseMutationOptions { ancestors: &target.ancestors, ..Default::default() };
        let session = self.admit()?;
        let mut storage = self.storage.mutation_storage(&mutation.operation, std::iter::empty())?;
        let (path, current) = self.mutation_location(&session, &storage, target.parent, &target.name, &mutation, true)?;
        let expected = target.expected_revision()?.map_or(FuseExpected::Absent, FuseExpected::Revision);
        self.check_expected(current.as_ref(), &expected)?;
        if let Some(stat) = current {
            if stat.kind != VfsEntryKind::File {
                return Err("EINVAL: expected a regular seed file".into());
            }
            if stat.mode & 0o200 == 0 {
                return Err("EACCES: file access denied".into());
            }
        }
        MemoryVfs::store_file(&mut storage, path, bytes, 0o100000 | mode)
    }

    fn remove_entry(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseRemoveOptions<'_>,
        directory: bool,
    ) -> Result<Option<FuseRemovalReceipt>, String> {
        let mut session = self.admit()?;
        let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
        let (path, current) =
            self.mutation_location(&session, &storage, parent, name, &options.mutation, false)?;
        if options.expected.as_ref().is_some_and(|receipt| {
            !current
                .as_ref()
                .is_some_and(|stat| receipt.matches(self.scope, stat))
        }) {
            return Err("EAGAIN: removal revision changed".into());
        }
        let current = current.ok_or("ENOENT: missing entry")?;
        if directory {
            if current.kind != VfsEntryKind::Directory {
                return Err("ENOTDIR: expected a directory".into());
            }
            let prefix = format!("{path}/");
            if storage
                .nodes
                .range(prefix.clone()..)
                .next()
                .is_some_and(|(key, _)| key.starts_with(&prefix))
            {
                return Err("ENOTEMPTY: directory not empty".into());
            }
        } else if current.kind == VfsEntryKind::Directory {
            return Err("EISDIR: cannot unlink a directory".into());
        }
        // Pin through receipt capture, including when unlink removes the last name.
        let held = if options.return_receipt {
            Some(self.retain(&mut session, &mut storage, &path)?)
        } else {
            None
        };
        MemoryVfs::unlink_locked(&mut storage, &path);
        let result = if let Some(entry) = &held {
            (|| {
                Ok(Some(FuseRemovalReceipt {
                    entry: self.fuse_stat(
                        self.inode(&session, entry.ino)?.pin.stat(&self.storage, &storage)?, &self.inode(&session, entry.ino)?.pin, &storage,
                    ),
                    parent: self.fuse_stat(
                        self.inode(&session, parent)?.pin.stat(&self.storage, &storage)?, &self.inode(&session, parent)?.pin, &storage,
                    ),
                }))
            })()
        } else {
            Ok(None)
        };
        drop(storage);
        if let Some(entry) = held {
            session.inodes.get_mut(&entry.ino.id).unwrap().lookups -= 1;
            session.collect(entry.ino.id);
        }
        result
    }

    fn write_pin(
        &self,
        inode: &Inode,
        offset: Option<u64>,
        bytes: &[u8],
        ownership: Option<&OutputOwnership>,
        session: &Session,
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let mut storage = self.storage.mutation_storage(&options.operation, options.observations.iter())?;
        self.check_guards(session, &storage, options)?;
        match &inode.pin {
            Pin::File(file) => {
                if let Some(ownership) = ownership {
                    ownership.check(&storage)?;
                }
                if bytes.is_empty() {
                    return Ok(FuseAppendResult {
                        count: 0,
                        position: Some(
                            offset.unwrap_or(storage.files[&file.ino].data.len() as u64),
                        ),
                    });
                }
                let position = file.write_locked(&mut storage, offset, bytes)?;
                if let Some(ownership) = ownership {
                    ownership
                        .revision
                        .store(storage.files[&file.ino].revision, Ordering::Relaxed);
                }
                Ok(FuseAppendResult {
                    count: bytes.len(),
                    position: Some(position as u64),
                })
            }
            Pin::Device { name, mounted, .. } => {
                if *mounted && name == "urandom" {
                    return Err("EPERM: mounted random device is not writable".into());
                }
                if name == "full" {
                    return Err("ENOSPC: device full".into());
                }
                Ok(FuseAppendResult {
                    count: bytes.len(),
                    position: None,
                })
            }
            _ => Err("EBADF: expected an open file".into()),
        }
    }
}

impl FuseFileSystem for MemoryFuse {
    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        #[cfg(test)]
        self.storage_identity_lookups.fetch_add(1, Ordering::Relaxed);
        let session = self.admit()?;
        options.check()?;
        let inode = self.inode(&session, ino)?;
        Ok(Some(FuseStorageIdentity(StorageIdentity::Memory(inode.identity.clone()))))
    }

    fn supports_atomic_observations(&self) -> bool {
        self.storage.state.read().is_ok_and(|state| state.devices != Devices::Mounted)
    }
    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        self.observe_memory(condition)
    }
    fn path_limits(&self) -> Option<FusePathLimits> {
        self.storage.state.read().ok().map(|state| FusePathLimits {
            max_path_bytes: state.limits.max_path_bytes,
            max_path_components: state.limits.max_path_components,
            max_symlinks: state.limits.max_symlink_hops,
        })
    }

    fn root(&self) -> FuseInode {
        FuseInode {
            scope: self.scope,
            id: 1,
        }
    }

    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.closing.store(true, Ordering::Release);
        self.publication_abort.cancel();
        Box::pin(async move {
            let pending: Vec<_> = self
                .session
                .lock()
                .map_err(|_| "EIO: session lock poisoned")?
                .publications
                .values()
                .cloned()
                .collect();
            for done in pending {
                done.cancelled().await;
            }

            let mut session = self
                .session
                .lock()
                .map_err(|_| "EIO: FUSE session lock poisoned")?;
            if let Some(result) = &session.destruction {
                return result.clone();
            }
            let cleanups = std::mem::take(
                &mut *self
                    .cleanups
                    .lock()
                    .map_err(|_| "EIO: cleanup registry poisoned")?,
            );
            let restores = std::mem::take(
                &mut *self
                    .restores
                    .lock()
                    .map_err(|_| "EIO: mode restoration registry poisoned")?,
            );
            let mut result = Ok(());
            for restore in restores.values() {
                if let Err(error) = restore.retire(true) {
                    if result.is_ok() {
                        result = Err(error);
                    }
                }
            }
            for cleanup in cleanups.values() {
                if let Err(error) = cleanup.retire(true, &FuseCleanupOptions::default(), true) {
                    if result.is_ok() {
                        result = Err(error);
                    }
                }
            }
            session.files.clear();
            session.directories.clear();
            session.inodes.clear();
            session.identities.clear();
            session.destruction = Some(result.clone());
            result
        })
    }

    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut session = self.admit()?;
        let inode = self.inode(&session, parent)?;
        options.check()?;
        let mut storage = self
            .storage
            .state
            .write()
            .map_err(|_| "EIO: storage lock poisoned")?;
        let directory = self.directory(inode)?;
        validate_name(name)?;
        let stat = self
            .storage
            .resolved_metadata(&storage, &directory)
            .ok_or("ENOENT: detached parent")?;
        if stat.mode & 0o100 == 0 {
            return Err("EACCES: directory search denied".into());
        }
        let name = std::str::from_utf8(name).map_err(|_| "ENOTSUP: memory names must be UTF-8")?;
        let path = if directory == "/" {
            format!("/{name}")
        } else {
            format!("{directory}/{name}")
        };
        self.retain(&mut session, &mut storage, &path)
    }

    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        let mut session = self.admit()?;
        let inode = self.inode(&session, ino)?;
        if count > inode.lookups || ino.id == 1 && count != 0 {
            return Err("EINVAL: invalid lookup decrement".into());
        }
        session.inodes.get_mut(&ino.id).unwrap().lookups -= count;
        session.collect(ino.id);
        Ok(())
    }

    fn access(&self, ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String> {
        let session = self.admit()?;
        let inode = self.inode(&session, ino)?;
        options.operation.check()?;
        if mask > 7 || options.append_bytes.is_some() && mask & 2 == 0 {
            return Err("EINVAL: invalid access mask".into());
        }
        let storage = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
        let stat = inode.pin.stat(&self.storage, &storage)?;
        if (stat.mode >> 6) & mask != mask {
            return Err("EACCES: access denied".into());
        }
        if let Some(bytes) = options.append_bytes {
            match &inode.pin {
                Pin::Directory(_) => {
                    let size = usize::try_from(bytes).map_err(|_| "EFBIG: append size overflow")?;
                    if size > isize::MAX as usize { return Err("EFBIG: file too large".into()); }
                    storage.admit_new_file(size)?;
                    // Every named child requires an inode and a nonempty UTF-16 name.
                    storage.ledger.admit(size + 2, 2)?;
                }
                Pin::File(pin) => {
                    let size = stat.size.checked_add(bytes).ok_or("EFBIG: append size overflow")?;
                    if size > storage.limits.max_file_bytes.min(isize::MAX as usize) as u64 {
                        return Err("EFBIG: file size budget exceeded".into());
                    }
                    if bytes > storage.limits.max_total_bytes.saturating_sub(storage.total_bytes) as u64 {
                        return Err("ENOSPC: file system byte budget exceeded".into());
                    }
                    if bytes != 0 {
                        storage.files[&pin.ino].data.admit_growth(size as usize)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let session = self.admit()?;
        options.check()?;
        let inode = self.inode(&session, ino)?;
        let _storage = self
            .storage
            .state
            .read()
            .map_err(|_| "EIO: storage lock poisoned")?;
        let path = self.directory(inode)?;
        options.check()?;
        Ok(path.into_bytes())
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &crate::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let session = self.admit()?;
        let inode = if let Some(fh) = fh {
            self.file(&session, ino, fh)?.0
        } else {
            self.inode(&session, ino)?
        };
        options.operation.check()?;
        let stat = if let Some((_, stat)) = fh.and_then(|fh| session.files[&fh.id].snapshot.as_ref()) {
            stat.clone()
        } else {
            let storage = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
            self.fuse_stat(inode.pin.stat(&self.storage, &storage)?, &inode.pin, &storage)
        };
        if let Some(expected) = &options.expected {
            let current = stat.revision.as_ref().ok_or("ENOTSUP: retained revision unavailable")?;
            if current != expected { return Err("EAGAIN: retained revision changed".into()); }
        }
        Ok(stat)
    }

    fn open_snapshot<'a>(
        &'a self,
        ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            options.check()?;
            let mut session = self.admit()?;
            let inode = self.inode(&session, ino)?;
            let Pin::File(pin) = &inode.pin else {
                return Err("ENOTSUP: snapshot opening requires a regular file".into());
            };
            let storage = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
            let stat = pin.stat_locked(&storage);
            if stat.mode & 0o400 == 0 {
                return Err("EACCES: open access denied".into());
            }
            let charge = storage.ledger.reserve(0, 0, 1)?;
            let data = storage.files[&pin.ino].data.clone();
            let stat = self.fuse_stat(stat, &inode.pin, &storage);
            let id = session.allocate();
            session.inodes.get_mut(&ino.id).unwrap().handles += 1;
            session.files.insert(id, FileHandle {
                _charge: charge,
                ino: ino.id,
                access: FuseAccess::Read,
                ownership: None,
                snapshot: Some((data, stat)),
                noatime: false,
            });
            Ok(FuseFileHandle { scope: self.scope, id })
        })
    }

    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let inode = self.inode(&session, ino)?;
            options.operation.check()?;
            let storage = self.storage.mutation_storage(&options.operation, options.observations.iter())?;
            self.check_guards(&session, &storage, options)?;
            let stat = inode.pin.stat(&self.storage, &storage)?;
            let access = open.access;
            match &inode.pin {
                Pin::Device { stat, .. } => {
                    if stat.kind == VfsEntryKind::Directory {
                        return Err("EISDIR: cannot open device directory".into());
                    }
                    if open.special != Some(FuseSpecialType::Character) {
                        return Err("ENOTSUP: character device admission required".into());
                    }
                }
                _ if open.special.is_some() => {
                    return Err("ENOTSUP: special file admission on ordinary inode".into());
                }
                _ => (),
            }

            match stat.kind {
                VfsEntryKind::Directory if access != FuseAccess::Read => {
                    return Err("EISDIR: cannot open a directory for writing".into());
                }
                VfsEntryKind::Symlink => return Err("ELOOP: open does not follow symlinks".into()),
                _ => (),
            }
            let mask = match access {
                FuseAccess::Read => 0o400,
                FuseAccess::Write => 0o200,
                FuseAccess::ReadWrite => 0o600,
            };
            if stat.mode & mask != mask {
                return Err("EACCES: open access denied".into());
            }
            let charge = storage.ledger.reserve(0, 0, 1)?;
            let id = session.allocate();
            session.inodes.get_mut(&ino.id).unwrap().handles += 1;
            session.files.insert(
                id,
                FileHandle {
                    _charge: charge,
                    ino: ino.id,
                    access,
                    ownership: None,
                    snapshot: None,
                    noatime: false,
                },
            );
            Ok(FuseFileHandle {
                scope: self.scope,
                id,
            })
        })
    }

    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        let session = self.admit()?;
        let (inode, _) = self.file(&session, ino, fh)?;
        options.check()?;
        let regular = matches!(inode.pin, Pin::File(_));
        Ok(FuseFileInfo {
            publication: None,
            seekable: matches!(inode.pin, Pin::File(_) | Pin::Device { .. }),
            append_position: regular,
            whole_file: regular,
        })
    }

    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        let session = self.admit()?;
        let (inode, _) = self.file(&session, ino, fh)?;
        options.check()?;
        if let Some((data, _)) = &session.files[&fh.id].snapshot {
            return Ok(data.len() as u64);
        }
        match &inode.pin {
            Pin::File(file) => Ok(file.stat().size as u64),
            Pin::Directory(_) => Ok(i64::MAX as u64),
            Pin::Device { .. } => Ok(0),
            _ => Err("ENOTSUP: no seek end position".into()),
        }
    }

    fn set_noatime(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        let mut session = self.admit()?;
        options.check()?;
        self.file(&session, ino, fh)?;
        session.files.get_mut(&fh.id).unwrap().noatime = true;
        Ok(())
    }

    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        let session = self.admit()?;
        self.file(&session, ino, fh)?;
        options.check()?;
        Ok(FuseReadiness::Ready)
    }

    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        let session = self.admit()?;
        let (inode, access) = self.file(&session, ino, fh)?;
        if !access.readable() {
            return Err("EBADF: handle is not readable".into());
        }
        options.check()?;
        validate_offset(offset)?;
        if let Some((data, _)) = &session.files[&fh.id].snapshot {
            if size == 0 {
                return Ok(Vec::new());
            }
            if let Pin::File(file) = &inode.pin
                && !session.files[&fh.id].noatime {
                self.storage.state.write().map_err(|_| "EIO: storage lock poisoned")?
                    .files.get_mut(&file.ino).unwrap().atime_ns = milliseconds_to_nanoseconds(crate::vfs::now_ms()).unwrap();
            }
            let start = offset.min(data.len() as u64) as usize;
            return Ok(data[start..start.saturating_add(size).min(data.len())].to_vec());
        }
        match &inode.pin {
            Pin::File(file) => Ok(file.read(offset, size, session.files[&fh.id].noatime)),
            Pin::Device { name, .. } => {
                if name == "null" {
                    return Ok(Vec::new());
                }
                if name == "full" {
                    return Err("ENOENT: device has no read source".into());
                }
                let mut bytes = vec![0; size.min(65536)];
                if name == "random" || name == "urandom" {
                    // The admitted read now owns everything it needs. Host code
                    // may reenter this session, even releasing/forgetting this
                    // handle and inode, so retain no session lock or borrow.
                    drop(session);
                    fill_random(&mut bytes)?;
                }
                Ok(bytes)
            }
            _ => Err("EISDIR: cannot read directory bytes".into()),
        }
    }

    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        let session = self.admit()?;
        let (inode, access) = self.file(&session, ino, fh)?;
        options.operation.check()?;
        if !access.writable() {
            return Err("EBADF: handle is not writable".into());
        }
        validate_offset(offset)?;
        self.write_pin(
            inode,
            Some(offset),
            bytes,
            session.files[&fh.id].ownership.as_deref(),
            &session,
            options,
        )
        .map(|r| r.count)
    }

    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let session = self.admit()?;
        let (inode, access) = self.file(&session, ino, fh)?;
        options.operation.check()?;
        if !access.writable() {
            return Err("EBADF: handle is not writable".into());
        }
        self.write_pin(
            inode,
            None,
            bytes,
            session.files[&fh.id].ownership.as_deref(),
            &session,
            options,
        )
    }

    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        let session = self.admit()?;
        let storage = self.storage.mutation_storage(&options.operation, options.observations.iter())?;
        self.check_guards(&session, &storage, options)
    }

    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
            let (path, current) =
                self.mutation_location(&session, &storage, parent, name, &options.mutation, true)?;
            self.check_expected(current.as_ref(), &options.expected)?;
            if options.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid creation mode".into());
            }
            let exclusive = matches!(
                options.flag,
                FuseCreateFlag::WriteExclusive | FuseCreateFlag::AppendExclusive
            );
            let truncate = matches!(
                options.flag,
                FuseCreateFlag::Write | FuseCreateFlag::WriteExclusive
            );
            let creation = if let Some(stat) = current {
                if exclusive {
                    return Err("EEXIST: entry already exists".into());
                }
                if stat.kind == VfsEntryKind::Symlink {
                    return Err("ELOOP: create does not follow symlinks".into());
                }
                if stat.kind != VfsEntryKind::File {
                    return Err("EISDIR: expected a regular file".into());
                }
                let mask = match options.access {
                    FuseAccess::Read => 0o400,
                    FuseAccess::Write => 0o200,
                    FuseAccess::ReadWrite => 0o600,
                } | if truncate { 0o200 } else { 0 };
                if stat.mode & mask != mask {
                    return Err("EACCES: file access denied".into());
                }
                if truncate {
                    FuseCreation::Truncated
                } else {
                    FuseCreation::Opened
                }
            } else {
                FuseCreation::Created
            };
            let mut registry = if options.own_cleanup {
                Some(
                    self.cleanups
                        .lock()
                        .map_err(|_| "EIO: cleanup registry poisoned")?,
                )
            } else {
                None
            };
            let charge = storage.ledger.reserve(0, 0, 1)?;
            if creation != FuseCreation::Opened {
                MemoryVfs::store_file(
                    &mut storage,
                    path.clone(),
                    b"",
                    0o100000 | options.mode.unwrap_or(0o666),
                )?;
            }
            let entry = self.retain(&mut session, &mut storage, &path)?;
            let (ownership, cleanup) = if let Some(registry) = &mut registry {
                let Pin::Directory(parent) = &session.inodes[&parent.id].pin else {
                    unreachable!()
                };
                let Pin::File(file) = &session.inodes[&entry.ino.id].pin else {
                    unreachable!()
                };
                let output = Arc::new(OutputOwnership {
                    parent: parent.location.clone(),
                    name: path.rsplit('/').next().unwrap().to_owned(),
                    file: file.clone(),
                    revision: AtomicU64::new(storage.files[&file.ino].revision),
                });
                let id = session.allocate();
                let cleanup = Arc::new(MemoryTreeCleanup::new(
                    id,
                    self.storage.clone(),
                    Arc::downgrade(&self.cleanups),
                    output.parent.clone(),
                    session.inodes[&entry.ino.id].identity.clone(),
                    output.name.clone(),
                    Some(output.clone()),
                ));
                registry.insert(id, cleanup.clone());
                (Some(output), Some(cleanup as Arc<dyn FuseTreeCleanup>))
            } else {
                (None, None)
            };
            let id = session.allocate();
            session.inodes.get_mut(&entry.ino.id).unwrap().handles += 1;
            session.files.insert(
                id,
                FileHandle {
                    _charge: charge,
                    ino: entry.ino.id,
                    access: options.access,
                    ownership,
                    snapshot: None,
                    noatime: false,
                },
            );
            Ok(FuseCreatedEntry {
                entry,
                fh: FuseFileHandle {
                    scope: self.scope,
                    id,
                },
                creation,
                cleanup,
            })
        })
    }

    fn mkdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        mode: Option<u32>,
        options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            let mode = mode.unwrap_or(0o777);
            let mut session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
            let (path, current) =
                self.mutation_location(&session, &storage, parent, name, &options.mutation, false)?;
            self.check_expected(current.as_ref(), &options.expected)?;
            if mode > 0o7777 || options.restore_mode.is_some_and(|value| value > 0o7777) {
                return Err("EINVAL: invalid directory mode".into());
            }
            if current.is_some() {
                return Err("EEXIST: entry already exists".into());
            }
            if storage.entry_count() >= storage.limits.max_entries {
                return Err("ENOSPC: inode limit exceeded".into());
            }
            let mut ancestors = Vec::new();
            if options.restore_mode.is_some() {
                for binding in options.mutation.ancestors {
                    let parent = match &self.inode(&session, binding.parent)?.pin {
                        Pin::Directory(parent) => RestoreParent::Directory(parent.location.clone()),
                        Pin::Device { name, stat, .. } if stat.kind == VfsEntryKind::Directory => {
                            RestoreParent::Device {
                                path: name.clone(),
                                identity: stat.identity.clone().unwrap(),
                            }
                        }
                        _ => return Err("EAGAIN: restoration ancestor is not a directory".into()),
                    };
                    ancestors.push(RestoreBinding {
                        parent,
                        name: String::from_utf8(binding.name.clone())
                            .map_err(|_| "ENOTSUP: byte names unavailable")?,
                        identity: self.inode(&session, binding.ino)?.identity.clone(),
                    });
                }
            }
            let mut restores = if options.restore_mode.is_some() {
                Some(
                    self.restores
                        .lock()
                        .map_err(|_| "EIO: mode restoration registry poisoned")?,
                )
            } else {
                None
            };
            let mut registry = if options.own_cleanup {
                Some(
                    self.cleanups
                        .lock()
                        .map_err(|_| "EIO: cleanup registry poisoned")?,
                )
            } else {
                None
            };
            storage.create_directory(path.clone(), 0o40000 | mode)?;
            let entry = self.retain(&mut session, &mut storage, &path)?;
            let cleanup = if let Some(registry) = &mut registry {
                let Pin::Directory(directory) = &self.inode(&session, parent)?.pin else {
                    unreachable!()
                };
                let parent = directory.location.clone();
                let identity = session.inodes[&entry.ino.id].identity.clone();
                let id = session.allocate();
                let cleanup = Arc::new(MemoryTreeCleanup::new(
                    id,
                    self.storage.clone(),
                    Arc::downgrade(&self.cleanups),
                    parent,
                    identity,
                    path.rsplit('/').next().unwrap().to_owned(),
                    None,
                ));
                registry.insert(id, cleanup.clone());
                Some(cleanup as Arc<dyn FuseTreeCleanup>)
            } else {
                None
            };
            let mode_restore = if let Some(registry) = &mut restores {
                let Pin::Directory(directory) = &session.inodes[&entry.ino.id].pin else {
                    unreachable!()
                };
                let authority = RestoreAuthority {
                    directory: directory.location.clone(),
                    ancestors,
                };
                let id = session.allocate();
                let restore = Arc::new(MemoryModeRestore::new(
                    id,
                    self.storage.clone(),
                    Arc::downgrade(&self.restores),
                    authority,
                    0o40000 | mode,
                    options.restore_mode.unwrap(),
                ));
                registry.insert(id, restore.clone());
                Some(restore as Arc<dyn FuseModeRestore>)
            } else {
                None
            };
            Ok(FuseDirectoryCreation {
                entry,
                cleanup,
                mode_restore,
            })
        })
    }

    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move { self.remove_entry(parent, name, options, false) })
    }

    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move { self.remove_entry(parent, name, options, true) })
    }

    fn prepare_tree_cleanup<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        ino: FuseInode,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Arc<dyn FuseTreeCleanup>> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let storage = self.storage.mutation_storage(&options.operation, options.observations.iter())?;
            let (_, current) =
                self.mutation_location(&session, &storage, parent, name, options, false)?;
            let inode = self.inode(&session, ino)?;
            if current.as_ref().and_then(|stat| stat.identity.as_ref()) != Some(&inode.identity) {
                return Err("EAGAIN: cleanup entry changed".into());
            }
            if !matches!(inode.pin, Pin::Directory(_)) {
                return Err("ENOTDIR: tree cleanup needs a directory".into());
            }
            let identity = inode.identity.clone();
            let Pin::Directory(parent) = &self.inode(&session, parent)?.pin else {
                unreachable!()
            };
            let parent = parent.location.clone();
            let id = session.allocate();
            let cleanup = Arc::new(MemoryTreeCleanup::new(
                id,
                self.storage.clone(),
                Arc::downgrade(&self.cleanups),
                parent,
                identity,
                String::from_utf8(name.to_vec()).map_err(|_| "ENOTSUP: byte names unavailable")?,
                None,
            ));
            self.cleanups
                .lock()
                .map_err(|_| "EIO: cleanup registry poisoned")?
                .insert(id, cleanup.clone());
            Ok(cleanup as Arc<dyn FuseTreeCleanup>)
        })
    }

    fn check_tree_cleanup(
        &self,
        cleanup: &Arc<dyn FuseTreeCleanup>,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let session = self.admit()?;
        let inode = self.inode(&session, ino)?;
        let registered = self
            .cleanups
            .lock()
            .map_err(|_| "EIO: cleanup registry poisoned")?
            .values()
            .find(|candidate| {
                Arc::ptr_eq(
                    &(Arc::clone(candidate) as Arc<dyn FuseTreeCleanup>),
                    cleanup,
                )
            })
            .cloned();
        if registered.is_some_and(|entry| entry.identity == inode.identity && entry.active()) {
            Ok(())
        } else {
            Err("EAGAIN: foreign or retired cleanup lease".into())
        }
    }

    fn remove_tree<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
            let (path, current) =
                self.mutation_location(&session, &storage, parent, name, &options.mutation, false)?;
            let current = current
                .filter(|stat| options.expected.matches(self.scope, stat))
                .ok_or("EAGAIN: tree removal revision changed")?;
            if current.kind != VfsEntryKind::Directory {
                return Err("ENOTDIR: expected a directory".into());
            }
            MemoryVfs::remove_descendants_locked(&mut storage, &path)?;
            MemoryVfs::unlink_locked(&mut storage, &path);
            Ok(())
        })
    }

    fn symlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        target: &'a [u8],
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.operation, options.observations.iter())?;
            let (path, current) =
                self.mutation_location(&session, &storage, parent, name, options, false)?;
            if target.is_empty() || target.contains(&0) {
                return Err("EINVAL: invalid symlink target".into());
            }
            let target = std::str::from_utf8(target)
                .map_err(|_| "ENOTSUP: memory symlinks must be UTF-8")?;
            storage.admit_namespace_path(target)?;
            if target.split('/').any(|part| part.len() > 255) {
                return Err("ENAMETOOLONG: symlink target component too long".into());
            }
            if current.is_some() {
                return Err("EEXIST: entry already exists".into());
            }
            if storage.entry_count() >= storage.limits.max_entries {
                return Err("ENOSPC: inode limit exceeded".into());
            }
            let status =
                SymlinkStatus::new(0o120777, super::super::now_ms(), target, &storage.ledger)?;
            let charge = storage.reserve_name(&path)?.unwrap();
            storage.insert_symlink(path.clone(), target, status, charge);
            self.retain(&mut session, &mut storage, &path)
        })
    }

    fn publish<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(self.publish_file(parent, name, source, options))
    }

    fn publish_batch<'a>(
        &'a self,
        files: Vec<FuseBatchFile<'a>>,
        mutation: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(self.publish_files(files, mutation))
    }

    fn supports_symlink_publication(&self) -> bool {
        true
    }
    fn publish_symlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        target: &'a [u8],
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            if options.preserve_identity && options.backup.as_ref().is_some_and(|b| b.rename) {
                return Err("EINVAL: backup cannot preserve target identity".into());
            }
            if options.own_cleanup
                || !options.remove.is_empty()
                || options.preserve_identity
                || options.reserve_copy_up_capacity
            {
                return Err("ENOTSUP: symlink publication option unavailable".into());
            }
            let mut session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter().chain(options.backup.iter().flat_map(|b| b.mutation.observations)))?;
            let locations = self.publication_locations(&session, &storage, parent, name, options, true)?;
            let path = locations.target;
            let current = storage.nodes.get(&path);
            if target.is_empty() || target.contains(&0) {
                return Err("EINVAL: invalid symlink target".into());
            }
            let target = std::str::from_utf8(target)
                .map_err(|_| "ENOTSUP: memory symlinks must be UTF-8")?;
            storage.admit_namespace_path(target)?;
            if target.split('/').any(|part| part.len() > 255) {
                return Err("ENAMETOOLONG: symlink target component too long".into());
            }
            let mode = options.mode.unwrap_or(0o777);
            if mode > 0o7777 {
                return Err("EINVAL: invalid symlink mode".into());
            }
            let atime = options.atime_ns;
            let mtime = options.mtime_ns;
            if options.max_bytes.is_some_and(|limit| target.len() as u64 > limit) {
                return Err("EFBIG: symlink target exceeds publication limit".into());
            }
            if storage.entry_count() - usize::from(current.is_some()) >= storage.limits.max_entries
            {
                return Err("ENOSPC: inode limit exceeded".into());
            }
            let status =
                SymlinkStatus::new(0o120777, super::super::now_ms(), target, &storage.ledger)?;
            let backup = publication::PreparedBackup::new(&storage, &path, locations.backup.as_deref(), options.backup.as_ref().is_some_and(|b| b.rename))?;
            let target_charge = storage.reserve_name(&path)?;
            let charge = backup.and_then(|b| b.commit(&mut storage, &path))
                .or(target_charge).or_else(|| MemoryVfs::unlink_locked(&mut storage, &path)).unwrap();
            storage.insert_symlink(path.clone(), target, status, charge);
            let MemoryNode::Symlink { status, .. } = &storage.nodes[&path] else {
                unreachable!()
            };
            status.mode.store(0o120000 | mode, Ordering::Relaxed);
            if let Some(value) = atime {
                status.times.lock().unwrap().0 = value;
            }
            if let Some(value) = mtime {
                status.times.lock().unwrap().1 = value;
            }
            self.retain(&mut session, &mut storage, &path)
        })
    }

    fn rename<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        destination: FuseInode,
        new_name: &'a [u8],
        options: &'a FuseRenameOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let session = self.admit()?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
            let (from, _) =
                self.mutation_location(&session, &storage, parent, name, &options.mutation, false)?;
            let (to, _) = self.mutation_location(
                &session,
                &storage,
                destination,
                new_name,
                &options.mutation,
                false,
            )?;
            MemoryVfs::rename_nodes_locked(&mut storage, from, to, options.no_replace)?;
            Ok(())
        })
    }

    fn check_link(
        &self,
        source_parent: FuseInode,
        source_name: &[u8],
        target_parent: FuseInode,
        target_name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let session = self.admit()?;
        let storage = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
        for (parent, name) in [(source_parent, source_name), (target_parent, target_name)] {
            let (path, _) = self.location(&session, &storage, parent, name)?;
            if storage.devices == Devices::Mounted || matches!(self.inode(&session, parent)?.pin, Pin::Device { .. }) {
                return Err("ENOTSUP: device namespace hard links unavailable".into());
            }
            if storage.devices.entry(&path).is_some() { return Err("EBUSY: protected device entry".into()); }
            storage.admit_namespace_path(&path)?;
        }
        Ok(())
    }
    fn link<'a>(
        &'a self,
        ino: FuseInode,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let source = self.inode(&session, ino)?;
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter().chain(options.backup.iter().flat_map(|b| b.mutation.observations)))?;
            let (path, current) =
                self.mutation_location(&session, &storage, parent, name, &options.mutation, false)?;
            let (node, anonymous) = match &source.pin {
                Pin::File(file)
                    if storage.files[&file.ino].linked || storage.files[&file.ino].anonymous =>
                {
                    (
                        MemoryNode::File { ino: file.ino },
                        storage.files[&file.ino].anonymous,
                    )
                }
                Pin::File(_) => return Err("ENOENT: cannot resurrect an unlinked file".into()),
                Pin::Symlink { node, .. } => {
                    let MemoryNode::Symlink { status, .. } = node else {
                        unreachable!()
                    };
                    if status.nlink.load(Ordering::Relaxed) == 0 {
                        return Err("ENOENT: cannot resurrect an unlinked symlink".into());
                    }
                    (node.clone(), false)
                }
                Pin::Directory(_) => return Err("EPERM: directory hardlinks are forbidden".into()),
                Pin::Device { .. } => return Err("ENOTSUP: device hardlinks unavailable".into()),
            };
            self.check_expected(current.as_ref(), &options.expected)?;
            let backup_path = self.backup_location(&session, &storage, &path, matches!(options.expected, FuseExpected::Revision(_)), options.backup.as_ref())?;
            if backup_path.as_ref().and_then(|path| storage.nodes.get(path)).is_some_and(|backup| backup.ino() == node.ino()) {
                return Err("EINVAL: backup would overwrite hardlink source".into());
            }
            if current.is_some() && matches!(options.expected, FuseExpected::Any) {
                return Err("EEXIST: hardlink destination exists".into());
            }
            if let Some(stat) = &current {
                if stat.kind == VfsEntryKind::Directory {
                    return Err("EISDIR: hardlink destination is a directory".into());
                }
                if options.backup.is_none() && stat.identity.as_ref() == Some(&source.identity) {
                    return self.retain(&mut session, &mut storage, &path);
                }
            }
            // Admission credits only the name replaced in this same atomic commit.
            if storage.entry_count() - usize::from(current.is_some()) - usize::from(anonymous)
                >= storage.limits.max_entries
            {
                return Err("ENOSPC: inode limit exceeded".into());
            }
            let backup = publication::PreparedBackup::new(&storage, &path, backup_path.as_deref(), options.backup.as_ref().is_some_and(|b| b.rename))?;
            let target_charge = storage.reserve_name(&path)?;
            let charge = backup.and_then(|b| b.commit(&mut storage, &path))
                .or(target_charge).or_else(|| MemoryVfs::unlink_locked(&mut storage, &path)).unwrap();
            if anonymous {
                let file = storage.files.get_mut(&node.ino()).unwrap();
                file.anonymous = false;
                file.linked = true;
                let now = super::super::now_ms();
                file.status_changed(now);
                storage.anonymous_entries -= 1;
                storage.parent_changed(&path, now);
                storage.insert_node(path.clone(), node, charge);
            } else {
                MemoryVfs::link_node(&mut storage, node, path.clone(), charge)?;
            }
            self.retain(&mut session, &mut storage, &path)
        })
    }

    fn create_anonymous<'a>(
        &'a self,
        parent: FuseInode,
        mode: u32,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let mut session = self.admit()?;
            let parent_inode = self.inode(&session, parent)?;
            options.check()?;
            let mut storage = self
                .storage
                .state
                .write()
                .map_err(|_| "EIO: storage lock poisoned")?;
            self.directory(parent_inode)?;
            if mode > 0o7777 {
                return Err("EINVAL: invalid anonymous file mode".into());
            }
            if parent_inode.pin.stat(&self.storage, &storage)?.mode & 0o300 != 0o300 {
                return Err("EACCES: anonymous creation denied".into());
            }
            if matches!(parent_inode.pin, Pin::Device { .. }) {
                return Err("ENOTSUP: anonymous device files unavailable".into());
            }
            let charge = storage.ledger.reserve(0, 0, 1)?;
            let file = RetainedFile {
                fs: self.storage.clone(),
                ino: storage.create_anonymous_file(0o100000 | mode)?,
            };
            let stat = file.stat_locked(&storage);
            let identity = stat.identity.clone().unwrap();
            let id = session.allocate();
            session.identities.insert(identity.clone(), id);
            session.inodes.insert(
                id,
                Inode {
                    identity,
                    pin: Pin::File(Arc::new(file)),
                    lookups: 1,
                    handles: 1,
                },
            );
            let fh = session.allocate();
            session.files.insert(
                fh,
                FileHandle {
                    _charge: charge,
                    ino: id,
                    access: FuseAccess::ReadWrite,
                    ownership: None,
                    snapshot: None,
                    noatime: false,
                },
            );
            Ok(FuseCreatedEntry {
                entry: FuseEntry {
                    ino: FuseInode {
                        scope: self.scope,
                        id,
                    },
                    stat: self.fuse_stat(stat, &session.inodes[&id].pin, &storage),
                    boundary: None,
                },
                fh: FuseFileHandle {
                    scope: self.scope,
                    id: fh,
                },
                creation: FuseCreation::Created,
                cleanup: None,
            })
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
            let session = self.admit()?;
            let (inode, access) = if let Some(fh) = fh {
                let (inode, access) = self.file(&session, ino, fh)?;
                (inode, Some(access))
            } else {
                (self.inode(&session, ino)?, None)
            };
            let mut storage = self.storage.mutation_storage(&options.mutation.operation, options.mutation.observations.iter())?;
            let ownership = fh.and_then(|fh| session.files[&fh.id].ownership.as_deref());
            if let Some(ownership) = ownership {
                ownership.check(&storage)?;
            }
            self.check_guards(&session, &storage, &options.mutation)?;
            let before = inode.pin.stat(&self.storage, &storage)?;
            if options
                .expected
                .as_ref()
                .is_some_and(|receipt| !receipt.matches(self.scope, &before))
            {
                return Err("EAGAIN: inode revision changed".into());
            }
            if changes == &FuseAttributes::default() {
                return Ok(self.fuse_stat(before, &inode.pin, &storage));
            }
            if changes.uid.is_some() || changes.gid.is_some() {
                return Err("ENOTSUP: ownership changes unavailable".into());
            }
            if changes.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid inode mode".into());
            }
            let atime = changes.atime_ns;
            let mtime = changes.mtime_ns;
            if matches!(inode.pin, Pin::Device { .. }) {
                return Err("ENOTSUP: device metadata mutation unavailable".into());
            }
            if let Some(size) = changes.size {
                validate_offset(size)?;
                if size > (1_u64 << 53) - 1 {
                    return Err("EFBIG: size exceeds shared memory representation".into());
                }
                if before.kind != VfsEntryKind::File {
                    return Err(if before.kind == VfsEntryKind::Directory {
                        "EISDIR: cannot resize a directory"
                    } else {
                        "EINVAL: cannot resize a symlink"
                    }
                    .into());
                }
                if access == Some(FuseAccess::Read) {
                    return Err("EBADF: resize needs captured write access".into());
                }
                if access.is_none() && before.mode & 0o200 == 0 {
                    return Err("EACCES: inode resize denied".into());
                }
                let size = usize::try_from(size).map_err(|_| "EFBIG: file too large")?;
                let Pin::File(file) = &inode.pin else {
                    unreachable!()
                };
                file.resize_locked(&mut storage, size, true)?;
            }
            let now = super::super::now_ms();
            match &inode.pin {
                Pin::File(file) => {
                    let file = storage.files.get_mut(&file.ino).unwrap();
                    if let Some(mode) = changes.mode {
                        file.mode = (file.mode & !0o7777) | mode;
                    }
                    file.set_times((atime, mtime));
                    file.status_changed(now);
                }
                Pin::Directory(dir) => {
                    let mut held = dir
                        .location
                        .lock()
                        .map_err(|_| "EIO: directory lock poisoned")?;
                    if let Some(path) = &held.path {
                        let Some(MemoryNode::Directory {
                            mode,
                            atime_ns,
                            mtime_ns,
                            ctime_ms,
                            revision,
                            ..
                        }) = storage.nodes.get_mut(path)
                        else {
                            return Err("ENOENT: detached directory".into());
                        };
                        if let Some(value) = changes.mode {
                            *mode = (*mode & !0o7777) | value;
                        }
                        if let Some(value) = atime {
                            *atime_ns = value;
                        }
                        if let Some(value) = mtime {
                            *mtime_ns = value;
                        }
                        *ctime_ms = now;
                        *revision += 1;
                    } else {
                        let stat = &mut held.stat.metadata;
                        if let Some(mode) = changes.mode {
                            stat.mode = (stat.mode & !0o7777) | mode;
                        }
                        if let Some(value) = atime {
                            stat.atime_ms = timestamp_ms(value);
                        }
                        if let Some(value) = mtime {
                            stat.mtime_ms = timestamp_ms(value);
                        }
                        stat.ctime_ms = Some(now);
                        stat.revision = Some(stat.revision.unwrap_or(0) + 1);
                        if let Some(value) = atime { held.stat.atime_ns = Some(value); }
                        if let Some(value) = mtime { held.stat.mtime_ns = Some(value); }
                    }
                }
                Pin::Symlink { node, .. } => {
                    let MemoryNode::Symlink { status, .. } = node else {
                        unreachable!()
                    };
                    if let Some(mode) = changes.mode {
                        status.mode.store(
                            (status.mode.load(Ordering::Relaxed) & !0o7777) | mode,
                            Ordering::Relaxed,
                        );
                    }
                    if let Some(value) = atime {
                        status.times.lock().unwrap().0 = value;
                    }
                    if let Some(value) = mtime {
                        status.times.lock().unwrap().1 = value;
                    }
                    status.ctime_bits.store(now.to_bits(), Ordering::Relaxed);
                    status.revision.fetch_add(1, Ordering::Relaxed);
                }
                Pin::Device { .. } => unreachable!(),
            }
            if let Some(ownership) = ownership {
                ownership.revision.store(
                    storage.files[&ownership.file.ino].revision,
                    Ordering::Relaxed,
                );
            }
            Ok(self.fuse_stat(
                inode.pin.stat(&self.storage, &storage)?, &inode.pin, &storage,
            ))
        })
    }

    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let session = self.admit()?;
        self.file(&session, ino, fh)?;
        options.check()
    }

    fn supports_fsync(&self) -> bool {
        true
    }
    fn fsync(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        _data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let session = self.admit()?;
        self.file(&session, ino, fh)?;
        options.check()
    }

    fn release(&self, ino: FuseInode, fh: FuseFileHandle, _options: &FuseReleaseOptions) -> Result<(), String> {
        let mut session = self.admit()?;
        self.file(&session, ino, fh)?;
        session.files.remove(&fh.id);
        session.inodes.get_mut(&ino.id).unwrap().handles -= 1;
        session.collect(ino.id);
        Ok(())
    }

    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let session = self.admit()?;
        let inode = self.inode(&session, ino)?;
        options.check()?;
        match &inode.pin {
            Pin::Symlink {
                node: MemoryNode::Symlink { target, .. },
                ..
            } => Ok(target.as_bytes().to_vec()),
            _ => Err("EINVAL: inode is not a symlink".into()),
        }
    }

    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        let mut session = self.admit()?;
        let inode = self.inode(&session, ino)?;
        options.check()?;
        let stat = self.stat(inode)?;
        if stat.kind != VfsEntryKind::Directory {
            return Err("ENOTDIR: expected a directory".into());
        }
        if stat.mode & 0o400 == 0 {
            return Err("EACCES: directory read denied".into());
        }
        let generation = {
            let storage = self
                .storage
                .state
                .read()
                .map_err(|_| "EIO: storage lock poisoned")?;
            match &session.inodes[&ino.id].pin {
                Pin::Directory(dir) => {
                    let location = dir
                        .location
                        .lock()
                        .map_err(|_| "EIO: directory lock poisoned")?;
                    match location.path.as_ref().and_then(|p| storage.nodes.get(p)) {
                        Some(MemoryNode::Directory { generation, .. }) => *generation,
                        _ => location.generation,
                    }
                }
                _ => storage.device_generation,
            }
        };
        let charge = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?.ledger.reserve(0, 0, 1)?;
        let id = session.allocate();
        session.inodes.get_mut(&ino.id).unwrap().handles += 1;
        session.directories.insert(
            id,
            DirectoryHandle {
                _charge: charge,
                ino: ino.id,
                generation,
                cookies: Vec::new(),
            },
        );
        Ok(FuseDirectoryHandle {
            scope: self.scope,
            id,
        })
    }

    fn fsyncdir(
        &self, ino: FuseInode, dh: FuseDirectoryHandle, _data_only: bool, options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let session = self.admit()?;
        if ino.scope != self.scope || dh.scope != self.scope
            || !session.directories.get(&dh.id).is_some_and(|dir| dir.ino == ino.id)
        {
            return Err("EBADF: invalid directory handle".into());
        }
        options.check()
    }

    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        max_entries: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        let mut session = self.admit()?;
        if ino.scope != self.scope || dh.scope != self.scope {
            return Err("EBADF: foreign directory handle".into());
        }
        let handle = session
            .directories
            .get(&dh.id)
            .filter(|h| h.ino == ino.id)
            .ok_or("EBADF: invalid directory handle")?;
        options.check()?;
        let inode = &session.inodes[&ino.id];
        let storage = self
            .storage
            .state
            .read()
            .map_err(|_| "EIO: storage lock poisoned")?;
        let (directory, generation) = match &inode.pin {
            Pin::Directory(dir) => {
                let location = dir
                    .location
                    .lock()
                    .map_err(|_| "EIO: directory lock poisoned")?;
                let generation = match location.path.as_ref().and_then(|p| storage.nodes.get(p)) {
                    Some(MemoryNode::Directory { generation, .. }) => *generation,
                    _ => location.generation,
                };
                (location.path.clone(), generation)
            }
            Pin::Device { name, .. } => (Some(name.clone()), storage.device_generation),
            _ => return Err("ENOTDIR: expected a directory".into()),
        };
        if generation != handle.generation {
            return Err("EAGAIN: directory changed".into());
        }
        let mut after = if offset == 0 {
            None
        } else {
            Some(
                handle
                    .cookies
                    .get(
                        usize::try_from(offset - 1)
                            .map_err(|_| "EINVAL: unissued directory cookie")?,
                    )
                    .ok_or("EINVAL: unissued directory cookie")?
                    .clone(),
            )
        };
        if max_entries == 0 {
            return Ok(FuseDirectoryPage {
                entries: Vec::new(),
                eof: false,
            });
        }
        let Some(directory) = directory else {
            return Ok(FuseDirectoryPage {
                entries: Vec::new(),
                eof: true,
            });
        };
        let prefix = if directory == "/" {
            "/".to_owned()
        } else {
            format!("{directory}/")
        };
        let mut devices = BTreeMap::new();
        if directory == "/" && matches!(storage.devices, Devices::Null | Devices::Extended) {
            devices.insert(b"dev".to_vec(), VfsEntryKind::Directory);
        }
        if storage.devices.entry(&directory) == Some("") {
            for name in ["null", "zero", "random", "urandom", "full"] {
                if storage.devices.entry(&format!("{prefix}{name}")).is_some() {
                    devices.insert(name.as_bytes().to_vec(), VfsEntryKind::Character);
                }
            }
        }
        let mut entries = Vec::new();
        let mut cookie = offset;
        let mut eof = false;
        loop {
            options.check()?;
            let ordinary = next_child(&storage, &prefix, after.as_deref(), options)?;
            let device = devices.iter().find(|(name, _)| {
                after
                    .as_ref()
                    .is_none_or(|last| name.as_slice() > last.as_bytes())
            });
            let next = match (ordinary, device) {
                (None, None) => {
                    eof = true;
                    None
                }
                (Some(entry), None) => Some(entry),
                (None, Some((name, kind))) => {
                    Some((String::from_utf8(name.clone()).unwrap(), *kind))
                }
                (Some(entry), Some((name, kind))) => {
                    if entry.0.as_bytes() < name.as_slice() {
                        Some(entry)
                    } else {
                        Some((String::from_utf8(name.clone()).unwrap(), *kind))
                    }
                }
            };
            if entries.len() == max_entries {
                break;
            }
            let Some((name, kind)) = next else { break };
            cookie += 1;
            let handle = session.directories.get_mut(&dh.id).unwrap();
            if cookie as usize > handle.cookies.len() {
                handle.cookies.push(name.clone());
            }
            entries.push(FuseDirectoryEntry {
                name: name.as_bytes().to_vec(),
                kind,
                cookie,
            });
            after = Some(name);
        }
        Ok(FuseDirectoryPage { entries, eof })
    }

    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        let mut session = self.admit()?;
        if ino.scope != self.scope
            || dh.scope != self.scope
            || !session
                .directories
                .get(&dh.id)
                .is_some_and(|h| h.ino == ino.id)
        {
            return Err("EBADF: invalid directory handle".into());
        }
        session.directories.remove(&dh.id);
        session.inodes.get_mut(&ino.id).unwrap().handles -= 1;
        session.collect(ino.id);
        Ok(())
    }
}

// Seek directly after the last issued component. Skip an entire descendant
// range at its slash boundary without walking its files or losing siblings.
fn next_child(
    storage: &MemoryState,
    prefix: &str,
    after: Option<&str>,
    options: &FuseOptions<'_>,
) -> Result<Option<(String, VfsEntryKind)>, String> {
    use std::ops::Bound::{Excluded, Included, Unbounded};
    let mut lower = after.map_or_else(
        || Included(prefix.to_owned()),
        |name| Excluded(format!("{prefix}{name}")),
    );
    loop {
        options.check()?;
        let Some((path, node)) = storage.nodes.range((lower, Unbounded)).next() else {
            return Ok(None);
        };
        let Some(name) = path.strip_prefix(prefix) else {
            return Ok(None);
        };
        if name.is_empty() {
            lower = Excluded(path.clone());
            continue;
        }
        if let Some(slash) = name.find('/') {
            lower = Included(format!("{prefix}{}0", &name[..slash]));
            continue;
        }
        return Ok(Some((
            name.to_owned(),
            match node {
                MemoryNode::File { .. } => VfsEntryKind::File,
                MemoryNode::Directory { .. } => VfsEntryKind::Directory,
                MemoryNode::Symlink { .. } => VfsEntryKind::Symlink,
            },
        )));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admission_checker_preserves_fnmut_errors_and_cancellation_precedence() {
        use std::cell::{Cell, RefCell};
        let calls = Cell::new(0);
        let mut remaining = 1;
        let mut callback = || {
            calls.set(calls.get() + 1);
            if remaining == 0 {
                Err("EINTR: ownership revoked".to_owned())
            } else {
                remaining -= 1;
                Ok(())
            }
        };
        let callback = RefCell::new(&mut callback);
        let check = || callback.borrow_mut()();
        let cancel = crate::CancellationToken::new();
        let options = FuseOptions { cancel: Some(&cancel), check: Some(&check), ..Default::default() };
        options.check().unwrap();
        assert_eq!(options.clone().check().unwrap_err(), "EINTR: ownership revoked");
        cancel.cancel();
        assert_eq!(options.check().unwrap_err(), "ECANCELED: filesystem operation cancelled");
        assert_eq!(calls.get(), 2);
        FuseOptions::default().check().unwrap();
    }

    #[test]
    fn retained_file_stream_rechecks_admission_and_releases_after_denial() {
        use crate::vfs::fuse_runtime::{read_fuse_file_stream, run_fuse_future, write_fuse_file, FuseReadOptions, ResolveFusePathOptions};
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        run_fuse_future(write_fuse_file(&fs, b"/input", b"abcd", &Default::default())).unwrap();
        let admitted = std::cell::Cell::new(true);
        let check = || if admitted.get() { Ok(()) } else { Err("EINTR: read ownership revoked".to_owned()) };
        let mut stream = run_fuse_future(read_fuse_file_stream(&fs, b"/input", &FuseReadOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { check: Some(&check), ..Default::default() },
                ..Default::default()
            },
            chunk_size: Some(2),
            ..Default::default()
        })).unwrap();
        assert_eq!(stream.next().unwrap().unwrap(), b"ab");
        admitted.set(false);
        assert_eq!(stream.next().unwrap().unwrap_err(), "EINTR: read ownership revoked");
        assert!(stream.next().is_none());
        let session = fs.session.lock().unwrap();
        assert!(session.files.is_empty());
        assert!(session.inodes.values().all(|inode| inode.handles == 0));
    }

    #[test]
    fn retained_directory_stream_rechecks_buffered_entries_and_releases_after_denial() {
        use crate::vfs::fuse_runtime::{iterate_fuse_directory, run_fuse_future, write_fuse_file, FuseReadDirectoryOptions, ResolveFusePathOptions};
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        for name in [b"/a", b"/b"] {
            run_fuse_future(write_fuse_file(&fs, name, b"x", &Default::default())).unwrap();
        }
        let admitted = std::cell::Cell::new(true);
        let check = || if admitted.get() { Ok(()) } else { Err("EINTR: directory ownership revoked".to_owned()) };
        let mut stream = iterate_fuse_directory(&fs, b"/", &FuseReadDirectoryOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions { check: Some(&check), ..Default::default() },
                ..Default::default()
            },
            ..Default::default()
        }).unwrap();
        stream.next().unwrap().unwrap();
        admitted.set(false);
        assert_eq!(stream.next().unwrap().unwrap_err(), "EINTR: directory ownership revoked");
        assert!(stream.next().is_none());
        let session = fs.session.lock().unwrap();
        assert!(session.directories.is_empty());
        assert!(session.inodes.values().all(|inode| inode.handles == 0));
    }
    #[test]
    fn known_append_admits_only_available_retained_capacity() {
        use crate::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

        for (maximum, admitted) in [(3, false), (4, true)] {
            let storage = MemoryVfs::with_limits(MemoryVfsLimits {
                max_retained_bytes: maximum,
                ..Default::default()
            }).unwrap();
            let fs = storage.fuse();
            let admission = |bytes| FuseAccessOptions {
                append_bytes: Some(bytes),
                write_operation: Some(FuseWriteOperation::Append),
                ..Default::default()
            };
            assert!(fs.access(fs.root(), 3, &admission(maximum as u64)).unwrap_err().starts_with("ENOSPC:"));
            run_fuse_future(write_fuse_file(&fs, b"/a", b"x", &Default::default())).unwrap();
            let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
            fs.access(entry.ino, 2, &admission(0)).unwrap();
            let result = fs.access(entry.ino, 2, &admission(1));
            if admitted { result.unwrap(); } else { assert!(result.unwrap_err().starts_with("ENOSPC:")); }
            let fh = run_fuse_future(fs.open(entry.ino, &FuseOpenOptions {
                access: FuseAccess::Write, synchronization: None, write_operation: Some(FuseWriteOperation::Append), special: None,
            }, &Default::default())).unwrap();
            let result = fs.append(entry.ino, fh, b"!", &Default::default());
            if admitted { result.unwrap(); } else { assert!(result.unwrap_err().starts_with("ENOSPC:")); }
            fs.release(entry.ino, fh, &Default::default()).unwrap();
            fs.forget(entry.ino, 1).unwrap();
        }
    }

    #[test]
    fn fuse_device_directory_mutations_invalidate_cookies() {
        let storage = MemoryVfs::new();
        storage.set_devices(Devices::Null);
        let fs = storage.fuse();
        let dev = fs
            .lookup(fs.root(), b"dev", &FuseOptions::default())
            .unwrap();
        let dh = fs.opendir(dev.ino, &FuseOptions::default()).unwrap();
        storage.set_devices(Devices::Extended);
        assert!(
            fs.readdir(dev.ino, dh, 0, 0, &FuseOptions::default())
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
    }
    #[test]
    fn mounted_zero_reports_character_kind_in_lookup_getattr_and_readdir() {
        let storage = MemoryVfs::new();
        storage.set_devices(Devices::Mounted);
        let fs = storage.fuse();
        let options = FuseOptions::default();
        let root = fs.root();
        let zero = fs.lookup(root, b"zero", &options).unwrap();
        assert_eq!(zero.stat.metadata.kind, VfsEntryKind::Character);
        assert_eq!(
            fs.getattr(zero.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None }).unwrap().metadata.kind,
            VfsEntryKind::Character
        );
        let dir = fs.opendir(root, &options).unwrap();
        let page = fs.readdir(root, dir, 0, 16, &options).unwrap();
        let entry = page.entries.iter().find(|e| e.name == b"zero").unwrap();
        assert_eq!(entry.kind, VfsEntryKind::Character);
        fs.releasedir(root, dir).unwrap();
        fs.forget(zero.ino, 1).unwrap();
    }

    #[test]
    fn fuse_mounted_devices_preserve_write_policy() {
        let storage = MemoryVfs::new();
        storage.set_devices(Devices::Mounted);
        let fs = storage.fuse();
        let device = fs
            .lookup(fs.root(), b"urandom", &FuseOptions::default())
            .unwrap();
        let fh = fuse_async::block_on(fs
            .open(
                device.ino,
                &FuseOpenOptions {
                    synchronization: None,
                    access: FuseAccess::ReadWrite,
                    write_operation: None,
                    special: Some(FuseSpecialType::Character),
                },
                &Default::default(),
            ))
            .unwrap();
        assert!(
            fs.write(device.ino, fh, 0, b"a", &Default::default())
                .unwrap_err()
                .starts_with("EPERM:")
        );
        assert_eq!(
            fs.read(device.ino, fh, 0, 1, &FuseOptions::default())
                .unwrap()
                .len(),
            1
        );
        assert!(
            fuse_async::block_on(fs.open(
                fs.root(),
                &FuseOpenOptions {
                    synchronization: None,
                    access: FuseAccess::Read,
                    write_operation: None,
                    special: None
                },
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("EISDIR:")
        );
    }
    #[test]
    fn fuse_namespace_device_refusals_have_no_effect() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let dev = fs.lookup(fs.root(), b"dev", &Default::default()).unwrap();
        assert!(
            fuse_async::block_on(fs.create(dev.ino, b"new", &Default::default()))
                .unwrap_err()
                .starts_with("ENOTSUP:")
        );
        assert!(
            fuse_async::block_on(fs.unlink(fs.root(), b"dev", &Default::default()))
                .unwrap_err()
                .starts_with("EBUSY:")
        );
        assert!(fs.lookup(dev.ino, b"new", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        storage.set_devices(Devices::Mounted);
        let mounted = storage.fuse();
        assert!(
            fuse_async::block_on(mounted
                .create(mounted.root(), b"null", &Default::default()))
                .unwrap_err()
                .starts_with("EROFS:")
        );
        assert!(
            fuse_async::block_on(mounted
                .create(mounted.root(), b"new", &Default::default()))
                .unwrap_err()
                .starts_with("EACCES:")
        );
        assert_eq!(storage.state.read().unwrap().nodes.len(), 1);
    }
}
