#[cfg(test)]
#[path = "../../tests/support/fuse_async.rs"]
mod fuse_async;
pub mod fuse;
pub mod fuse_runtime;
pub(crate) mod fuse_wire;
pub mod memory;
pub mod mount;
pub mod overlay;
pub mod path;
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
pub mod real;

pub use memory::{MemoryFuse, MemoryVfs, MemoryVfsLimits};
pub use mount::{FuseMount, MountFuse};
pub use overlay::OverlayFuse;
pub use path::{
    basename_posix_path, dirname_posix_path, is_path_within, normalize_posix_path,
    parent_posix_path, resolve_posix_path,
};
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
pub use real::RealFuse;

pub(crate) fn now_ms() -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        #[link(wasm_import_module = "safe_bash")]
        unsafe extern "C" {
            fn wall_clock_ms() -> f64;
        }
        unsafe { wall_clock_ms() }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as f64)
            .unwrap_or_else(|e| -(e.duration().as_millis() as f64))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VfsEntryKind {
    File,
    Directory,
    Symlink,
    Character,
    Fifo,
    Socket,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EntryIdentity {
    Memory(u64, u64),
    Unix(u64, u64),
    Host { scope: u64, dev: u64, ino: u64 },
    OverlayDirectory { scope: u64, dev: u64, ino: u64 },
}

impl EntryIdentity {
    pub(crate) fn same_filesystem(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Memory(a, _), Self::Memory(b, _)) | (Self::Unix(a, _), Self::Unix(b, _)) => {
                a == b
            }
            (
                Self::Host {
                    scope: a, dev: x, ..
                },
                Self::Host {
                    scope: b, dev: y, ..
                },
            ) => a == b && x == y,
            (Self::OverlayDirectory { scope: a, .. }, Self::OverlayDirectory { scope: b, .. }) => {
                a == b
            }
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FileStat {
    pub revision: Option<u64>,
    pub nlink: Option<usize>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub io_block_size: Option<u64>,
    pub preferred_io_block_size: Option<u64>,
    pub filesystem_type: Option<std::borrow::Cow<'static, str>>,
    pub allocated_bytes: Option<u64>,
    pub identity: Option<EntryIdentity>,
    pub kind: VfsEntryKind,
    pub size: u64,
    pub mode: u32,
    pub atime_ms: f64,
    pub mtime_ms: f64,
    pub ctime_ms: Option<f64>,
    pub birthtime_ms: Option<f64>,
}

impl FileStat {
    pub(crate) fn same_snapshot(&self, other: &Self) -> bool {
        self.identity.is_some()
            && self.identity == other.identity
            && self.revision == other.revision
            && self.kind == other.kind
            && self.mode == other.mode
            && self.size == other.size
            && self.nlink == other.nlink
            && self.mtime_ms == other.mtime_ms
            && self.ctime_ms == other.ctime_ms
            && self.birthtime_ms == other.birthtime_ms
            && self.uid == other.uid
            && self.gid == other.gid
    }

}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfsFileEntry {
    pub path: String,
    pub kind: VfsEntryKind,
    pub data: std::sync::Arc<[u8]>,
    /// Names with the same group in one snapshot share an inode.
    pub link_group: Option<u64>,
    pub symlink_target: Option<String>,
    pub mode: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FsErrorCode {
    NotFound,
    AlreadyExists,
    IsDirectory,
    NotDirectory,
    PermissionDenied,
    ReadOnly,
    NoSpace,
    InvalidInput,
    Loop,
    Io,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsError {
    pub code: FsErrorCode,
    pub message: String,
}

impl FsError {
    pub fn new(code: FsErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// Replace the buffer with the next file chunk, or clear it at EOF.
pub type ChunkReader<'a> = Box<dyn FnMut(&mut Vec<u8>) -> Result<(), String> + 'a>;

pub fn bytes_to_stream_string(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return shell_text(s).into_owned();
    }
    let mut out = String::with_capacity(bytes.len());
    for chunk in bytes.utf8_chunks() {
        out.push_str(&shell_text(chunk.valid()));
        for &b in chunk.invalid() {
            out.push(char::from_u32(0xE000 + b as u32).unwrap());
        }
    }
    out
}

/// Quote text entering the byte-preserving shell representation.
pub(crate) fn shell_text(s: &str) -> std::borrow::Cow<'_, str> {
    // U+E080..U+E0FF represent individual raw bytes internally. Quote
    // literal occurrences as their UTF-8 bytes so decoding is reversible.
    if s.as_bytes().contains(&0xee)
        && let Some(start) = s.find(is_stream_byte)
    {
        let mut out = String::with_capacity(s.len());
        out.push_str(&s[..start]);
        for c in s[start..].chars() {
            if is_stream_byte(c) {
                for b in c.encode_utf8(&mut [0; 4]).bytes() {
                    out.push(char::from_u32(0xE000 + u32::from(b)).unwrap());
                }
            } else {
                out.push(c);
            }
        }
        return out.into();
    }
    s.into()
}

/// Project shell bytes onto the UTF-8 filenames supported by the host FS.
pub(crate) fn host_text(s: &str) -> std::borrow::Cow<'_, str> {
    stream_utf8(s).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned().into())
}

pub(crate) fn stream_utf8(
    s: &str,
) -> Result<std::borrow::Cow<'_, str>, std::string::FromUtf8Error> {
    if !s.as_bytes().contains(&0xee) || !s.contains(is_stream_byte) {
        return Ok(s.into());
    }
    String::from_utf8(stream_string_to_bytes(s)).map(Into::into)
}

pub(crate) fn is_stream_byte(c: char) -> bool {
    ('\u{e080}'..='\u{e0ff}').contains(&c)
}

pub(crate) fn stream_byte_len(s: &str) -> usize {
    if !s.as_bytes().contains(&0xee) {
        return s.len();
    }
    // Each encoded raw byte occupies three UTF-8 bytes in the internal string.
    s.len() - 2 * s.chars().filter(|&c| is_stream_byte(c)).count()
}

pub fn stream_string_to_bytes(s: &str) -> Vec<u8> {
    if !s.as_bytes().contains(&0xee) || !s.contains(is_stream_byte) {
        return s.as_bytes().to_vec();
    }
    let mut out = Vec::with_capacity(s.len());
    for c in s.chars() {
        let code = c as u32;
        if is_stream_byte(c) {
            out.push((code - 0xE000) as u8);
        } else {
            let mut buf = [0u8; 4];
            let enc = c.encode_utf8(&mut buf);
            out.extend_from_slice(enc.as_bytes());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unreadable_file_cannot_be_replaced_by_a_fallback_append() {
        let (mut shell, storage) = crate::Shell::with_memory_fs();
        crate::shell::fixtures::seed_file(&storage, "/log", b"old").unwrap();
        let result = shell.exec("chmod 200 /log && printf tail >> /log && chmod 600 /log").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(crate::shell::fixtures::contents(&storage, "/log").unwrap(), b"oldtail");
    }

    #[test]
    fn unit_stream_string_arbitrary_byte_roundtrip_and_fs_error() {
        let all_bytes: Vec<u8> = (0u8..=255u8).collect();
        let encoded = bytes_to_stream_string(&all_bytes);
        let decoded = stream_string_to_bytes(&encoded);
        assert_eq!(decoded, all_bytes);

        let utf8_bytes = "hello 🌍".as_bytes();
        let utf8_str = bytes_to_stream_string(utf8_bytes);
        assert_eq!(utf8_str, "hello 🌍");
        assert_eq!(stream_string_to_bytes(&utf8_str), utf8_bytes);

        let private_use = "é\u{e080}Ā\u{e0ff}🌍";
        let encoded = bytes_to_stream_string(private_use.as_bytes());
        assert_eq!(stream_string_to_bytes(&encoded), private_use.as_bytes());
        assert!(encoded.starts_with('é') && encoded.ends_with('🌍'));

        let err = FsError::new(FsErrorCode::NotFound, "No such file");
        assert_eq!(err.code, FsErrorCode::NotFound);
        assert_eq!(err.message, "No such file");
    }

    #[test]
    fn unit_mixed_ascii_and_high_byte_stream_string_preservation() {
        let mixed = b"header\x00\x7f\x80\xfe\xfftrailer\n";
        let s = bytes_to_stream_string(mixed);
        let roundtrip = stream_string_to_bytes(&s);
        assert_eq!(roundtrip, mixed);
    }

    #[test]
    fn valid_utf8_on_either_side_of_a_raw_byte_keeps_its_characters() {
        let bytes = ["é".as_bytes(), &[0xff], "🌍\u{e080}".as_bytes(), &[0xc3]].concat();
        let text = bytes_to_stream_string(&bytes);
        assert!(text.starts_with("é\u{e0ff}🌍"));
        assert_eq!(stream_string_to_bytes(&text), bytes);
        assert_eq!(stream_byte_len(&text), bytes.len());
    }

    #[test]
    fn unit_fs_error_display_and_codes() {
        let e1 = FsError::new(FsErrorCode::PermissionDenied, "Permission denied");
        assert!(format!("{e1:?}").contains("Permission denied"));
        let e2 = FsError::new(FsErrorCode::AlreadyExists, "File exists");
        assert_eq!(e2.code, FsErrorCode::AlreadyExists);
    }
}
