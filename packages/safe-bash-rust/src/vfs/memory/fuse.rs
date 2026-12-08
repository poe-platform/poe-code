use super::*;
use crate::vfs::FileReadHandle;
use crate::vfs::fuse::*;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};

// Pins refer to the existing memory storage. They never resolve an old spelling
// to recover authority after rename, unlink, or replacement.
enum Pin {
    File(RetainedFile),
    Directory(descriptor::RetainedDirectory),
    Symlink { node: MemoryNode, stat: FileStat },
    Device { name: String, stat: FileStat },
}

struct Inode {
    identity: EntryIdentity,
    pin: Pin,
    lookups: u64,
    handles: u64,
}

struct FileHandle {
    ino: u64,
    access: FuseAccess,
}
struct DirectoryHandle {
    ino: u64,
    generation: u64,
    issued: u64,
}

#[derive(Default)]
struct Session {
    next: u64,
    inodes: HashMap<u64, Inode>,
    files: HashMap<u64, FileHandle>,
    directories: HashMap<u64, DirectoryHandle>,
}

/// One FUSE admission/lifetime domain borrowing a MemoryVfs storage core.
/// Destruction retires this session's pins without destroying shared storage.
pub struct MemoryFuse {
    storage: MemoryVfs,
    scope: u64,
    closing: AtomicBool,
    session: Mutex<Session>,
}

impl MemoryVfs {
    pub fn fuse(&self) -> MemoryFuse {
        let fs = MemoryFuse {
            storage: self.clone(),
            scope: next_fuse_scope(),
            closing: AtomicBool::new(false),
            session: Mutex::new(Session::default()),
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
            self.inodes.remove(&id);
        }
    }
}

