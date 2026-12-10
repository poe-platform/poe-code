//! Darwin anonymous files retain a private sibling directory until publication.
//! The provider excludes the exact directory binding from lookup and readdir.
use super::error;
use std::ffi::{CStr, CString, c_char, c_int, c_ulong, c_void};
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

unsafe extern "C" {
    fn mkdirat(fd: c_int, path: *const c_char, mode: u16) -> c_int;
    fn openat(fd: c_int, path: *const c_char, flags: c_int, ...) -> c_int;
    fn unlinkat(fd: c_int, path: *const c_char, flags: c_int) -> c_int;
    fn getattrlistat(
        fd: c_int,
        path: *const c_char,
        attributes: *mut AttrList,
        buffer: *mut c_void,
        size: usize,
        options: c_ulong,
    ) -> c_int;
}

#[repr(C)]
struct AttrList {
    count: u16,
    reserved: u16,
    common: u32,
    volume: u32,
    directory: u32,
    file: u32,
    fork: u32,
}

#[repr(C)]
struct IdentityAttributes {
    length: u32,
    device: i32,
    inode: u64,
}

pub(super) struct Stage {
    pub(super) directory: File,
    pub(super) parent: File,
    pub(super) name: CString,
    pub(super) parent_identity: (u64, u64),
    pub(super) identity: (u64, u64),
    content_identity: Option<(u64, u64)>,
    closed: Mutex<Option<Result<(), String>>>,
}

impl Stage {
    pub(super) fn close(&self) -> Result<(), String> {
        let mut closed = self.closed.lock().map_err(|_| "EIO: staging lock poisoned")?;
        if let Some(result) = &*closed {
            return result.clone();
        }
        let result = (|| {
            if let Some(identity) = self.content_identity {
                remove_owned(&self.directory, c"content", identity, 0)?;
            }
            // AT_REMOVEDIR never recursively removes unexpected children.
            remove_owned(&self.parent, &self.name, self.identity, 0x80)
        })();
        *closed = Some(result.clone());
        result
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

pub(super) fn create(parent: &File, mode: u32) -> Result<(Arc<Stage>, File), String> {
    if mode > 0o7777 {
        return Err("EINVAL: invalid anonymous file mode".into());
    }
    let parent = parent.try_clone().map_err(error)?;
    let metadata = parent.metadata().map_err(error)?;
    let parent_identity = (metadata.dev(), metadata.ino());
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut created = None;
    for _ in 0..128 {
        let name = CString::new(format!(
            ".poe-fuse-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        ))
        .unwrap();
        // SAFETY: retained directory and a valid single-component C string.
        if unsafe { mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } == 0 {
            created = Some(name);
            break;
        }
        let failure = std::io::Error::last_os_error();
        if failure.raw_os_error() != Some(17) {
            return Err(error(failure));
        }
    }
    let name = created.ok_or("EEXIST: private staging names exhausted")?;
    let identity = binding(&parent, &name)?
        .ok_or("EAGAIN: private staging directory vanished")?;
    // O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC. Opening only our new directory
    // cannot follow a substituted symlink or open a replacement device.
    let fd = unsafe {
        openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            0x00100000 | 0x00000100 | 0x01000000,
        )
    };
    if fd < 0 {
        let failure = error(std::io::Error::last_os_error());
        let _ = remove_owned(&parent, &name, identity, 0x80);
        return Err(failure);
    }
    // SAFETY: successful openat returns a new descriptor owned here.
    let directory = unsafe { File::from_raw_fd(fd) };
    let mut stage = Stage {
        directory,
        parent,
        name,
        parent_identity,
        identity,
        content_identity: None,
        closed: Mutex::new(None),
    };
    let metadata = stage.directory.metadata().map_err(error)?;
    if (metadata.dev(), metadata.ino()) != identity {
        return Err("EAGAIN: private staging directory replaced".into());
    }
    // O_RDWR | O_APPEND | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC.
    // Darwin pwrite ignores O_APPEND, while write returns this append's offset.
    let fd = unsafe {
        openat(
            stage.directory.as_raw_fd(),
            c"content".as_ptr(),
            2 | 8 | 0x00000200 | 0x00000800 | 0x00000100 | 0x01000000,
            mode,
        )
    };
    if fd < 0 {
        return Err(error(std::io::Error::last_os_error()));
    }
    // SAFETY: successful exclusive creation returns a new descriptor owned here.
    let file = unsafe { File::from_raw_fd(fd) };
    let metadata = file.metadata().map_err(error)?;
    stage.content_identity = Some((metadata.dev(), metadata.ino()));
    Ok((Arc::new(stage), file))
}

fn binding(parent: &File, name: &CStr) -> Result<Option<(u64, u64)>, String> {
    // ATTR_CMN_DEVID | ATTR_CMN_FILEID, in Darwin's attribute packing order.
    let mut requested = AttrList {
        count: 5,
        reserved: 0,
        common: 0x00000002 | 0x02000000,
        volume: 0,
        directory: 0,
        file: 0,
        fork: 0,
    };
    let mut attributes = IdentityAttributes {
        length: 0,
        device: 0,
        inode: 0,
    };
    // FSOPT_NOFOLLOW reads identity without opening a replacement special file.
    let result = unsafe {
        getattrlistat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut requested,
            (&mut attributes as *mut IdentityAttributes).cast(),
            size_of::<IdentityAttributes>(),
            1,
        )
    };
    if result < 0 {
        let failure = std::io::Error::last_os_error();
        return if failure.raw_os_error() == Some(2) {
            Ok(None)
        } else {
            Err(error(failure))
        };
    }
    if attributes.length as usize != size_of::<IdentityAttributes>() {
        return Err("EIO: invalid private staging identity".into());
    }
    Ok(Some((attributes.device as u64, attributes.inode)))
}

fn remove_owned(
    parent: &File,
    name: &CStr,
    identity: (u64, u64),
    flags: c_int,
) -> Result<(), String> {
    match binding(parent, name)? {
        None => return Ok(()),
        Some(current) if current == identity => {}
        Some(_) => return Err("EAGAIN: private staging binding replaced".into()),
    }
    // The owning provider serializes its namespace operations around cleanup.
    let result = unsafe { unlinkat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if result < 0 {
        let failure = std::io::Error::last_os_error();
        if failure.raw_os_error() != Some(2) {
            return Err(error(failure));
        }
    }
    Ok(())
}
