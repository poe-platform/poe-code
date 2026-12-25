//! Linux retained-inode provider. Only initial root admission uses a host path.
//! Child lookup is openat(O_PATH|O_NOFOLLOW); subsequent opens use the trusted
//! procfs descriptor link, including after unlink or namespace replacement.
use super::file_stat;
use crate::vfs::VfsEntryKind;
use crate::vfs::fuse::*;
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_int, c_long, c_ulong, c_void};
use std::fs::{File, Metadata};
use std::io::{Seek, SeekFrom};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileExt, MetadataExt};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

// Linux uses architecture-specific values for these two open flags.
#[cfg(target_arch = "x86_64")]
const O_DIRECTORY: c_int = 0o200000;
#[cfg(target_arch = "aarch64")]
const O_DIRECTORY: c_int = 0o40000;
#[cfg(target_arch = "x86_64")]
const O_NOFOLLOW: c_int = 0o400000;
#[cfg(target_arch = "aarch64")]
const O_NOFOLLOW: c_int = 0o100000;

const O_NOATIME: c_int = 0o1000000;

// These kernel entry points are not exported by every Linux libc.
#[cfg(target_arch = "x86_64")]
const SYS_RENAMEAT2: c_long = 316;
#[cfg(target_arch = "aarch64")]
const SYS_RENAMEAT2: c_long = 276;
#[cfg(target_arch = "x86_64")]
const SYS_GETDENTS64: c_long = 217;
#[cfg(target_arch = "aarch64")]
const SYS_GETDENTS64: c_long = 61;

unsafe extern "C" {
    fn openat(fd: c_int, name: *const c_char, flags: c_int, ...) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn fcntl(fd: c_int, command: c_int, ...) -> c_int;
    fn mkdirat(fd: c_int, name: *const c_char, mode: u32) -> c_int;
    fn unlinkat(fd: c_int, name: *const c_char, flags: c_int) -> c_int;
    fn linkat(
        from: c_int,
        name: *const c_char,
        to: c_int,
        new_name: *const c_char,
        flags: c_int,
    ) -> c_int;
    fn symlinkat(target: *const c_char, fd: c_int, name: *const c_char) -> c_int;
    fn chmod(path: *const c_char, mode: u32) -> c_int;
    fn fchownat(fd: c_int, path: *const c_char, uid: u32, gid: u32, flags: c_int) -> c_int;
    fn utimensat(fd: c_int, path: *const c_char, times: *const Timespec, flags: c_int) -> c_int;
    fn readlinkat(fd: c_int, name: *const c_char, buf: *mut c_char, size: usize) -> isize;
    fn syscall(number: c_long, ...) -> c_long;
    fn pwritev2(fd: c_int, vector: *const IoVec, count: c_int, offset: i64, flags: c_int) -> isize;
    fn ioctl(fd: c_int, request: c_ulong, ...) -> c_int;
}
#[repr(C)]
struct IoVec {
    base: *const c_void,
    len: usize,
}

#[repr(C)]
struct Timespec {
    seconds: i64,
    nanoseconds: i64,
}