impl MemoryFuse {
    fn admit(&self, options: &FuseOptions<'_>) -> Result<MutexGuard<'_, Session>, String> {
        let session = self
            .session
            .lock()
            .map_err(|_| "EIO: FUSE session lock poisoned")?;
        if self.closing.load(Ordering::Acquire) {
            return Err("EBADF: filesystem destroyed".into());
        }
        options.check()?;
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
        match &inode.pin {
            Pin::File(file) => Ok(file.stat()),
            Pin::Directory(dir) => dir.stat(),
            Pin::Device { stat, .. } => Ok(stat.clone()),
            Pin::Symlink { node, stat } => {
                let mut stat = stat.clone();
                if let MemoryNode::Symlink { status, ino, .. } = node {
                    let storage = self
                        .storage
                        .state
                        .read()
                        .map_err(|_| "EIO: storage lock poisoned")?;
                    stat.nlink = Some(storage.nodes.values().filter(|n| n.ino() == *ino).count());
                    stat.mode = status.mode.load(Ordering::Relaxed);
                    stat.revision = Some(status.revision.load(Ordering::Relaxed));
                    stat.ctime_ms = Some(f64::from_bits(status.ctime_bits.load(Ordering::Relaxed)));
                }
                Ok(stat)
            }
        }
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
            Pin::Device { name, stat } if stat.kind == VfsEntryKind::Directory => Ok(name.clone()),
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
        if let Some((&id, inode)) = session
            .inodes
            .iter_mut()
            .find(|(_, n)| n.identity == identity)
        {
            inode.lookups = inode
                .lookups
                .checked_add(1)
                .ok_or("EOVERFLOW: lookup count overflow")?;
            return Ok(FuseEntry {
                ino: FuseInode {
                    scope: self.scope,
                    id,
                },
                stat,
            });
        }
        let pin = if let Some(name) = storage.devices.entry(path) {
            Pin::Device {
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
                    Pin::File(RetainedFile {
                        fs: self.storage.clone(),
                        ino,
                        access: crate::vfs::RedirectAccess::ReadWrite,
                    })
                }
                MemoryNode::Directory {
                    retained,
                    generation,
                    ..
                } => {
                    let location = retained.upgrade().unwrap_or_else(|| {
                        let location = Arc::new(Mutex::new(DirectoryReadState {
                            generation: *generation,
                            path: Some(path.to_owned()),
                            stat: stat.clone(),
                        }));
                        *retained = Arc::downgrade(&location);
                        location
                    });
                    Pin::Directory(descriptor::RetainedDirectory {
                        fs: self.storage.clone(),
                        location,
                    })
                }
                node @ MemoryNode::Symlink { .. } => Pin::Symlink {
                    node: node.clone(),
                    stat: stat.clone(),
                },
            }
        };
        let id = session.allocate();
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
            stat,
        })
    }

    fn write_pin(
        &self,
        inode: &Inode,
        offset: Option<u64>,
        bytes: &[u8],
    ) -> Result<FuseAppendResult, String> {
        let bytes = &bytes[..bytes.len().min(65536)];
        match &inode.pin {
            Pin::File(file) => {
                if bytes.is_empty() {
                    let storage = self
                        .storage
                        .state
                        .read()
                        .map_err(|_| "EIO: storage lock poisoned")?;
                    return Ok(FuseAppendResult {
                        count: 0,
                        position: Some(
                            offset.unwrap_or(storage.files[&file.ino].data.len() as u64),
                        ),
                    });
                }
                let position = file.write(offset, bytes)?;
                Ok(FuseAppendResult {
                    count: bytes.len(),
                    position: Some(position as u64),
                })
            }
            Pin::Device { name, .. } => {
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
    fn root(&self) -> FuseInode {
        FuseInode {
            scope: self.scope,
            id: 1,
        }
    }

    fn destroy(&self) -> Result<(), String> {
        self.closing.store(true, Ordering::Release);
        let mut session = self
            .session
            .lock()
            .map_err(|_| "EIO: FUSE session lock poisoned")?;
        session.files.clear();
        session.directories.clear();
        session.inodes.clear();
        Ok(())
    }

    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut session = self.admit(options)?;
        validate_name(name)?;
        let inode = self.inode(&session, parent)?;
        let mut storage = self
            .storage
            .state
            .write()
            .map_err(|_| "EIO: storage lock poisoned")?;
        let directory = self.directory(inode)?;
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
        let mut session = self.admit(&FuseOptions::default())?;
        let inode = self.inode(&session, ino)?;
        if count > inode.lookups || ino.id == 1 && count != 0 {
            return Err("EINVAL: invalid lookup decrement".into());
        }
        session.inodes.get_mut(&ino.id).unwrap().lookups -= count;
        session.collect(ino.id);
        Ok(())
    }

    fn access(&self, ino: FuseInode, mask: u32, options: &FuseOptions<'_>) -> Result<(), String> {
        let session = self.admit(options)?;
        if mask > 7 {
            return Err("EINVAL: invalid access mask".into());
        }
        let stat = self.stat(self.inode(&session, ino)?)?;
        if (stat.mode >> 6) & mask != mask {
            return Err("EACCES: access denied".into());
        }
        Ok(())
    }

    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseOptions<'_>,
    ) -> Result<FileStat, String> {
        let session = self.admit(options)?;
        let inode = if let Some(fh) = fh {
            self.file(&session, ino, fh)?.0
        } else {
            self.inode(&session, ino)?
        };
        self.stat(inode)
    }

    fn open(
        &self,
        ino: FuseInode,
        open: &FuseOpenOptions,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileHandle, String> {
        let mut session = self.admit(options)?;
        let inode = self.inode(&session, ino)?;
        let stat = self.stat(inode)?;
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
        let mask = u32::from(access.readable()) * 0o400 | u32::from(access.writable()) * 0o200;
        if stat.mode & mask != mask {
            return Err("EACCES: open access denied".into());
        }
        let id = session.allocate();
        session.inodes.get_mut(&ino.id).unwrap().handles += 1;
        session.files.insert(
            id,
            FileHandle {
                ino: ino.id,
                access,
            },
        );
        Ok(FuseFileHandle {
            scope: self.scope,
            id,
        })
    }

    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        let session = self.admit(options)?;
        let (inode, _) = self.file(&session, ino, fh)?;
        let regular = matches!(inode.pin, Pin::File(_));
        Ok(FuseFileInfo {
            seekable: !matches!(inode.pin, Pin::Directory(_))
                && self.stat(inode)?.kind != VfsEntryKind::Directory,
            append_position: regular,
        })
    }

    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        let session = self.admit(options)?;
        match &self.file(&session, ino, fh)?.0.pin {
            Pin::File(file) => Ok(file.stat().size as u64),
            Pin::Directory(_) => Ok(i64::MAX as u64),
            Pin::Device { stat, .. } => Ok(if stat.kind == VfsEntryKind::Directory {
                i64::MAX as u64
            } else {
                0
            }),
            _ => Err("ENOTSUP: no seek end position".into()),
        }
    }

    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        let session = self.admit(options)?;
        self.file(&session, ino, fh)?;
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
        let session = self.admit(options)?;
        let (inode, access) = self.file(&session, ino, fh)?;
        validate_offset(offset)?;
        if !access.readable() {
            return Err("EBADF: handle is not readable".into());
        }
        match &inode.pin {
            Pin::File(file) => Ok(file.read(offset, size.min(65536))),
            Pin::Device { name, stat } => {
                if stat.kind == VfsEntryKind::Directory {
                    return Err("EISDIR: cannot read directory bytes".into());
                }
                if name == "null" {
                    return Ok(Vec::new());
                }
                let mut bytes = vec![0; size.min(65536)];
                if name == "random" || name == "urandom" {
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
        options: &FuseOptions<'_>,
    ) -> Result<usize, String> {
        let session = self.admit(options)?;
        let (inode, access) = self.file(&session, ino, fh)?;
        validate_offset(offset)?;
        if !access.writable() {
            return Err("EBADF: handle is not writable".into());
        }
        self.write_pin(inode, Some(offset), bytes).map(|r| r.count)
    }

    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let session = self.admit(options)?;
        let (inode, access) = self.file(&session, ino, fh)?;
        if !access.writable() {
            return Err("EBADF: handle is not writable".into());
        }
        self.write_pin(inode, None, bytes)
    }

    fn release(&self, ino: FuseInode, fh: FuseFileHandle) -> Result<(), String> {
        let mut session = self.admit(&FuseOptions::default())?;
        self.file(&session, ino, fh)?;
        session.files.remove(&fh.id);
        session.inodes.get_mut(&ino.id).unwrap().handles -= 1;
        session.collect(ino.id);
        Ok(())
    }

    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let session = self.admit(options)?;
        match &self.inode(&session, ino)?.pin {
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
        let mut session = self.admit(options)?;
        let stat = self.stat(self.inode(&session, ino)?)?;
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
                _ => 0,
            }
        };
        let id = session.allocate();
        session.inodes.get_mut(&ino.id).unwrap().handles += 1;
        session.directories.insert(
            id,
            DirectoryHandle {
                ino: ino.id,
                generation,
                issued: 0,
            },
        );
        Ok(FuseDirectoryHandle {
            scope: self.scope,
            id,
        })
    }

    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        max_entries: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        let mut session = self.admit(options)?;
        if ino.scope != self.scope || dh.scope != self.scope {
            return Err("EBADF: foreign directory handle".into());
        }
        let handle = session
            .directories
            .get(&dh.id)
            .filter(|h| h.ino == ino.id)
            .ok_or("EBADF: invalid directory handle")?;
        let issued = handle.issued;
        if offset > issued {
            return Err("EINVAL: unissued directory cookie".into());
        }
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
            Pin::Device { name, .. } => (Some(name.clone()), 0),
            _ => return Err("ENOTDIR: expected a directory".into()),
        };
        if generation != handle.generation {
            return Err("EAGAIN: directory changed".into());
        }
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
                    devices.insert(name.as_bytes().to_vec(), VfsEntryKind::File);
                }
            }
        }
        let mut ordinary = storage
            .nodes
            .range(prefix.clone()..)
            .take_while(|(path, _)| path.starts_with(&prefix))
            .filter_map(|(path, node)| {
                let name = &path[prefix.len()..];
                if name.is_empty() || name.contains('/') {
                    return None;
                }
                let kind = match node {
                    MemoryNode::File { .. } => VfsEntryKind::File,
                    MemoryNode::Directory { .. } => VfsEntryKind::Directory,
                    MemoryNode::Symlink { .. } => VfsEntryKind::Symlink,
                };
                Some((name.as_bytes().to_vec(), kind))
            })
            .peekable();
        let mut devices = devices.into_iter().peekable();
        let mut entries = Vec::new();
        let mut cookie = 0;
        while entries.len() < max_entries {
            let virtual_next = match (ordinary.peek(), devices.peek()) {
                (None, None) => break,
                (None, Some(_)) => true,
                (Some(_), None) => false,
                (Some((a, _)), Some((b, _))) => a >= b,
            };
            let (name, kind) = if virtual_next {
                let entry = devices.next().unwrap();
                if ordinary.peek().is_some_and(|(name, _)| *name == entry.0) {
                    ordinary.next();
                }
                entry
            } else {
                ordinary.next().unwrap()
            };
            cookie += 1;
            if cookie > offset {
                entries.push(FuseDirectoryEntry { name, kind, cookie });
            }
        }
        if let Some(last) = entries.last() {
            session.directories.get_mut(&dh.id).unwrap().issued = issued.max(last.cookie);
        }
        Ok(FuseDirectoryPage {
            eof: ordinary.peek().is_none() && devices.peek().is_none(),
            entries,
        })
    }

    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        let mut session = self.admit(&FuseOptions::default())?;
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
