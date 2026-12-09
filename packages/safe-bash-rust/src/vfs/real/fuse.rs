//! Linux retained-inode provider. Only initial root admission uses a host path.
//! Child lookup is openat(O_PATH|O_NOFOLLOW); subsequent opens use the trusted
//! procfs descriptor link, including after unlink or namespace replacement.
use super::RealVfs;
use crate::vfs::VfsEntryKind;
use crate::vfs::fuse::*;
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_int, c_long, c_void};
use std::fs::{File, Metadata};
use std::io::{Seek, SeekFrom};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileExt, MetadataExt};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

unsafe extern "C" {
    fn openat(fd: c_int, name: *const c_char, flags: c_int, ...) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn readlinkat(fd: c_int, name: *const c_char, buf: *mut c_char, size: usize) -> isize;
    fn getdents64(fd: c_int, buf: *mut c_void, size: usize) -> isize;
    fn syscall(number: c_long, ...) -> c_long;
    fn pwritev2(fd: c_int, vector: *const IoVec, count: c_int, offset: i64, flags: c_int) -> isize;
}
#[repr(C)]
struct IoVec {
    base: *const c_void,
    len: usize,
}

fn error(error: std::io::Error) -> String {
    let code = match error.raw_os_error() {
        Some(1) => "EPERM",
        Some(2) => "ENOENT",
        Some(4) => "EINTR",
        Some(5) => "EIO",
        Some(9) => "EBADF",
        Some(11) => "EAGAIN",
        Some(12) => "ENOMEM",
        Some(13) => "EACCES",
        Some(17) => "EEXIST",
        Some(18) => "EXDEV",
        Some(20) => "ENOTDIR",
        Some(21) => "EISDIR",
        Some(22) => "EINVAL",
        Some(23) => "ENFILE",
        Some(24) => "EMFILE",
        Some(27) => "EFBIG",
        Some(28) => "ENOSPC",
        Some(29) => "ESPIPE",
        Some(30) => "EROFS",
        Some(36) => "ENAMETOOLONG",
        Some(38) | Some(95) => "ENOTSUP",
        Some(39) => "ENOTEMPTY",
        Some(40) => "ELOOP",
        _ => "EIO",
    };
    format!("{code}: {error}")
}
fn opened(fd: c_int) -> Result<File, String> {
    if fd < 0 {
        Err(error(std::io::Error::last_os_error()))
    } else {
        // SAFETY: successful openat returns a new descriptor owned here.
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}
fn close_file(file: File) -> Result<(), String> {
    // Linux consumes the descriptor even if close reports EINTR; never retry it.
    if unsafe { close(file.into_raw_fd()) } < 0 {
        Err(error(std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}
fn component(name: &[u8]) -> Result<CString, String> {
    if name.is_empty() || name == b"." || name == b".." || name.contains(&0) || name.contains(&b'/')
    {
        return Err("EINVAL: expected one name component".into());
    }
    if name.len() > 4096 {
        return Err("ENAMETOOLONG: name limit exceeded".into());
    }
    Ok(CString::new(name).unwrap())
}
fn reopen(file: &File, flags: c_int) -> Result<File, String> {
    let path = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
    // SAFETY: path is NUL terminated; the retained descriptor cannot close while borrowed.
    opened(unsafe { openat(-100, path.as_ptr(), flags | 0o2000000 | 0o4000, 0) })
}
fn same_revision(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.mode() == b.mode()
        && a.len() == b.len()
        && a.nlink() == b.nlink()
        && a.uid() == b.uid()
        && a.gid() == b.gid()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
}
struct Inode {
    file: File,
    metadata: Metadata,
    revision: u64,
    references: u64,
    opens: u64,
}
struct Handle {
    ino: u64,
    file: File,
    access: FuseAccess,
}
struct Directory {
    ino: u64,
    file: File,
}
#[derive(Default)]
struct Session {
    next: u64,
    nodes: HashMap<u64, Inode>,
    identities: HashMap<(u64, u64), u64>,
    handles: HashMap<u64, Handle>,
    directories: HashMap<u64, Directory>,
    destruction: Option<Result<(), String>>,
}
impl Session {
    fn allocate(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    fn collect(&mut self, id: u64) -> Result<(), String> {
        if id != 1
            && self
                .nodes
                .get(&id)
                .is_some_and(|node| node.references == 0 && node.opens == 0)
        {
            let node = self.nodes.remove(&id).unwrap();
            self.identities
                .remove(&(node.metadata.dev(), node.metadata.ino()));
            close_file(node.file)?;
        }
        Ok(())
    }
}

/// An independently owned session over real host descriptors. Explicit destroy
/// closes handles and lookup pins; it never removes the backing host files.
pub struct RealFuse {
    scope: u64,
    closing: AtomicBool,
    session: Mutex<Session>,
}
impl RealFuse {
    pub fn open(root: impl AsRef<Path>, options: &FuseOptions<'_>) -> Result<Self, String> {
        options.check()?;
        let root = root.as_ref();
        if !root.is_absolute() || root.as_os_str().as_bytes().contains(&0) {
            return Err("EINVAL: root must be an absolute host path".into());
        }
        if root.as_os_str().len() > 4096 {
            return Err("ENAMETOOLONG: root path limit exceeded".into());
        }
        let name = CString::new(root.as_os_str().as_bytes()).unwrap();
        // SAFETY: root is NUL terminated. O_PATH pins metadata without opening a device.
        let file =
            opened(unsafe { openat(-100, name.as_ptr(), 0o10000000 | 0o200000 | 0o2000000, 0) })?;
        let metadata = file.metadata().map_err(error)?;
        options.check()?;
        let mut session = Session {
            next: 1,
            ..Default::default()
        };
        session
            .identities
            .insert((metadata.dev(), metadata.ino()), 1);
        session.nodes.insert(
            1,
            Inode {
                file,
                metadata,
                revision: 0,
                references: 0,
                opens: 0,
            },
        );
        Ok(Self {
            scope: next_fuse_scope(),
            closing: AtomicBool::new(false),
            session: Mutex::new(session),
        })
    }
    fn admit(&self) -> Result<MutexGuard<'_, Session>, String> {
        let state = self
            .session
            .lock()
            .map_err(|_| "EIO: filesystem lock poisoned")?;
        if self.closing.load(Ordering::Acquire) {
            return Err("EBADF: filesystem destroyed".into());
        }
        Ok(state)
    }
    fn node<'a>(&self, state: &'a Session, ino: FuseInode) -> Result<&'a Inode, String> {
        if ino.scope != self.scope {
            return Err("EBADF: foreign inode".into());
        }
        state
            .nodes
            .get(&ino.id)
            .ok_or_else(|| "EBADF: retired inode".into())
    }
    fn handle<'a>(
        &self,
        state: &'a Session,
        ino: FuseInode,
        fh: FuseFileHandle,
    ) -> Result<&'a Handle, String> {
        self.node(state, ino)?;
        if fh.scope != self.scope {
            return Err("EBADF: foreign file handle".into());
        }
        state
            .handles
            .get(&fh.id)
            .filter(|held| held.ino == ino.id)
            .ok_or_else(|| "EBADF: invalid file handle".into())
    }
    fn directory<'a>(
        &self,
        state: &'a Session,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
    ) -> Result<&'a Directory, String> {
        self.node(state, ino)?;
        if dh.scope != self.scope {
            return Err("EBADF: foreign directory handle".into());
        }
        state
            .directories
            .get(&dh.id)
            .filter(|held| held.ino == ino.id)
            .ok_or_else(|| "EBADF: invalid directory handle".into())
    }
    fn snapshot(
        &self,
        state: &mut Session,
        id: u64,
        metadata: Metadata,
    ) -> Result<FuseStat, String> {
        let node = state.nodes.get_mut(&id).unwrap();
        if !same_revision(&node.metadata, &metadata) {
            node.revision += 1;
        }
        node.metadata = metadata.clone();
        let mut stat = RealVfs::file_stat(metadata)?;
        stat.revision = Some(node.revision);
        Ok(FuseStat::new(self.scope, stat))
    }
    fn retain(&self, state: &mut Session, file: File) -> Result<FuseEntry, String> {
        let metadata = file.metadata().map_err(error)?;
        let identity = (metadata.dev(), metadata.ino());
        // Validate supported inode kinds before publishing a token.
        RealVfs::file_stat(metadata.clone())?;
        let id = if let Some(id) = state.identities.get(&identity).copied() {
            close_file(file)?;
            id
        } else {
            let id = state.allocate();
            state.identities.insert(identity, id);
            state.nodes.insert(
                id,
                Inode {
                    file,
                    metadata: metadata.clone(),
                    revision: 0,
                    references: 0,
                    opens: 0,
                },
            );
            id
        };
        let stat = self.snapshot(state, id, metadata)?;
        state.nodes.get_mut(&id).unwrap().references += 1;
        Ok(FuseEntry {
            ino: FuseInode {
                scope: self.scope,
                id,
            },
            stat,
            boundary: None,
        })
    }
}
impl FuseFileSystem for RealFuse {
    fn root(&self) -> FuseInode {
        FuseInode {
            scope: self.scope,
            id: 1,
        }
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move {
            self.closing.store(true, Ordering::Release);
            let mut state = self
                .session
                .lock()
                .map_err(|_| "EIO: filesystem lock poisoned")?;
            if let Some(result) = &state.destruction {
                return result.clone();
            }
            let mut result = Ok(());
            let files = state
                .handles
                .drain()
                .map(|(_, held)| held.file)
                .collect::<Vec<_>>();
            let directories = state
                .directories
                .drain()
                .map(|(_, held)| held.file)
                .collect::<Vec<_>>();
            let nodes = state
                .nodes
                .drain()
                .map(|(_, node)| node.file)
                .collect::<Vec<_>>();
            state.identities.clear();
            for file in files.into_iter().chain(directories).chain(nodes) {
                if let Err(error) = close_file(file) {
                    if result.is_ok() {
                        result = Err(error);
                    }
                }
            }
            state.destruction = Some(result.clone());
            result
        })
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut state = self.admit()?;
        options.check()?;
        let name = component(name)?;
        let parent = self.node(&state, parent)?;
        // SAFETY: parent descriptor is pinned while the session lock is held.
        let file = opened(unsafe {
            openat(
                parent.file.as_raw_fd(),
                name.as_ptr(),
                0o10000000 | 0o400000 | 0o2000000,
                0,
            )
        })?;
        options.check()?;
        self.retain(&mut state, file)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        let mut state = self.admit()?;
        let node = self.node(&state, ino)?;
        if count > node.references {
            return Err("EINVAL: excess lookup retirement".into());
        }
        state.nodes.get_mut(&ino.id).unwrap().references -= count;
        state.collect(ino.id)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut state = self.admit()?;
        options.check()?;
        let metadata = if let Some(fh) = fh {
            self.handle(&state, ino, fh)?.file.metadata()
        } else {
            self.node(&state, ino)?.file.metadata()
        }
        .map_err(error)?;
        options.check()?;
        self.snapshot(&mut state, ino.id, metadata)
    }
    fn access(&self, ino: FuseInode, mask: u32, options: &FuseOptions<'_>) -> Result<(), String> {
        let state = self.admit()?;
        options.check()?;
        if mask > 7 {
            return Err("EINVAL: invalid access mask".into());
        }
        let node = self.node(&state, ino)?;
        // SAFETY: faccessat2(439) accepts the pinned fd and an empty C string.
        // AT_EMPTY_PATH|AT_EACCESS|AT_SYMLINK_NOFOLLOW tests effective credentials.
        let result = unsafe {
            syscall(
                439,
                node.file.as_raw_fd(),
                c"".as_ptr(),
                mask as c_int,
                0x1000 | 0x200 | 0x100,
            )
        };
        options.check()?;
        if result < 0 {
            Err(error(std::io::Error::last_os_error()))
        } else {
            Ok(())
        }
    }
    fn open(
        &self,
        ino: FuseInode,
        open: &FuseOpenOptions,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileHandle, String> {
        let mut state = self.admit()?;
        options.check()?;
        if open.special.is_some() {
            return Err("ENOTSUP: special file open unavailable".into());
        }
        let node = self.node(&state, ino)?;
        let metadata = node.file.metadata().map_err(error)?;
        if !metadata.is_file() {
            return Err(if metadata.is_dir() {
                "EISDIR: cannot open directory as file"
            } else if metadata.is_symlink() {
                "ELOOP: unfollowed symlink"
            } else {
                "ENOTSUP: special file open unavailable"
            }
            .into());
        }
        let flags = match open.access {
            FuseAccess::Read => 0,
            FuseAccess::Write => 1,
            FuseAccess::ReadWrite => 2,
        };
        let file = reopen(&node.file, flags)?;
        options.check()?;
        let id = state.allocate();
        state.handles.insert(
            id,
            Handle {
                ino: ino.id,
                file,
                access: open.access,
            },
        );
        state.nodes.get_mut(&ino.id).unwrap().opens += 1;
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
        let state = self.admit()?;
        options.check()?;
        self.handle(&state, ino, fh)?;
        Ok(FuseFileInfo {
            seekable: true,
            append_position: true,
            whole_file: false,
        })
    }
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        let state = self.admit()?;
        options.check()?;
        let held = self.handle(&state, ino, fh)?;
        let end = (&held.file).seek(SeekFrom::End(0)).map_err(error)?;
        options.check()?;
        Ok(end)
    }
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        let state = self.admit()?;
        options.check()?;
        self.handle(&state, ino, fh)?;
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
        let state = self.admit()?;
        let held = self.handle(&state, ino, fh)?;
        if !held.access.readable() {
            return Err("EBADF: file is not readable".into());
        }
        validate_offset(offset)?;
        options.check()?;
        let mut bytes = vec![0; size.min(65536)];
        let count = held.file.read_at(&mut bytes, offset).map_err(error)?;
        options.check()?;
        bytes.truncate(count);
        Ok(bytes)
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<usize, String> {
        let state = self.admit()?;
        let held = self.handle(&state, ino, fh)?;
        if !held.access.writable() {
            return Err("EBADF: file is not writable".into());
        }
        validate_offset(offset)?;
        options.check()?;
        held.file
            .write_at(&bytes[..bytes.len().min(65536)], offset)
            .map_err(error)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let state = self.admit()?;
        let held = self.handle(&state, ino, fh)?;
        if !held.access.writable() {
            return Err("EBADF: file is not writable".into());
        }
        options.check()?;
        let vector = IoVec {
            base: bytes.as_ptr().cast(),
            len: bytes.len().min(65536),
        };
        // SAFETY: one valid borrowed buffer; RWF_APPEND makes placement atomic.
        // Offset -1 advances this open description, giving this append's receipt.
        let count = unsafe { pwritev2(held.file.as_raw_fd(), &vector, 1, -1, 0x10) };
        if count < 0 {
            return Err(error(std::io::Error::last_os_error()));
        }
        let position = (&held.file).stream_position().ok();
        Ok(FuseAppendResult {
            count: count as usize,
            position,
        })
    }
    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let state = self.admit()?;
        options.check()?;
        self.handle(&state, ino, fh)?;
        Ok(())
    }
    fn supports_fsync(&self) -> bool {
        true
    }
    fn fsync(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let state = self.admit()?;
        options.check()?;
        let held = self.handle(&state, ino, fh)?;
        let result = if data_only {
            held.file.sync_data()
        } else {
            held.file.sync_all()
        };
        result.map_err(error)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle) -> Result<(), String> {
        let mut state = self.admit()?;
        self.handle(&state, ino, fh)?;
        let held = state.handles.remove(&fh.id).unwrap();
        state.nodes.get_mut(&ino.id).unwrap().opens -= 1;
        let result = close_file(held.file);
        let cleanup = state.collect(ino.id);
        result.and(cleanup)
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let state = self.admit()?;
        options.check()?;
        let node = self.node(&state, ino)?;
        let mut bytes = vec![0u8; 65536];
        // SAFETY: the fd is pinned and the writable buffer has the declared length.
        let size = unsafe {
            readlinkat(
                node.file.as_raw_fd(),
                c"".as_ptr(),
                bytes.as_mut_ptr().cast(),
                bytes.len(),
            )
        };
        options.check()?;
        if size < 0 {
            return Err(error(std::io::Error::last_os_error()));
        }
        if size as usize == bytes.len() {
            return Err("ENAMETOOLONG: symlink target limit exceeded".into());
        }
        bytes.truncate(size as usize);
        Ok(bytes)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        let mut state = self.admit()?;
        options.check()?;
        let node = self.node(&state, ino)?;
        let file = reopen(&node.file, 0o200000)?;
        options.check()?;
        let id = state.allocate();
        state
            .directories
            .insert(id, Directory { ino: ino.id, file });
        state.nodes.get_mut(&ino.id).unwrap().opens += 1;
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
        let state = self.admit()?;
        options.check()?;
        let held = self.directory(&state, ino, dh)?;
        let max_entries = max_entries.min(256);
        if max_entries == 0 {
            return Ok(FuseDirectoryPage {
                entries: Vec::new(),
                eof: false,
            });
        }
        (&held.file).seek(SeekFrom::Start(offset)).map_err(error)?;
        let mut entries = Vec::new();
        let mut buffer = [0u8; 32768];
        loop {
            options.check()?;
            // SAFETY: getdents64 fills this writable buffer with Linux dirent64 records.
            let count = unsafe {
                getdents64(
                    held.file.as_raw_fd(),
                    buffer.as_mut_ptr().cast(),
                    buffer.len(),
                )
            };
            if count < 0 {
                return Err(error(std::io::Error::last_os_error()));
            }
            if count == 0 {
                options.check()?;
                return Ok(FuseDirectoryPage { entries, eof: true });
            }
            let mut start = 0usize;
            while start < count as usize {
                let remaining = &buffer[start..count as usize];
                if remaining.len() < 20 {
                    return Err("EIO: invalid native directory record".into());
                }
                let length = u16::from_ne_bytes(remaining[16..18].try_into().unwrap()) as usize;
                if length < 20 || length > remaining.len() {
                    return Err("EIO: invalid native directory length".into());
                }
                let record = &remaining[..length];
                let end = record[19..]
                    .iter()
                    .position(|byte| *byte == 0)
                    .ok_or("EIO: unterminated directory name")?;
                let name = &record[19..19 + end];
                let cookie = u64::from_ne_bytes(record[8..16].try_into().unwrap());
                start += length;
                if name == b"." || name == b".." {
                    continue;
                }
                let component = component(name)?;
                let kind = match record[18] {
                    0 => {
                        // Some filesystems do not supply d_type. Observe the
                        // child relative to the retained directory without
                        // following a link; a vanished entry invalidates the page.
                        let child = opened(unsafe {
                            openat(
                                held.file.as_raw_fd(),
                                component.as_ptr(),
                                0o10000000 | 0o400000 | 0o2000000,
                                0,
                            )
                        })
                        .map_err(|error| {
                            if error.starts_with("ENOENT:") {
                                "EAGAIN: directory entry vanished".into()
                            } else {
                                error
                            }
                        })?;
                        let metadata = child.metadata().map_err(error);
                        let closing = close_file(child);
                        let stat = RealVfs::file_stat(metadata?)?;
                        closing?;
                        stat.kind
                    }
                    4 => VfsEntryKind::Directory,
                    8 => VfsEntryKind::File,
                    10 => VfsEntryKind::Symlink,
                    _ => return Err("ENOTSUP: unsupported directory entry kind".into()),
                };
                entries.push(FuseDirectoryEntry {
                    name: name.to_vec(),
                    kind,
                    cookie,
                });
                if entries.len() == max_entries {
                    options.check()?;
                    return Ok(FuseDirectoryPage {
                        entries,
                        eof: false,
                    });
                }
            }
        }
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        let mut state = self.admit()?;
        self.directory(&state, ino, dh)?;
        let held = state.directories.remove(&dh.id).unwrap();
        state.nodes.get_mut(&ino.id).unwrap().opens -= 1;
        let result = close_file(held.file);
        let cleanup = state.collect(ino.id);
        result.and(cleanup)
    }
}