fn mutation(options: &FuseMutationOptions<'_>) -> Result<(), String> {
    options.operation.check()?;
    if !options.entries.is_empty() || !options.ancestors.is_empty() || !options.observations.is_empty() {
        return Err("ENOTSUP: real filesystem cannot atomically guard namespace bindings".into());
    }
    Ok(())
}
fn status(result: c_int, options: &FuseOptions<'_>) -> Result<(), String> {
    if result < 0 {
        let failure = error(std::io::Error::last_os_error());
        Err(options.check().err().unwrap_or(failure))
    } else {
        Ok(())
    }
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
        Some(25) | Some(38) | Some(95) => "ENOTSUP",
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
fn procfs_failure(failure: String) -> String {
    if failure.starts_with("ENOENT:") || failure.starts_with("ENOTDIR:") {
        "ENOTSUP: retained inode procfs access unavailable".into()
    } else {
        failure
    }
}
fn reopen(file: &File, flags: c_int) -> Result<File, String> {
    let before = file.metadata().map_err(error)?;
    // O_PATH retains metadata; O_DIRECTORY acquires a directory cursor. Every
    // data reopen must reject special inodes before the host driver's open runs.
    if flags & (0o10000000 | O_DIRECTORY) == 0 && !before.is_file() {
        return Err(if before.is_dir() {
            "EISDIR: cannot open directory as file"
        } else if before.is_symlink() {
            "ELOOP: unfollowed symlink"
        } else {
            "ENOTSUP: special file open unavailable"
        }
        .into());
    }
    let path = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
    // SAFETY: path is NUL terminated; the retained descriptor cannot close while borrowed.
    let opened = opened(unsafe { openat(-100, path.as_ptr(), flags | 0o2000000 | 0o4000, 0) })
        .map_err(procfs_failure)?;
    let after = opened.metadata().map_err(error)?;
    if before.dev() != after.dev()
        || before.ino() != after.ino()
        || before.mode() & 0o170000 != after.mode() & 0o170000
    {
        return Err("EIO: reopened inode identity changed".into());
    }
    Ok(opened)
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
struct Restore {
    ino: u64,
    original: u32,
    mode: u32,
    result: Arc<Mutex<Option<Result<(), String>>>>,
}
struct RealModeRestore {
    session: Arc<Mutex<Session>>,
    id: u64,
    result: Arc<Mutex<Option<Result<(), String>>>>,
}
impl std::fmt::Debug for RealModeRestore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RealModeRestore").finish_non_exhaustive()
    }
}
impl FuseModeRestore for RealModeRestore {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move {
            let mut state = self
                .session
                .lock()
                .map_err(|_| "EIO: filesystem lock poisoned")?;
            state.restore(self.id);
            self.result
                .lock()
                .map_err(|_| "EIO: mode restoration lock poisoned")?
                .as_ref()
                .expect("registered restoration settled")
                .clone()
        })
    }
}
#[derive(Default)]
struct Session {
    next: u64,
    nodes: HashMap<u64, Inode>,
    identities: HashMap<(u64, u64), u64>,
    handles: HashMap<u64, Handle>,
    directories: HashMap<u64, Directory>,
    destruction: Option<Result<(), String>>,
    restores: std::collections::BTreeMap<u64, Restore>,
}
impl Session {
    fn restore(&mut self, id: u64) -> Option<Result<(), String>> {
        let restore = self.restores.remove(&id)?;
        let result = (|| {
            let node = self
                .nodes
                .get(&restore.ino)
                .filter(|node| node.references > 0)
                .ok_or("EBADF: retired restoration inode")?;
            let file = &node.file;
            if file.metadata().map_err(error)?.mode() != restore.original {
                return Err("EAGAIN: directory mode changed before restoration".into());
            }
            let path = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
            status(
                unsafe { chmod(path.as_ptr(), restore.mode) },
                &Default::default(),
            )
            .map_err(procfs_failure)
        })();
        if let Some(node) = self.nodes.get_mut(&restore.ino) {
            node.references = node.references.saturating_sub(1);
        }
        let cleanup = self.collect(restore.ino);
        let result = result.and(cleanup);
        *restore.result.lock().unwrap() = Some(result.clone());
        Some(result)
    }
    fn allocate(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    fn content_changed(&mut self, id: u64) {
        let revision = self.allocate();
        self.nodes.get_mut(&id).unwrap().revision = revision;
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
/// Revisions track committed session mutations and observed native metadata.
/// External writes can evade observation when timestamps collide: these are not
/// OS-wide content versions. Guarded getattr rejects unchanged observations with
/// ENOTSUP rather than certifying exact content equality.
pub struct RealFuse {
    scope: u64,
    closing: AtomicBool,
    session: Arc<Mutex<Session>>,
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
        let file = opened(unsafe {
            openat(-100, name.as_ptr(), 0o10000000 | O_DIRECTORY | 0o2000000, 0)
        })?;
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
            session: Arc::new(Mutex::new(session)),
        })
    }
    /// Reject foreign comparison receipts before a composing provider acquires
    /// a producer. This checks only provenance, never the current revision.
    pub fn owns_revision(&self, revision: &FuseRevision) -> bool {
        revision.scope == self.scope
    }

    /// Acquire one reference for a composing provider across its callbacks.
    /// This does not open file contents or require directory read permission.
    /// The owner must pair it with `forget(ino, 1)`.
    pub fn retain_inode(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<(), String> {
        let mut state = self.admit()?;
        options.check()?;
        self.node(&state, ino)?;
        let node = state.nodes.get_mut(&ino.id).unwrap();
        node.references = node.references.checked_add(1)
            .ok_or("EMFILE: inode reference count exhausted")?;
        Ok(())
    }

    /// Reflink whole-file contents between retained regular-file handles in this
    /// session, preserving the destination inode, hardlinks and open handles.
    /// Uses one Linux FICLONE; unsupported operations have no copy/write fallback.
    /// Shrinking is ENOTSUP: FICLONE can leave trailing destination bytes intact.
    /// The caller must serialize changes to both files, including their sizes,
    /// and own transactions, guards, quota and history. This does not provide
    /// generic guarded/atomic publication or durability. Cancellation is checked
    /// before the ioctl; a successful clone is never reported as cancelled.
    pub fn clone_file<'a>(
        &'a self,
        source: FuseInode,
        source_fh: FuseFileHandle,
        destination: FuseInode,
        destination_fh: FuseFileHandle,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let mut state = self.admit()?;
            options.check()?;
            let source = self.handle(&state, source, source_fh)?;
            let destination = self.handle(&state, destination, destination_fh)?;
            if !source.access.readable() {
                return Err("EBADF: source file is not readable".into());
            }
            if !destination.access.writable() {
                return Err("EBADF: destination file is not writable".into());
            }
            let source_stat = source.file.metadata().map_err(error)?;
            let destination_stat = destination.file.metadata().map_err(error)?;
            if !source_stat.is_file() || !destination_stat.is_file() {
                return Err("ENOTSUP: clone requires regular files".into());
            }
            if source_stat.dev() != destination_stat.dev() {
                return Err("EXDEV: clone requires the same filesystem".into());
            }
            if source_stat.ino() == destination_stat.ino() {
                return Err("EINVAL: cannot clone a file onto itself".into());
            }
            if source_stat.len() < destination_stat.len() {
                return Err("ENOTSUP: clone cannot shrink the destination".into());
            }
            options.check()?;
            // SAFETY: the session lock pins both descriptors for this FICLONE.
            // No truncation or writes precede the single whole-file ioctl.
            let destination_id = destination.ino;
            status(
                unsafe {
                    ioctl(
                        destination.file.as_raw_fd(),
                        0x40049409,
                        source.file.as_raw_fd(),
                    )
                },
                options,
            )?;
            if source_stat.len() > 0 {
                state.content_changed(destination_id);
            }
            Ok(())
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
        let revision = if !same_revision(&state.nodes[&id].metadata, &metadata) {
            state.allocate()
        } else {
            state.nodes[&id].revision
        };
        let node = state.nodes.get_mut(&id).unwrap();
        node.revision = revision;
        node.metadata = metadata.clone();
        let mut metadata_stat = file_stat(metadata.clone())?;
        metadata_stat.revision = Some(node.revision);
        let mut stat = FuseStat::new(self.scope, metadata_stat);
        if matches!(metadata.mode() & 0o170000, 0o020000 | 0o060000) {
            // Linux dev_t splits both components across high and low bits.
            let dev = metadata.rdev();
            stat.rdev_major = Some(((dev >> 8) & 0xfff) | ((dev >> 32) & 0xffff_f000));
            stat.rdev_minor = Some((dev & 0xff) | ((dev >> 12) & 0xffff_ff00));
        }
        stat.anonymous_files = stat.metadata.kind == VfsEntryKind::Directory;
        stat.permissions = true;
        let nanoseconds =
            |seconds: i64, nanos: i64| i128::from(seconds) * 1_000_000_000 + i128::from(nanos);
        stat.atime_ns = Some(nanoseconds(metadata.atime(), metadata.atime_nsec()));
        stat.mtime_ns = Some(nanoseconds(metadata.mtime(), metadata.mtime_nsec()));
        stat.ctime_ns = Some(nanoseconds(metadata.ctime(), metadata.ctime_nsec()));
        stat.birthtime_ns = metadata.created().ok().map(|time| {
            time.duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos() as i128)
                .unwrap_or_else(|error| -(error.duration().as_nanos() as i128))
        });
        Ok(stat)
    }
    fn acquired_file(
        &self,
        state: &mut Session,
        file: File,
        access: FuseAccess,
        creation: FuseCreation,
    ) -> Result<FuseCreatedEntry, String> {
        let entry = self.retain(state, reopen(&file, 0o10000000)?)?;
        let id = state.allocate();
        state.handles.insert(
            id,
            Handle {
                ino: entry.ino.id,
                file,
                access,
            },
        );
        state.nodes.get_mut(&entry.ino.id).unwrap().opens += 1;
        Ok(FuseCreatedEntry {
            entry,
            fh: FuseFileHandle {
                scope: self.scope,
                id,
            },
            creation,
            cleanup: None,
        })
    }
    fn retain(&self, state: &mut Session, file: File) -> Result<FuseEntry, String> {
        let metadata = file.metadata().map_err(error)?;
        let identity = (metadata.dev(), metadata.ino());
        // Validate supported inode kinds before publishing a token.
        file_stat(metadata.clone())?;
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
                    revision: id,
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
    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        let state = self.admit()?;
        options.check()?;
        let node = self.node(&state, ino)?;
        Ok(Some(FuseStorageIdentity(StorageIdentity::Native(node.metadata.dev(), node.metadata.ino()))))
    }

    fn root(&self) -> FuseInode {
        FuseInode {
            scope: self.scope,
            id: 1,
        }
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.closing.store(true, Ordering::Release);
        Box::pin(async move {
            let mut state = self
                .session
                .lock()
                .map_err(|_| "EIO: filesystem lock poisoned")?;
            if let Some(result) = &state.destruction {
                return result.clone();
            }
            let mut result = Ok(());
            while let Some(id) = state.restores.keys().next().copied() {
                if let Some(Err(error)) = state.restore(id) {
                    if result.is_ok() {
                        result = Err(error);
                    }
                }
            }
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
                0o10000000 | O_NOFOLLOW | 0o2000000,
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
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let state = self.admit()?;
        options.check()?;
        let node = self.node(&state, ino)?;
        let observe = |file: &File| -> Result<std::path::PathBuf, String> {
            let metadata = file.metadata().map_err(error)?;
            if !metadata.is_dir() {
                return Err("ENOTDIR: expected a directory".into());
            }
            if metadata.nlink() == 0 {
                return Err("ENOENT: detached directory".into());
            }
            let path = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
                .map_err(|e| procfs_failure(error(e)))?;
            // The kernel appends a marker for unlinked inodes. Check the inode
            // itself instead: a live directory may have that exact suffix.
            if file.metadata().map_err(error)?.nlink() == 0 {
                return Err("ENOENT: detached directory".into());
            }
            if !path.is_absolute() {
                return Err("EIO: directory path is not absolute".into());
            }
            Ok(path)
        };
        let root = observe(&state.nodes[&1].file)?;
        let path = observe(&node.file)?;
        let relative = path
            .strip_prefix(root)
            .map_err(|_| "ENOENT: directory is outside the retained root")?;
        let mut result = vec![b'/'];
        result.extend_from_slice(relative.as_os_str().as_bytes());
        options.check()?;
        Ok(result)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &crate::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut state = self.admit()?;
        options.operation.check()?;
        let metadata = if let Some(fh) = fh {
            self.handle(&state, ino, fh)?.file.metadata()
        } else {
            self.node(&state, ino)?.file.metadata()
        }
        .map_err(error)?;
        options.operation.check()?;
        let stat = self.snapshot(&mut state, ino.id, metadata)?;
        if let Some(expected) = &options.expected {
            let current = stat.revision.as_ref().ok_or("ENOTSUP: retained revision unavailable")?;
            if current != expected { return Err("EAGAIN: retained revision changed".into()); }
            return Err("ENOTSUP: native filesystem cannot compare exact revisions".into());
        }
        Ok(stat)
    }
    fn access(&self, ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String> {
        let state = self.admit()?;
        options.operation.check()?;
        if mask > 7 || options.append_bytes.is_some() && mask & 2 == 0 {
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
        options.operation.check()?;
        if result < 0 {
            Err(error(std::io::Error::last_os_error()))
        } else {
            Ok(())
        }
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let mut state = self.admit()?;
            mutation(options)?;
            if open.special.is_some() {
                return Err("ENOTSUP: special file open unavailable".into());
            }
            let node = self.node(&state, ino)?;
            let flags = match open.access {
                FuseAccess::Read => 0,
                FuseAccess::Write => 1,
                FuseAccess::ReadWrite => 2,
            };
            let file = reopen(&node.file, flags)?;
            options.operation.check()?;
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
        })
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let mut state = self.admit()?;
            let name = component(name)?;
            let directory = self.node(&state, parent)?.file.as_raw_fd();
            mutation(&options.mutation)?;
            if options.own_cleanup || !matches!(options.expected, FuseExpected::Any) {
                return Err("ENOTSUP: guarded or owned real creation unavailable".into());
            }
            if options.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid creation mode".into());
            }
            let access = match options.access {
                FuseAccess::Read => 0,
                FuseAccess::Write => 1,
                FuseAccess::ReadWrite => 2,
            };
            // SAFETY: both C strings/descriptors are borrowed for this syscall.
            let opening = opened(unsafe {
                openat(
                    directory,
                    name.as_ptr(),
                    access | 0o100 | 0o200 | O_NOFOLLOW | 0o2000000,
                    options.mode.unwrap_or(0o666),
                )
            });
            let (file, creation) = match opening {
                Ok(file) => (file, FuseCreation::Created),
                Err(failure)
                    if failure.starts_with("EEXIST:")
                        && matches!(
                            options.flag,
                            FuseCreateFlag::Write | FuseCreateFlag::Append
                        ) =>
                {
                    let pinned = opened(unsafe {
                        openat(
                            directory,
                            name.as_ptr(),
                            0o10000000 | O_NOFOLLOW | 0o2000000,
                            0,
                        )
                    })?;
                    let metadata = pinned.metadata().map_err(error)?;
                    if !metadata.is_file() {
                        return Err(if metadata.is_symlink() {
                            "ELOOP: create target is a symlink"
                        } else {
                            "EISDIR: create target is not a regular file"
                        }
                        .into());
                    }
                    let file = reopen(&pinned, access)?;
                    close_file(pinned)?;
                    let creation = if options.flag == FuseCreateFlag::Write {
                        let writable = if options.access == FuseAccess::Read {
                            Some(reopen(&file, 1)?)
                        } else {
                            None
                        };
                        let resized = writable.as_ref().unwrap_or(&file).set_len(0).map_err(error);
                        if resized.is_ok() && metadata.len() > 0 {
                            if let Some(id) = state
                                .identities
                                .get(&(metadata.dev(), metadata.ino()))
                                .copied()
                            {
                                state.content_changed(id);
                            }
                        }
                        let closed = writable.map(close_file).transpose();
                        resized?;
                        closed?;
                        FuseCreation::Truncated
                    } else {
                        FuseCreation::Opened
                    };
                    (file, creation)
                }
                Err(error) => {
                    return Err(options.mutation.operation.check().err().unwrap_or(error));
                }
            };
            self.acquired_file(&mut state, file, options.access, creation)
        })
    }
    fn create_anonymous<'a>(
        &'a self,
        parent: FuseInode,
        mode: u32,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let mut state = self.admit()?;
            options.check()?;
            let directory = self.node(&state, parent)?.file.as_raw_fd();
            if mode > 0o7777 {
                return Err("EINVAL: invalid anonymous file mode".into());
            }
            // SAFETY: O_TMPFILE acquires a nameless inode in this retained directory.
            let file = opened(unsafe {
                openat(
                    directory,
                    c".".as_ptr(),
                    0o20000000 | O_DIRECTORY | 0o2000000 | 2,
                    mode,
                )
            })
            .map_err(|error| {
                if error.starts_with("EISDIR:") || error.starts_with("ENOENT:") {
                    "ENOTSUP: anonymous files unavailable".into()
                } else {
                    error
                }
            })?;
            self.acquired_file(
                &mut state,
                file,
                FuseAccess::ReadWrite,
                FuseCreation::Created,
            )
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
            let mut state = self.admit()?;
            let name = component(name)?;
            let directory = self.node(&state, parent)?.file.as_raw_fd();
            mutation(&options.mutation)?;
            if options.own_cleanup || matches!(options.expected, FuseExpected::Revision(_)) {
                return Err("ENOTSUP: owned or guarded real mkdir unavailable".into());
            }
            if mode > 0o7777 || options.restore_mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid directory mode".into());
            }
            status(
                unsafe { mkdirat(directory, name.as_ptr(), mode) },
                &options.mutation.operation,
            )?;
            let file = opened(unsafe {
                openat(
                    directory,
                    name.as_ptr(),
                    0o10000000 | O_DIRECTORY | O_NOFOLLOW | 0o2000000,
                    0,
                )
            })?;
            let entry = self.retain(&mut state, file)?;
            let mode_restore = options.restore_mode.map(|mode| {
                let id = state.allocate();
                let result = Arc::new(Mutex::new(None));
                state.nodes.get_mut(&entry.ino.id).unwrap().references += 1;
                state.restores.insert(
                    id,
                    Restore {
                        ino: entry.ino.id,
                        original: entry.stat.metadata.mode,
                        mode,
                        result: result.clone(),
                    },
                );
                Arc::new(RealModeRestore {
                    session: self.session.clone(),
                    id,
                    result,
                }) as Arc<dyn FuseModeRestore>
            });
            Ok(FuseDirectoryCreation {
                entry,
                cleanup: None,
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
        Box::pin(async move {
            let state = self.admit()?;
            let name = component(name)?;
            let parent = self.node(&state, parent)?;
            mutation(&options.mutation)?;
            if options.expected.is_some() || options.return_receipt {
                return Err("ENOTSUP: guarded real removal unavailable".into());
            }
            status(
                unsafe { unlinkat(parent.file.as_raw_fd(), name.as_ptr(), 0) },
                &options.mutation.operation,
            )?;
            Ok(None)
        })
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            let state = self.admit()?;
            let name = component(name)?;
            let parent = self.node(&state, parent)?;
            mutation(&options.mutation)?;
            if options.expected.is_some() || options.return_receipt {
                return Err("ENOTSUP: guarded real removal unavailable".into());
            }
            status(
                unsafe { unlinkat(parent.file.as_raw_fd(), name.as_ptr(), 0x200) },
                &options.mutation.operation,
            )?;
            Ok(None)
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
            let state = self.admit()?;
            let name = component(name)?;
            let new_name = component(new_name)?;
            let from = self.node(&state, parent)?;
            let to = self.node(&state, destination)?;
            mutation(&options.mutation)?;
            status(
                unsafe {
                    syscall(
                        SYS_RENAMEAT2,
                        from.file.as_raw_fd(),
                        name.as_ptr(),
                        to.file.as_raw_fd(),
                        new_name.as_ptr(),
                        u32::from(options.no_replace),
                    ) as c_int
                },
                &options.mutation.operation,
            )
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
        component(source_name)?;
        component(target_name)?;
        let state = self.admit()?;
        let source = self.node(&state, source_parent)?;
        let target = self.node(&state, target_parent)?;
        if !source.metadata.is_dir() || !target.metadata.is_dir() {
            return Err("ENOTDIR: hard link parent is not a directory".into());
        }
        if source.metadata.dev() != target.metadata.dev() {
            return Err("EXDEV: hard link crosses devices".into());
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
            let mut state = self.admit()?;
            let name = component(name)?;
            let node = self.node(&state, ino)?;
            let path = CString::new(format!("/proc/self/fd/{}", node.file.as_raw_fd())).unwrap();
            let parent = self.node(&state, parent)?;
            mutation(&options.mutation)?;
            if options.backup.is_some() || matches!(options.expected, FuseExpected::Revision(_)) {
                return Err("ENOTSUP: guarded real link unavailable".into());
            }
            status(
                unsafe {
                    linkat(
                        -100,
                        path.as_ptr(),
                        parent.file.as_raw_fd(),
                        name.as_ptr(),
                        0x400,
                    )
                },
                &options.mutation.operation,
            )?;
            let metadata = state.nodes[&ino.id].file.metadata().map_err(error)?;
            let stat = self.snapshot(&mut state, ino.id, metadata)?;
            state.nodes.get_mut(&ino.id).unwrap().references += 1;
            Ok(FuseEntry {
                ino,
                stat,
                boundary: None,
            })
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
            let mut state = self.admit()?;
            let name = component(name)?;
            let directory = self.node(&state, parent)?.file.as_raw_fd();
            mutation(options)?;
            if target.is_empty() || target.contains(&0) {
                return Err("EINVAL: invalid symlink target".into());
            }
            if target.len() > 65536 {
                return Err("ENAMETOOLONG: symlink target limit exceeded".into());
            }
            let target = CString::new(target).unwrap();
            status(
                unsafe { symlinkat(target.as_ptr(), directory, name.as_ptr()) },
                &options.operation,
            )?;
            let file = opened(unsafe {
                openat(
                    directory,
                    name.as_ptr(),
                    0o10000000 | O_NOFOLLOW | 0o2000000,
                    0,
                )
            })?;
            self.retain(&mut state, file)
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
            let mut state = self.admit()?;
            mutation(&options.mutation)?;
            if options.expected.is_some() {
                return Err("ENOTSUP: guarded real setattr unavailable".into());
            }
            let node = self.node(&state, ino)?;
            let held = fh.map(|fh| self.handle(&state, ino, fh)).transpose()?;
            if changes.mode.is_some_and(|mode| mode > 0o7777)
                || changes.uid == Some(u32::MAX)
                || changes.gid == Some(u32::MAX)
            {
                return Err("EINVAL: invalid attributes".into());
            }
            if let Some(size) = changes.size {
                validate_offset(size)?;
                if held.is_some_and(|held| !held.access.writable()) {
                    return Err("EBADF: file is not writable".into());
                }
            }
            let mut stamps = [
                Timespec {
                    seconds: 0,
                    nanoseconds: 0x3ffffffe,
                },
                Timespec {
                    seconds: 0,
                    nanoseconds: 0x3ffffffe,
                },
            ];
            for (stamp, time) in stamps.iter_mut().zip([changes.atime_ns, changes.mtime_ns]) {
                if let Some(time) = time {
                    let time = i64::try_from(time)
                        .map_err(|_| "EINVAL: timestamp exceeds signed nanoseconds")?;
                    stamp.seconds = time.div_euclid(1_000_000_000);
                    stamp.nanoseconds = time.rem_euclid(1_000_000_000);
                }
            }
            let opened = if held.is_none() && changes.size.is_some() {
                Some(reopen(&node.file, 1)?)
            } else {
                None
            };
            let file = held
                .map(|held| &held.file)
                .or(opened.as_ref())
                .unwrap_or(&node.file);
            let metadata = file.metadata().map_err(error)?;
            if changes.mode.is_some() && metadata.is_symlink() {
                return Err("ENOTSUP: symlink modes unavailable".into());
            }
            let path = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
            let mut resized = false;
            let changing = (|| {
                if let Some(size) = changes.size {
                    file.set_len(size).map_err(error)?;
                    resized = size != metadata.len();
                }
                if let Some(mode) = changes.mode {
                    status(
                        unsafe { chmod(path.as_ptr(), mode) },
                        &options.mutation.operation,
                    )
                    .map_err(procfs_failure)?;
                }
                if changes.uid.is_some() || changes.gid.is_some() {
                    status(
                        unsafe {
                            fchownat(
                                file.as_raw_fd(),
                                c"".as_ptr(),
                                changes.uid.unwrap_or(u32::MAX),
                                changes.gid.unwrap_or(u32::MAX),
                                0x1000 | 0x100,
                            )
                        },
                        &options.mutation.operation,
                    )?;
                }
                if changes.atime_ns.is_some() || changes.mtime_ns.is_some() {
                    let mut result = unsafe {
                        utimensat(
                            file.as_raw_fd(),
                            c"".as_ptr(),
                            stamps.as_ptr(),
                            0x1000 | 0x100,
                        )
                    };
                    if result < 0 && std::io::Error::last_os_error().raw_os_error() == Some(22) {
                        if metadata.is_symlink() {
                            return Err("ENOTSUP: retained symlink timestamps unavailable".into());
                        }
                        result = unsafe { utimensat(-100, path.as_ptr(), stamps.as_ptr(), 0) };
                        status(result, &options.mutation.operation).map_err(procfs_failure)?;
                    } else {
                        status(result, &options.mutation.operation)?;
                    }
                }
                file.metadata().map_err(error)
            })();
            let closing = opened.map(close_file).transpose();
            if resized {
                state.content_changed(ino.id);
            }
            let metadata = changing?;
            closing?;
            self.snapshot(&mut state, ino.id, metadata)
        })
    }
    fn set_noatime(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        let state = self.admit()?;
        options.check()?;
        let held = self.handle(&state, ino, fh)?;
        let fd = held.file.as_raw_fd();
        // F_GETFL/F_SETFL operate on the retained descriptor without reopening
        // a pathname or changing the file's timestamps.
        let flags = unsafe { fcntl(fd, 3) };
        status(flags, options)?;
        status(unsafe { fcntl(fd, 4, flags | O_NOATIME) }, options)?;
        options.check()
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
            publication: None,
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
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        let mut state = self.admit()?;
        let held = self.handle(&state, ino, fh)?;
        if !held.access.writable() {
            return Err("EBADF: file is not writable".into());
        }
        validate_offset(offset)?;
        mutation(options)?;
        let count = held
            .file
            .write_at(&bytes[..bytes.len().min(65536)], offset)
            .map_err(error)?;
        if count > 0 {
            state.content_changed(ino.id);
        }
        Ok(count)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let mut state = self.admit()?;
        let held = self.handle(&state, ino, fh)?;
        if !held.access.writable() {
            return Err("EBADF: file is not writable".into());
        }
        mutation(options)?;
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
        if count > 0 {
            state.content_changed(ino.id);
        }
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
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, _options: &FuseReleaseOptions) -> Result<(), String> {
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
        if !node.file.metadata().map_err(error)?.is_symlink() {
            return Err("EINVAL: inode is not a symlink".into());
        }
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
        if !node.file.metadata().map_err(error)?.is_dir() {
            return Err("ENOTDIR: inode is not a directory".into());
        }
        let file = reopen(&node.file, O_DIRECTORY)?;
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
                syscall(
                    SYS_GETDENTS64,
                    held.file.as_raw_fd(),
                    buffer.as_mut_ptr().cast::<c_void>(),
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
                                0o10000000 | O_NOFOLLOW | 0o2000000,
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
                        let stat = file_stat(metadata?)?;
                        closing?;
                        stat.kind
                    }
                    4 => VfsEntryKind::Directory,
                    8 => VfsEntryKind::File,
                    10 => VfsEntryKind::Symlink,
                    2 => VfsEntryKind::Character,
                    1 => VfsEntryKind::Fifo,
                    12 => VfsEntryKind::Socket,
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
    fn fsyncdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let state = self.admit()?;
        options.check()?;
        let held = self.directory(&state, ino, dh)?;
        let result = if data_only { held.file.sync_data() } else { held.file.sync_all() };
        result.map_err(error)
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

#[cfg(test)]
mod tests;
