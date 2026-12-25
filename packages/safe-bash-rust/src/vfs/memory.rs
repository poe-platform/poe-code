mod fuse;
pub use fuse::MemoryFuse;
pub(crate) use fuse::atomic::MemoryObservation;
mod descriptor;
mod ledger;
use ledger::{Allocation, MemoryLedger, Reservation};
use descriptor::DirectoryReadState;
use super::fuse::milliseconds_to_nanoseconds;
pub(crate) use descriptor::RetainedFile;

use crate::vfs::path::{normalize_posix_path, parent_posix_path};
use crate::vfs::{
    EntryIdentity, FileStat, FsError, FsErrorCode, VfsEntryKind, VfsFileEntry,
};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

#[derive(Debug, Clone)]
enum MemoryNode {
    File {
        ino: u64,
    },
    Directory {
        inode_charge: Arc<Reservation>,
        revision: u64,
        generation: u64,
        retained: std::sync::Weak<std::sync::Mutex<DirectoryReadState>>,
        ino: u64,
        mode: u32,
        atime_ns: i128,
        mtime_ns: i128,
        ctime_ms: f64,
        birthtime_ms: f64,
    },
    Symlink {
        ino: u64,
        target: Arc<str>,
        status: Arc<SymlinkStatus>,
        birthtime_ms: f64,
    },
}

#[derive(Debug)]
struct SymlinkStatus {
    _target_charge: Reservation,
    nlink: AtomicU64,
    mode: AtomicU32,
    revision: AtomicU64,
    ctime_bits: AtomicU64,
    times: std::sync::Mutex<(i128, i128)>,
}

impl SymlinkStatus {
    fn new(mode: u32, now: f64, target: &str, ledger: &Arc<MemoryLedger>) -> Result<Arc<Self>, String> {
        let bytes = target.encode_utf16().count() * 2;
        Ok(Arc::new(Self {
            _target_charge: ledger.reserve(bytes, bytes, 1)?,
            nlink: 1.into(),
            mode: mode.into(),
            revision: 0.into(),
            ctime_bits: now.to_bits().into(),
            times: std::sync::Mutex::new((milliseconds_to_nanoseconds(now).unwrap(), milliseconds_to_nanoseconds(now).unwrap())),
        }))
    }
}

impl MemoryNode {
    fn directory(ino: u64, mode: u32, now: f64, inode_charge: Reservation) -> Self {
        Self::Directory {
            inode_charge: Arc::new(inode_charge),
            revision: 0,
            generation: 0,
            retained: Default::default(),
            ino,
            mode,
            atime_ns: milliseconds_to_nanoseconds(now).unwrap(),
            mtime_ns: milliseconds_to_nanoseconds(now).unwrap(),
            ctime_ms: now,
            birthtime_ms: now,
        }
    }

    fn status_changed(&mut self, files: &mut HashMap<u64, MemoryFile>, now: f64) {
        match self {
            Self::File { ino } => files.get_mut(ino).unwrap().status_changed(now),
            Self::Directory {
                ctime_ms, revision, ..
            } => {
                *ctime_ms = now;
                *revision += 1;
            }
            Self::Symlink { status, .. } => {
                status.ctime_bits.store(now.to_bits(), Ordering::Relaxed);
                status.revision.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    fn detach_directory_reads(&self) {
        if let Self::Directory {
            retained,
            generation,
            mode,
            atime_ns,
            mtime_ns,
            ctime_ms,
            revision,
            ..
        } = self
            && let Some(handle) = retained.upgrade()
        {
            let mut state = handle.lock().unwrap();
            state.path = None;
            state.generation = *generation;
            state.stat.metadata.revision = Some(*revision);
            state.stat.metadata.mode = *mode;
            state.stat.atime_ns = Some(*atime_ns);
            state.stat.metadata.atime_ms = timestamp_ms(*atime_ns);
            state.stat.mtime_ns = Some(*mtime_ns);
            state.stat.metadata.mtime_ms = timestamp_ms(*mtime_ns);
            state.stat.metadata.ctime_ms = Some(*ctime_ms);
            state.stat.metadata.nlink = Some(0);
        }
    }

    fn ino(&self) -> u64 {
        match self {
            Self::File { ino } | Self::Symlink { ino, .. } | Self::Directory { ino, .. } => *ino,
        }
    }
}

#[derive(Debug)]
struct MemoryFile {
    _inode_charge: Reservation,
    revision: u64,
    data: Arc<Allocation>,
    mode: u32,
    atime_ns: i128,
    mtime_ns: i128,
    ctime_ms: f64,
    birthtime_ms: f64,
    opens: usize,
    linked: bool,
    // Eligible for its first link only; publication permanently clears this bit.
    anonymous: bool,
}

impl MemoryFile {
    fn resize_data(&mut self, size: usize, limits: &MemoryVfsLimits, logical_bytes: usize, exact: bool) -> Result<&mut Allocation, String> {
        if exact || Arc::get_mut(&mut self.data).is_none() {
            self.data = Arc::new(self.data.detached(size)?);
        } else {
            Arc::get_mut(&mut self.data).unwrap().resize(size, limits, logical_bytes)?;
        }
        Ok(Arc::get_mut(&mut self.data).unwrap())
    }

    fn status_changed(&mut self, now: f64) {
        self.ctime_ms = now;
        self.revision += 1;
    }
    fn set_times(&mut self, (accessed, modified): (Option<i128>, Option<i128>)) {
        if let Some(t) = accessed {
            self.atime_ns = t;
        }
        if let Some(t) = modified {
            self.mtime_ns = t;
        }
    }
}

static NEXT_LINK_GROUP: AtomicU64 = AtomicU64::new(1);
static NEXT_FS_ID: AtomicU64 = AtomicU64::new(1);

// Transitive RustCrypto callers use the same host entropy as shell commands.
#[cfg(target_arch = "wasm32")]
getrandom_crypto::register_custom_getrandom!(fill_crypto_random);

#[cfg(target_arch = "wasm32")]
fn fill_crypto_random(bytes: &mut [u8]) -> Result<(), getrandom_crypto::Error> {
    fill_random(bytes).map_err(|_| getrandom_crypto::Error::UNSUPPORTED)
}

pub(crate) fn fill_random(bytes: &mut [u8]) -> Result<(), String> {
    #[cfg(target_arch = "wasm32")]
    {
        #[link(wasm_import_module = "safe_bash")]
        unsafe extern "C" {
            fn fill_random_bytes(ptr: *mut u8, len: usize) -> i32;
        }
        let _suspended = crate::commands::suspend_execution_clock();
        // The host writes only to this live slice and never retains its pointer.
        if unsafe { fill_random_bytes(bytes.as_mut_ptr(), bytes.len()) } != 0 {
            return Err("EIO: host entropy source unavailable".into());
        }
        Ok(())
    }
    #[cfg(all(unix, not(target_arch = "wasm32")))]
    {
        use std::io::Read;
        std::fs::File::open("/dev/urandom")
            .and_then(|mut file| file.read_exact(bytes))
            .map_err(|e| format!("EIO: host entropy source: {e}"))
    }
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        unsafe extern "system" {
            fn BCryptGenRandom(
                algorithm: *mut std::ffi::c_void,
                buffer: *mut u8,
                len: u32,
                flags: u32,
            ) -> i32;
        }
        let len = u32::try_from(bytes.len()).map_err(|_| "EFBIG: random read too large")?;
        // BCRYPT_USE_SYSTEM_PREFERRED_RNG requires a null algorithm handle.
        if unsafe { BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), len, 2) } < 0 {
            return Err("EIO: host entropy source unavailable".into());
        }
        Ok(())
    }
    #[cfg(not(any(unix, windows, target_arch = "wasm32")))]
    {
        let _ = bytes;
        Err("ENOTSUP: host entropy source unavailable".into())
    }
}

#[derive(Debug, Clone)]
pub struct MemoryVfsLimits {
    pub max_total_bytes: usize,
    pub max_file_bytes: usize,
    /// Owned buffer capacity and retained names/symlink targets. Independent
    /// of logical inode sizes; omitted limits leave this domain unlimited.
    pub max_retained_bytes: usize,
    /// Inodes, names and active handles/streams; the root requires one unit.
    pub max_metadata_units: usize,
    pub max_entries: usize,
    pub max_symlink_hops: usize,
    /// Bounds for inode namespace creation, rename and FUSE traversal. Raw storage
    /// remains unrestricted by default; shell hosts supply execution limits.
    pub max_path_bytes: usize,
    pub max_path_components: usize,
}

impl Default for MemoryVfsLimits {
    fn default() -> Self {
        Self {
            max_total_bytes: usize::MAX,
            max_file_bytes: usize::MAX,
            max_retained_bytes: usize::MAX,
            max_metadata_units: usize::MAX,
            max_entries: usize::MAX,
            max_symlink_hops: 32,
            max_path_bytes: usize::MAX,
            max_path_components: usize::MAX,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Devices {
    Null,
    Extended,
    Mounted,
    None,
}

impl Devices {
    fn entry(self, path: &str) -> Option<&str> {
        let name = match self {
            Self::None => return None,
            Self::Mounted => path.strip_prefix('/')?,
            _ if path == "/dev" => "",
            _ => path.strip_prefix("/dev/")?,
        };
        match name {
            "" | "null" => Some(name),
            "full" if self == Self::Extended => Some(name),
            "zero" | "random" | "urandom" if self != Self::Null => Some(name),
            _ => None,
        }
    }
}

#[derive(Debug)]
struct LinkGroup {
    extra: usize,
    snapshot_id: u64,
}

#[derive(Debug)]
struct MemoryState {
    next_ino: u64,
    devices: Devices,
    device_generation: u64,
    nodes: BTreeMap<String, MemoryNode>,
    name_charges: BTreeMap<String, Reservation>,
    files: HashMap<u64, MemoryFile>,
    extra_links: HashMap<u64, LinkGroup>,
    child_dirs: HashMap<String, usize>,
    // Current inode sizes, including unlinked retained inodes. Old stream
    // allocations belong to retained-memory accounting, not logical capacity.
    total_bytes: usize,
    anonymous_entries: usize,
    limits: MemoryVfsLimits,
    ledger: Arc<MemoryLedger>,
}

impl MemoryState {
    fn name_bytes(path: &str) -> usize {
        path.rsplit('/').next().unwrap().encode_utf16().count() * 2
    }

    fn reserve_name(&self, path: &str) -> Result<Option<Reservation>, String> {
        if self.nodes.contains_key(path) { return Ok(None); }
        let bytes = Self::name_bytes(path);
        self.ledger.reserve(bytes, bytes, 1).map(Some)
    }

    fn insert_symlink(&mut self, resolved: String, target: &str, status: Arc<SymlinkStatus>, charge: Reservation) {
        let now = super::now_ms();
        self.parent_changed(&resolved, now);
        let ino = self.allocate_ino();
        self.insert_node(resolved, MemoryNode::Symlink {
            ino, target: Arc::from(target), status, birthtime_ms: now,
        }, charge);
    }

    fn insert_node(&mut self, path: String, node: MemoryNode, charge: Reservation) {
        self.name_charges.insert(path.clone(), charge);
        self.nodes.insert(path, node);
    }

    fn take_node(&mut self, path: &str) -> Option<(MemoryNode, Reservation)> {
        let node = self.nodes.remove(path)?;
        let charge = self.name_charges.remove(path).unwrap();
        Some((node, charge))
    }

    fn admit_namespace_path(&self, path: &str) -> Result<(), String> {
        if path.len() > self.limits.max_path_bytes || path.split('/').filter(|part| !part.is_empty()).count() > self.limits.max_path_components {
            return Err("ENAMETOOLONG: namespace path limit exceeded".into());
        }
        Ok(())
    }

    fn entry_count(&self) -> usize {
        self.nodes.len() + self.anonymous_entries
    }

    fn admit_new_file(&self, size: usize) -> Result<(), String> {
        if self.entry_count() >= self.limits.max_entries {
            return Err("ENOSPC: inode limit exceeded".into());
        }
        if size > self.limits.max_file_bytes {
            return Err("EFBIG: file size budget exceeded".into());
        }
        if size > self.limits.max_total_bytes.saturating_sub(self.total_bytes) {
            return Err("ENOSPC: file system byte budget exceeded".into());
        }
        Ok(())
    }

    fn allocate_ino(&mut self) -> u64 {
        let ino = self.next_ino;
        self.next_ino += 1;
        ino
    }

    fn parent_changed(&mut self, path: &str, now: f64) {
        let parent = path
            .rsplit_once('/')
            .map_or("/", |(p, _)| if p.is_empty() { "/" } else { p });
        self.directory_changed(parent, now);
    }

    fn directory_changed(&mut self, path: &str, now: f64) {
        if self.devices.entry(path) == Some("") { self.device_generation += 1; }
        if let Some(MemoryNode::Directory {
            mtime_ns,
            ctime_ms,
            revision,
            generation,
            ..
        }) = self.nodes.get_mut(path)
        {
            *revision += 1;
            *generation += 1;
            *mtime_ns = milliseconds_to_nanoseconds(now).unwrap();
            *ctime_ms = now;
        }
    }

    fn create_anonymous_file(&mut self, mode: u32) -> Result<u64, String> {
        self.admit_new_file(0)?;
        let inode_charge = self.ledger.reserve(0, 0, 1)?;
        let ino = self.allocate_ino();
        let now = super::now_ms();
        self.files.insert(
            ino,
            MemoryFile {
                _inode_charge: inode_charge,
                revision: 0,
                data: Arc::new(Allocation::empty(self.ledger.clone())),
                mode,
                atime_ns: milliseconds_to_nanoseconds(now).unwrap(),
                mtime_ns: milliseconds_to_nanoseconds(now).unwrap(),
                ctime_ms: now,
                birthtime_ms: now,
                opens: 1,
                linked: false,
                anonymous: true,
            },
        );
        self.anonymous_entries += 1;
        Ok(ino)
    }

    fn insert_new_file(
        &mut self,
        path: String,
        data: Allocation,
        mode: u32,
        charge: Reservation,
        inode_charge: Reservation,
    ) -> u64 {
        let ino = self.allocate_ino();
        let now = super::now_ms();
        self.files.insert(
            ino,
            MemoryFile {
                _inode_charge: inode_charge,
                revision: 0,
                data: Arc::new(data),
                mode,
                atime_ns: milliseconds_to_nanoseconds(now).unwrap(),
                mtime_ns: milliseconds_to_nanoseconds(now).unwrap(),
                ctime_ms: now,
                birthtime_ms: now,
                opens: 0,
                linked: true,
                anonymous: false,
            },
        );
        self.parent_changed(&path, now);
        self.insert_node(path, MemoryNode::File { ino }, charge);
        ino
    }

    fn insert_directory(&mut self, path: String, node: MemoryNode, charge: Reservation) {
        if path != "/" && !self.nodes.contains_key(&path) {
            *self
                .child_dirs
                .entry(super::dirname_posix_path(&path))
                .or_default() += 1;
        }
        if let MemoryNode::Directory { retained, .. } = &node
            && let Some(handle) = retained.upgrade()
        {
            handle.lock().unwrap().path = Some(path.clone());
        }
        self.insert_node(path, node, charge);
    }

    fn create_directory(&mut self, path: String, mode: u32) -> Result<(), String> {
        let charge = self.reserve_name(&path)?.ok_or("EEXIST: directory exists")?;
        let inode_charge = self.ledger.reserve(0, 0, 1)?;
        let now = super::now_ms();
        self.parent_changed(&path, now);
        let ino = self.allocate_ino();
        self.insert_directory(path, MemoryNode::directory(ino, mode, now, inode_charge), charge);
        Ok(())
    }

    fn removed_directory(&mut self, path: &str) {
        let parent = super::dirname_posix_path(path);
        if let Some(count) = self.child_dirs.get_mut(&parent) {
            *count -= 1;
            if *count == 0 {
                self.child_dirs.remove(&parent);
            }
        }
    }
}

#[derive(Clone)]
pub struct MemoryVfs {
    id: u64,
    state: Arc<RwLock<MemoryState>>,
}

impl Default for MemoryVfs {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryVfs {
    fn rename_nodes_locked(state: &mut MemoryState, from: String, to: String, no_replace: bool) -> Result<(), String> {
        let node = state.nodes.get(&from).ok_or("ENOENT: missing rename source")?;
        let is_dir = matches!(node, MemoryNode::Directory { .. });
        let target = state.nodes.get(&to);
        let target_dir = matches!(target, Some(MemoryNode::Directory { .. }));
        if no_replace && target.is_some() {
            return Err("EEXIST: file already exists".into());
        }
        if from == to || target.is_some_and(|other| other.ino() == node.ino()) {
            return Ok(());
        }
        let prefix = format!("{from}/");
        if is_dir && to.starts_with(&prefix) {
            return Err("EINVAL: invalid argument".into());
        }
        for path in [&from, &to] {
            let parent = parent_posix_path(path).unwrap();
            if let Some(MemoryNode::Directory { mode, .. }) = state.nodes.get(&parent)
                && mode & 0o300 != 0o300
            {
                return Err("EACCES: permission denied".into());
            }
        }
        if target.is_some() {
            if !is_dir && target_dir {
                return Err("EISDIR: illegal operation on a directory".into());
            }
            if is_dir && !target_dir {
                return Err("ENOTDIR: not a directory".into());
            }
            let children = format!("{to}/");
            if target_dir
                && state
                    .nodes
                    .range(children.clone()..)
                    .next()
                    .is_some_and(|(k, _)| k.starts_with(&children))
            {
                return Err("ENOTEMPTY: directory not empty".into());
            }
        }
        let mut paths = vec![from.clone()];
        if is_dir {
            paths.extend(
                state
                    .nodes
                    .range(prefix.clone()..)
                    .take_while(|(k, _)| k.starts_with(&prefix))
                    .map(|(k, _)| k.clone()),
            );
        }
        for old in &paths {
            state.admit_namespace_path(&format!("{to}{}", &old[from.len()..]))?;
        }
        let growth = if target.is_some() { 0 } else { MemoryState::name_bytes(&to).saturating_sub(MemoryState::name_bytes(&from)) };
        let mut extra = Some(state.ledger.reserve(growth, growth, 0)?);
        let mut target_charge = Self::unlink_locked(state, &to);
        for old in paths {
            let (mut node, mut charge) = state.take_node(&old).unwrap();
            if old == from {
                if let Some(replaced) = target_charge.take() { charge = replaced; }
                else { charge.merge(extra.take().unwrap()); charge.resize(MemoryState::name_bytes(&to))?; }
            }
            if old == from {
                let now = super::now_ms();
                state.parent_changed(&from, now);
                state.parent_changed(&to, now);
                node.status_changed(&mut state.files, now);
            }
            let new = format!("{to}{}", &old[from.len()..]);
            if matches!(node, MemoryNode::Directory { .. }) {
                state.removed_directory(&old);
                state.insert_directory(new, node, charge);
            } else {
                state.insert_node(new, node, charge);
            }
        }
        Ok(())
    }

    pub(crate) fn set_devices(&self, devices: Devices) {
        let mut state = self.state.write().unwrap();
        state.devices = devices;
        state.device_generation += 1;
        state.directory_changed("/", super::now_ms());
    }

    pub fn set_max_total_bytes(&self, max_total_bytes: usize) {
        if let Ok(mut guard) = self.state.write() {
            guard.limits.max_total_bytes = max_total_bytes;
        }
    }

    pub fn set_max_file_bytes(&self, max_file_bytes: usize) {
        if let Ok(mut guard) = self.state.write() {
            guard.limits.max_file_bytes = max_file_bytes;
        }
    }

    pub(crate) fn limits(&self) -> MemoryVfsLimits {
        self.state.read().unwrap().limits.clone()
    }

    pub fn set_max_entries(&self, max_entries: usize) {
        if let Ok(mut guard) = self.state.write() {
            guard.limits.max_entries = max_entries;
        }
    }

    pub fn new() -> Self {
        Self::with_limits(MemoryVfsLimits::default()).expect("default memory limits admit root")
    }

    /// Use the shell's default device view, which provides only /dev/null.
    pub fn with_null_device() -> Self {
        let storage = Self::new();
        storage.set_devices(Devices::Null);
        storage
    }

    pub fn with_limits(limits: MemoryVfsLimits) -> Result<Self, String> {
        if limits.max_metadata_units == 0 {
            return Err("EINVAL: metadata limit must admit the root inode".into());
        }
        let ledger = MemoryLedger::new(limits.max_retained_bytes, limits.max_metadata_units);
        let mut nodes = BTreeMap::new();
        nodes.insert(
            "/".to_string(),
            MemoryNode::directory(1, 0o40755, super::now_ms(), ledger.reserve(0, 0, 1)?),
        );
        let name_charges = BTreeMap::from([("/".into(), ledger.reserve(0, 0, 0)?)]);
        Ok(Self {
            // The built-in device view has its own identity scope.
            id: NEXT_FS_ID.fetch_add(2, Ordering::Relaxed),
            state: Arc::new(RwLock::new(MemoryState {
                next_ino: 2,
                devices: Devices::Extended,
                device_generation: 0,
                nodes,
                name_charges,
                files: HashMap::new(),
                extra_links: HashMap::new(),
                child_dirs: HashMap::new(),
                total_bytes: 0,
                anonymous_entries: 0,
                ledger,
                limits,
            })),
        })
    }

    fn resolve_symlinks_locked(
        state: &MemoryState,
        path: &str,
        follow_final: bool,
    ) -> Result<String, FsError> {
        let norm = normalize_posix_path(path);
        if norm == "/" {
            return Ok(norm);
        }
        let mut hops = 0usize;
        let mut queue: std::collections::VecDeque<String> = norm
            .split('/')
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect();
        let mut current = String::from("/");

        while let Some(part) = queue.pop_front() {
            if part.len() > 255 {
                return Err(FsError::new(
                    FsErrorCode::InvalidInput,
                    "ENAMETOOLONG: name too long",
                ));
            }
            if part == "." || part.is_empty() {
                continue;
            }
            if part == ".." {
                current = parent_posix_path(&current).unwrap_or_else(|| "/".to_string());
                continue;
            }
            let is_last = queue.is_empty();
            let candidate = if current == "/" {
                format!("/{part}")
            } else {
                format!("{current}/{part}")
            };

            if !is_last
                && (matches!(state.nodes.get(&candidate), Some(MemoryNode::File { .. }))
                    || state
                        .devices
                        .entry(&candidate)
                        .is_some_and(|n| !n.is_empty()))
            {
                return Err(FsError::new(
                    FsErrorCode::NotDirectory,
                    format!("ENOTDIR: not a directory, '{candidate}'"),
                ));
            }
            if is_last && !follow_final {
                current = candidate;
                break;
            }

            if let Some(MemoryNode::Symlink { target, .. }) = state.nodes.get(&candidate) {
                hops += 1;
                if hops > state.limits.max_symlink_hops {
                    return Err(FsError::new(
                        FsErrorCode::Loop,
                        format!("ELOOP: too many symbolic links encountered '{path}'"),
                    ));
                }
                if target.starts_with('/') {
                    current = String::from("/");
                }
                let target_parts: Vec<String> = target
                    .split('/')
                    .filter(|p| !p.is_empty())
                    .map(String::from)
                    .collect();
                for tp in target_parts.into_iter().rev() {
                    queue.push_front(tp);
                }
            } else {
                current = candidate;
            }
        }
        Ok(current)
    }

    fn resolved_metadata(&self, state: &MemoryState, resolved: &str) -> Option<FileStat> {
        let device = state.devices.entry(resolved);
        let (kind, size, mode, atime_ns, mtime_ns, ctime, birth, ino, revision) =
            if let Some(name) = device {
                let ino = match name {
                    "" if state.devices == Devices::Null => 2,
                    "null" if state.devices == Devices::Null => 1,
                    "" => 1,
                    "null" => 2,
                    "random" => 3,
                    "urandom" => 4,
                    "zero" => 5,
                    "full" => 6,
                    _ => unreachable!(),
                };
                let (kind, mode) = if name.is_empty() {
                    (
                        VfsEntryKind::Directory,
                        if state.devices == Devices::Mounted {
                            0o40555
                        } else {
                            0o40755
                        },
                    )
                } else {
                    (VfsEntryKind::File, 0o20666)
                };
                let created = if state.devices == Devices::Mounted {
                    let MemoryNode::Directory { birthtime_ms, .. } = &state.nodes["/"] else {
                        unreachable!()
                    };
                    *birthtime_ms
                } else {
                    0.0
                };
                (kind, 0, mode, milliseconds_to_nanoseconds(created).unwrap(), milliseconds_to_nanoseconds(created).unwrap(), created, created, ino, None)
            } else {
                match state.nodes.get(resolved) {
                    Some(MemoryNode::File { ino }) => {
                        let file = &state.files[ino];
                        (
                            VfsEntryKind::File,
                            file.data.len(),
                            file.mode,
                            file.atime_ns,
                            file.mtime_ns,
                            file.ctime_ms,
                            file.birthtime_ms,
                            *ino,
                            Some(file.revision),
                        )
                    }
                    Some(MemoryNode::Directory {
                        ino,
                        mode,
                        atime_ns,
                        mtime_ns,
                        ctime_ms,
                        birthtime_ms,
                        revision,
                        ..
                    }) => (
                        VfsEntryKind::Directory,
                        0,
                        *mode,
                        *atime_ns,
                        *mtime_ns,
                        *ctime_ms,
                        *birthtime_ms,
                        *ino,
                        Some(*revision),
                    ),
                    Some(MemoryNode::Symlink {
                        ino,
                        target,
                        status,
                        birthtime_ms,
                    }) => {
                        let times = *status.times.lock().unwrap();
                        (
                            VfsEntryKind::Symlink,
                            target.len(),
                            status.mode.load(Ordering::Relaxed),
                            times.0,
                            times.1,
                            f64::from_bits(status.ctime_bits.load(Ordering::Relaxed)),
                            *birthtime_ms,
                            *ino,
                            Some(status.revision.load(Ordering::Relaxed)),
                        )
                    },
                    None => return None,
                }
            };
        let default_device = device.is_some() && state.devices == Devices::Null;
        Some(FileStat {
            revision,
            uid: (state.devices != Devices::Mounted).then_some(0),
            gid: (state.devices != Devices::Mounted).then_some(0),
            preferred_io_block_size: (device.is_none() || default_device && device == Some("null"))
                .then_some(4096),
            io_block_size: device.is_none().then_some(65536),
            filesystem_type: device.is_none().then_some("memory".into()),
            nlink: (state.devices != Devices::Mounted).then(|| {
                if device.is_some() {
                    1
                } else if kind == VfsEntryKind::Directory {
                    2 + state.child_dirs.get(resolved).copied().unwrap_or(0)
                } else {
                    1 + state.extra_links.get(&ino).map_or(0, |g| g.extra)
                }
            }),
            identity: Some(EntryIdentity::Memory(
                if device.is_some() && state.devices != Devices::Mounted {
                    self.id + 1
                } else {
                    self.id
                },
                ino,
            )),
            allocated_bytes: default_device.then_some(0),
            kind,
            size: size as u64,
            mode,
            atime_ms: timestamp_ms(atime_ns),
            mtime_ms: timestamp_ms(mtime_ns),
            ctime_ms: Some(ctime),
            birthtime_ms: Some(birth),
        })
    }

    fn store_file(
        state: &mut MemoryState,
        resolved: String,
        data: &[u8],
        create_mode: u32,
    ) -> Result<(), String> {
        let existing = match state.nodes.get(&resolved) {
            Some(MemoryNode::Directory { .. }) => {
                return Err(format!(
                    "EISDIR: illegal operation on a directory, open '{resolved}'"
                ));
            }
            Some(MemoryNode::File { ino }) => Some(*ino),
            _ => None,
        };
        let name_charge = state.reserve_name(&resolved)?;
        let old_len = existing.map_or(0, |ino| state.files[&ino].data.len());
        if existing.is_none() && state.entry_count() >= state.limits.max_entries {
            return Err("ENOSPC: inode limit exceeded".into());
        }
        let new_len = data.len();
        if new_len > state.limits.max_file_bytes {
            return Err("EFBIG: file size budget exceeded".to_string());
        }
        let next_total = (state.total_bytes - old_len)
            .checked_add(new_len)
            .ok_or("ENOSPC: byte limit exceeded")?;
        if next_total > state.limits.max_total_bytes {
            return Err("ENOSPC: file system byte budget exceeded".to_string());
        }
        if let Some(ino) = existing {
            let file = state.files.get_mut(&ino).unwrap();
            file.data = Arc::new(Allocation::copy(&state.ledger, data, new_len)?);
            let now = super::now_ms();
            file.mtime_ns = milliseconds_to_nanoseconds(now).unwrap();
            file.status_changed(now);
        } else {
            let inode_charge = state.ledger.reserve(0, 0, 1)?;
            let contents = Allocation::copy(&state.ledger, data, new_len)?;
            let charge = name_charge.or(Self::unlink_locked(state, &resolved)).unwrap();
            state.insert_new_file(resolved, contents, create_mode, charge, inode_charge);
        }
        state.total_bytes = next_total;
        Ok(())
    }

    fn link_node(state: &mut MemoryState, mut node: MemoryNode, dst: String, charge: Reservation) -> Result<(), String> {
        if matches!(node, MemoryNode::Directory { .. }) {
            return Err("EPERM: operation not permitted".into());
        }
        if state.nodes.contains_key(&dst) || state.devices.entry(&dst).is_some() {
            return Err("EEXIST: file already exists".into());
        }
        if state.entry_count() >= state.limits.max_entries {
            return Err("ENOSPC: inode limit exceeded".into());
        }
        let ino = node.ino();
        state
            .extra_links
            .entry(ino)
            .or_insert_with(|| LinkGroup {
                extra: 0,
                snapshot_id: NEXT_LINK_GROUP.fetch_add(1, Ordering::Relaxed),
            })
            .extra += 1;
        if let MemoryNode::Symlink { status, .. } = &node { status.nlink.fetch_add(1, Ordering::Relaxed); }
        let now = super::now_ms();
        state.parent_changed(&dst, now);
        node.status_changed(&mut state.files, now);
        state.insert_node(dst, node, charge);
        Ok(())
    }

    fn remove_descendants_locked(state: &mut MemoryState, path: &str) -> Result<(), String> {
        let prefix = format!("{path}/");
        let mut children = Vec::new();
        for (child, _) in state
            .nodes
            .range(prefix.clone()..)
            .take_while(|(key, _)| key.starts_with(&prefix))
        {
            let (parent, _) = child.rsplit_once('/').unwrap();
            if !matches!(state.nodes.get(parent), Some(MemoryNode::Directory { mode, .. }) if mode & 0o700 == 0o700)
            {
                return Err("EACCES: permission denied".into());
            }
            children.push(child.clone());
        }
        // Empty children before detaching their parents so retained directory
        // generations record the removal and reject older continuation cookies.
        for child in children.into_iter().rev() {
            Self::unlink_locked(state, &child);
        }
        Ok(())
    }

    fn unlink_locked(guard: &mut MemoryState, k: &str) -> Option<Reservation> {
        let Some((mut node, charge)) = guard.take_node(k) else {
            return None;
        };
        let now = super::now_ms();
        guard.parent_changed(k, now);
        node.status_changed(&mut guard.files, now);
        if let MemoryNode::Symlink { status, .. } = &node { status.nlink.fetch_sub(1, Ordering::Relaxed); }
        if matches!(node, MemoryNode::Directory { .. }) {
            node.detach_directory_reads();
            guard.removed_directory(k);
            return Some(charge);
        }
        let ino = node.ino();
        if let Some(extra) = guard.extra_links.get_mut(&ino) {
            extra.extra -= 1;
            if extra.extra == 0 {
                guard.extra_links.remove(&ino);
            }
        } else if let Some(file) = guard.files.get_mut(&ino) {
            file.linked = false;
            if file.opens == 0 {
                guard.total_bytes -= guard.files.remove(&ino).unwrap().data.len();
            }
        }
        Some(charge)
    }

    fn ensure_parent_dirs_locked(state: &mut MemoryState, path: &str) -> Result<(), FsError> {
        let norm = normalize_posix_path(path);
        if norm.len() > 255 && norm.split('/').any(|part| part.len() > 255) {
            return Err(FsError::new(
                FsErrorCode::InvalidInput,
                "ENAMETOOLONG: name too long",
            ));
        }
        let mut ancestors = Vec::new();
        let mut cur = parent_posix_path(&norm);
        while let Some(p) = cur {
            if p == "/" {
                break;
            }
            ancestors.push(p.clone());
            cur = parent_posix_path(&p);
        }
        ancestors.reverse();
        for dir in ancestors {
            let resolved = Self::resolve_symlinks_locked(state, &dir, true)?;
            match state.nodes.get(&resolved) {
                Some(MemoryNode::Directory { .. }) => {}
                Some(_) => {
                    return Err(FsError::new(
                        FsErrorCode::NotDirectory,
                        format!("ENOTDIR: not a directory '{resolved}'"),
                    ));
                }
                None => {
                    if state.entry_count() >= state.limits.max_entries {
                        return Err(FsError::new(
                            FsErrorCode::NoSpace,
                            "ENOSPC: inode limit exceeded",
                        ));
                    }
                    state.create_directory(resolved, 0o40777).map_err(|e| FsError::new(if e.starts_with("ENOSPC:") { FsErrorCode::NoSpace } else if e.starts_with("EEXIST:") { FsErrorCode::AlreadyExists } else { FsErrorCode::Io }, e))?;
                }
            }
        }
        Ok(())
    }

    pub fn export_entries(&self) -> Result<Vec<VfsFileEntry>, String> {
        let guard = self.state.read().map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(guard.nodes.len());
        let mut shared = HashMap::<u64, Arc<[u8]>>::new();
        for (path, node) in &guard.nodes {
            if path == "/" {
                continue;
            }
            match node {
                MemoryNode::Directory { mode, .. } => {
                    out.push(VfsFileEntry {
                        path: path.clone(),
                        kind: VfsEntryKind::Directory,
                        data: Arc::default(),
                        link_group: None,
                        symlink_target: None,
                        mode: *mode,
                    });
                }
                MemoryNode::File { ino } => {
                    let file = &guard.files[ino];
                    out.push(VfsFileEntry {
                        path: path.clone(),
                        kind: VfsEntryKind::File,
                        data: if guard.extra_links.contains_key(ino) {
                            shared
                                .entry(*ino)
                                .or_insert_with(|| Arc::from(file.data.as_slice()))
                                .clone()
                        } else {
                            Arc::from(file.data.as_slice())
                        },
                        link_group: guard.extra_links.get(ino).map(|g| g.snapshot_id),
                        symlink_target: None,
                        mode: file.mode,
                    });
                }
                MemoryNode::Symlink {
                    ino,
                    target,
                    status,
                    ..
                } => {
                    out.push(VfsFileEntry {
                        path: path.clone(),
                        kind: VfsEntryKind::Symlink,
                        data: Arc::default(),
                        link_group: guard.extra_links.get(ino).map(|g| g.snapshot_id),
                        symlink_target: Some(target.to_string()),
                        mode: status.mode.load(Ordering::Relaxed),
                    });
                }
            }
        }
        Ok(out)
    }

    pub fn replace_entries(&self, entries: &[VfsFileEntry]) -> Result<(), String> {
        let mut current = self.state.write().map_err(|e| e.to_string())?;
        // Inodes held by streams and handles survive replacement of the namespace.
        let released: usize = current
            .files
            .values()
            .filter(|f| f.opens == 0)
            .map(|f| f.data.len())
            .sum();
        let retained_bytes = current.total_bytes - released;
        let mut guard = MemoryState {
            next_ino: current.next_ino,
            devices: current.devices,
            device_generation: current.device_generation + 1,
            nodes: BTreeMap::new(),
            name_charges: BTreeMap::new(),
            files: HashMap::new(),
            extra_links: HashMap::new(),
            child_dirs: HashMap::new(),
            total_bytes: retained_bytes,
            anonymous_entries: current.anonymous_entries,
            limits: current.limits.clone(),
            ledger: current.ledger.clone(),
        };
        // Namespace replacement keeps the retained root authority. Ordinary
        // child directories and files still detach and retain their old bytes.
        guard.insert_directory("/".to_string(), current.nodes["/"].clone(), guard.ledger.reserve(0, 0, 0)?);
        guard.directory_changed("/", super::now_ms());
        for entry in entries {
            if entry.kind == VfsEntryKind::Directory {
                let norm = normalize_posix_path(&entry.path);
                if norm == "/" {
                    if let MemoryNode::Directory { mode, .. } = guard.nodes.get_mut("/").unwrap() {
                        *mode = if entry.mode != 0 { entry.mode } else { 0o40755 };
                    }
                    continue;
                }
                Self::ensure_parent_dirs_locked(&mut guard, &norm).map_err(|e| e.message)?;
                let ino = guard.allocate_ino();
                let charge = guard.reserve_name(&norm)?.or_else(|| guard.name_charges.remove(&norm)).unwrap();
                guard.insert_directory(
                    norm,
                    MemoryNode::directory(
                        ino,
                        if entry.mode != 0 { entry.mode } else { 0o40755 },
                        super::now_ms(),
                        guard.ledger.reserve(0, 0, 1)?,
                    ), charge,
                );
            }
        }
        let mut groups = HashMap::<u64, MemoryNode>::new();
        for entry in entries.iter().filter(|e| e.kind != VfsEntryKind::Directory) {
            let norm = normalize_posix_path(&entry.path);
            Self::ensure_parent_dirs_locked(&mut guard, &norm).map_err(|e| e.message)?;
            if guard.nodes.contains_key(&norm) {
                return Err("EINVAL: duplicate snapshot entry".into());
            }
            if let Some(existing) = entry.link_group.and_then(|id| groups.get(&id)) {
                let charge = guard.reserve_name(&norm)?.unwrap();
                Self::link_node(&mut guard, existing.clone(), norm, charge)?;
                continue;
            }
            if entry.kind == VfsEntryKind::File {
                Self::store_file(
                    &mut guard,
                    norm.clone(),
                    &entry.data,
                    if entry.mode != 0 {
                        entry.mode
                    } else {
                        0o100644
                    },
                )?;
            } else {
                let target = entry
                    .symlink_target
                    .clone()
                    .ok_or("EINVAL: missing symlink target")?;
                let now = super::now_ms();
                let ino = guard.allocate_ino();
                let charge = guard.reserve_name(&norm)?.unwrap();
                let status = SymlinkStatus::new(if entry.mode != 0 { entry.mode } else { 0o120777 }, now, &target, &guard.ledger)?;
                guard.insert_node(
                    norm.clone(),
                    MemoryNode::Symlink {
                        ino,
                        target: target.into(),
                        status,
                        birthtime_ms: now,
                    }, charge,
                );
            }
            if let Some(group) = entry.link_group {
                groups.insert(group, guard.nodes[&norm].clone());
            }
        }
        for (ino, mut file) in current.files.drain().filter(|(_, f)| f.opens != 0) {
            file.linked = false;
            guard.files.insert(ino, file);
        }
        for (path, node) in &current.nodes {
            if path != "/" { node.detach_directory_reads(); }
            if let MemoryNode::Symlink { status, .. } = node { status.nlink.store(0, Ordering::Relaxed); }
        }
        *current = guard;
        Ok(())
    }
}


fn timestamp_ms(value: i128) -> f64 {
    (value / 1_000_000) as f64 + (value % 1_000_000) as f64 / 1_000_000.0
}

#[cfg(test)]
mod tests {
    use super::{MemoryVfs, MemoryVfsLimits};
    use crate::vfs::fuse::*;
    use crate::vfs::fuse_runtime::*;

    #[test]
    fn file_ancestors_are_not_directories_even_through_links() {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(&fs, b"/plain", b"x", &Default::default())).unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"plain",
            b"/alias",
            &Default::default(),
        ))
        .unwrap();
        for follow_final in [true, false] {
            let options = ResolveFusePathOptions {
                follow_final,
                ..Default::default()
            };
            for path in [b"/plain/child".as_slice(), b"/alias/deep/child"] {
                assert!(
                    stat_fuse_path(&fs, path, &options)
                        .unwrap_err()
                        .starts_with("ENOTDIR:")
                );
            }
            assert!(
                stat_fuse_path(&fs, b"/absent/child", &options)
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        }
    }

    #[test]
    fn only_one_publisher_can_use_a_file_revision() {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(&fs, b"/out", b"old", &Default::default())).unwrap();
        let expected = stat_fuse_path(&fs, b"/out", &Default::default()).unwrap().revision;
        let start = std::sync::Barrier::new(2);
        let publish = |bytes: &'static [u8]| {
            let options = FusePublicationOptions {
                expected: expected.clone(),
                ..Default::default()
            };
            start.wait();
            run_fuse_future(fs.publish(
                fs.root(),
                b"out",
                Box::new(crate::commands::FuseBytesSource::new(bytes)),
                &options,
            ))
        };
        let (a, b) = std::thread::scope(|scope| {
            let first = scope.spawn(|| publish(b"first"));
            let second = publish(b"second");
            (first.join().unwrap(), second)
        });
        let (winner, stale, bytes) = if a.is_ok() {
            (a, b, b"first".as_slice())
        } else {
            (b, a, b"second".as_slice())
        };
        let entry = winner.unwrap().entry;
        assert_eq!(
            entry.stat.revision,
            stat_fuse_path(&fs, b"/out", &Default::default())
                .unwrap()
                .revision
        );
        fs.forget(entry.ino, 1).unwrap();
        assert!(stale.unwrap_err().starts_with("EAGAIN:"));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/out", &Default::default())).unwrap(),
            bytes
        );
    }

    #[test]
    fn conditional_chmod_checks_receipts_and_modifies_the_symlink_inode() {
        let fs = MemoryVfs::new().fuse();
        let opts = ResolveFusePathOptions::default();
        run_fuse_future(mkdir_fuse_path(&fs, b"/d", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/d/target",
            b"data",
            &OpenFuseOutputOptions {
                mode: Some(0o644),
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(&fs, b"target", b"/d/link", &opts)).unwrap();
        run_fuse_future(link_fuse_path(&fs, b"/d/link", b"/alias", false, &opts)).unwrap();
        let no_follow = ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        };
        let link = resolve_fuse_path(&fs, b"/d/link", &no_follow).unwrap();
        let old = FuseSetattrOptions {
            expected: link.entry.stat.revision.clone(),
            mutation: FuseMutationOptions {
                ancestors: &link.ancestors,
                ..Default::default()
            },
        };
        let mode = FuseAttributes {
            mode: Some(0o601),
            ..Default::default()
        };
        run_fuse_future(fs.setattr(link.entry.ino, &mode, None, &old)).unwrap();
        assert_eq!(
            stat_fuse_path(&fs, b"/alias", &no_follow)
                .unwrap()
                .metadata
                .mode,
            0o120601
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/d/link", &opts)
                .unwrap()
                .metadata
                .mode,
            0o100644
        );
        assert!(
            run_fuse_future(fs.setattr(link.entry.ino, &mode, None, &old))
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        run_fuse_future(rename_fuse_path(&fs, b"/d", b"/saved", false, &opts)).unwrap();
        run_fuse_future(mkdir_fuse_path(&fs, b"/d", &Default::default())).unwrap();
        let fresh = fs
            .getattr(link.entry.ino, None, &Default::default())
            .unwrap();
        let moved = FuseSetattrOptions {
            expected: fresh.revision,
            ..old
        };
        assert!(
            run_fuse_future(fs.setattr(link.entry.ino, &mode, None, &moved))
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
    }

    #[test]
    fn names_are_limited_to_255_bytes_before_publication() {
        let fs = MemoryVfs::new().fuse();
        let valid = format!("/{}a", "é".repeat(127));
        let long = format!("/{}", "é".repeat(128));
        run_fuse_future(write_fuse_file(
            &fs,
            valid.as_bytes(),
            b"original",
            &Default::default(),
        ))
        .unwrap();
        for result in [
            run_fuse_future(write_fuse_file(
                &fs,
                long.as_bytes(),
                b"x",
                &Default::default(),
            )),
            run_fuse_future(rename_fuse_path(
                &fs,
                valid.as_bytes(),
                long.as_bytes(),
                true,
                &Default::default(),
            )),
            run_fuse_future(link_fuse_path(
                &fs,
                valid.as_bytes(),
                long.as_bytes(),
                false,
                &Default::default(),
            )),
            run_fuse_future(mkdir_fuse_path(&fs, long.as_bytes(), &Default::default())).map(|_| ()),
            run_fuse_future(symlink_fuse_path(
                &fs,
                valid.as_bytes(),
                long.as_bytes(),
                &Default::default(),
            )),
        ] {
            assert!(result.unwrap_err().starts_with("ENAMETOOLONG:"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, valid.as_bytes(), &Default::default())).unwrap(),
            b"original"
        );
    }

    #[test]
    fn reads_refresh_access_times_on_retained_unlinked_files() {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(&fs, b"/f", b"hi", &Default::default())).unwrap();
        let file = fs.lookup(fs.root(), b"f", &Default::default()).unwrap();
        let handle = run_fuse_future(fs.open(
            file.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                special: None,
                write_operation: None,
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(fs.setattr(
            file.ino,
            &FuseAttributes {
                atime_ns: Some(3_000_000),
                mtime_ns: Some(8_000_000),
                ..Default::default()
            },
            None,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(fs.unlink(fs.root(), b"f", &Default::default())).unwrap();
        fs.forget(file.ino, 1).unwrap();
        assert_eq!(
            fs.read(file.ino, handle, 0, 1, &Default::default())
                .unwrap(),
            b"h"
        );
        let stat = fs
            .getattr(file.ino, Some(handle), &Default::default())
            .unwrap();
        assert!(stat.atime_ns.unwrap() > 3_000_000);
        assert_eq!(stat.mtime_ns, Some(8_000_000));
        fs.release(file.ino, handle, &Default::default()).unwrap();
    }

    #[test]
    fn directory_link_counts_follow_children_across_moves_and_removal() {
        let fs = MemoryVfs::new().fuse();
        for path in [b"/a/dir/sub".as_slice(), b"/b"] {
            run_fuse_future(mkdir_fuse_path(
                &fs,
                path,
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
        }
        let links = |p| {
            stat_fuse_path(&fs, p, &Default::default())
                .unwrap()
                .metadata
                .nlink
        };
        assert_eq!(links(b"/a"), Some(3));
        run_fuse_future(rename_fuse_path(
            &fs,
            b"/a/dir",
            b"/b/dir",
            false,
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(links(b"/a"), Some(2));
        assert_eq!(links(b"/b"), Some(3));
        assert_eq!(links(b"/b/dir"), Some(3));
        run_fuse_future(remove_fuse_path(
            &fs,
            b"/b/dir",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(links(b"/b"), Some(2));
    }

    #[test]
    fn identities_survive_moves_and_hardlink_promotion_but_not_recreation() {
        let fs = MemoryVfs::new().fuse();
        let opts = ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        };
        run_fuse_future(mkdir_fuse_path(&fs, b"/dir", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/dir/a",
            b"data",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(&fs, b"a", b"/dir/sym", &opts)).unwrap();
        run_fuse_future(link_fuse_path(&fs, b"/dir/a", b"/alias", false, &opts)).unwrap();
        let id = |p| {
            stat_fuse_path(&fs, p, &opts)
                .unwrap()
                .metadata
                .identity
                .unwrap()
        };
        let original = [id(b"/dir"), id(b"/dir/a"), id(b"/dir/sym")];
        run_fuse_future(rename_fuse_path(&fs, b"/dir", b"/moved", false, &opts)).unwrap();
        assert_eq!(
            [id(b"/moved"), id(b"/moved/a"), id(b"/moved/sym")],
            original
        );
        run_fuse_future(write_fuse_file(
            &fs,
            b"/moved/a",
            b"new",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(remove_fuse_path(&fs, b"/moved/a", &Default::default())).unwrap();
        assert_eq!(id(b"/alias"), original[1]);
        run_fuse_future(write_fuse_file(
            &fs,
            b"/moved/a",
            b"new",
            &Default::default(),
        ))
        .unwrap();
        assert_ne!(id(b"/moved/a"), original[1]);
    }

    #[test]
    fn stream_open_checks_ancestor_search_permissions() {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(mkdir_fuse_path(&fs, b"/private", &Default::default())).unwrap();
        for path in [b"/private/a".as_slice(), b"/public"] {
            run_fuse_future(write_fuse_file(&fs, path, b"payload", &Default::default())).unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &fs,
            b"/private",
            &FuseAttributes {
                mode: Some(0o600),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        for path in [b"/private/a".as_slice(), b"/private/../public"] {
            let error = run_fuse_future(read_fuse_file_stream(&fs, path, &Default::default()))
                .err()
                .unwrap();
            assert!(error.starts_with("EACCES:"), "{error}");
        }
    }

    #[test]
    fn file_and_total_byte_limits_admit_replacement_and_reclamation() {
        let fs = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: 16,
            max_file_bytes: 10,
            max_entries: 5,
            ..Default::default()
        })
        .unwrap()
        .fuse();
        let write = |p, bytes| run_fuse_future(write_fuse_file(&fs, p, bytes, &Default::default()));
        assert!(
            write(b"/big", b"0123456789A")
                .unwrap_err()
                .starts_with("EFBIG:")
        );
        write(b"/a", b"0123456789").unwrap();
        assert!(
            write(b"/b", b"01234567")
                .unwrap_err()
                .starts_with("ENOSPC:")
        );
        write(b"/a", b"0123").unwrap();
        write(b"/b", b"01234567").unwrap();
        run_fuse_future(remove_fuse_path(&fs, b"/b", &Default::default())).unwrap();
        write(b"/c", b"0123456789").unwrap();
    }

    #[test]
    fn storage_snapshots_round_trip_native_file_modes_contents_symlinks_and_hardlinks() {
        let original = MemoryVfs::new();
        let writer = original.fuse();
        run_fuse_future(mkdir_fuse_path(&writer, b"/dir", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &writer,
            b"/dir/log",
            b"first",
            &OpenFuseOutputOptions {
                mode: Some(0o750),
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &writer,
            b"/dir/log",
            b"-second",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::Append,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(link_fuse_path(
            &writer,
            b"/dir/log",
            b"/alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &writer,
            b"dir/log",
            b"/sym",
            &Default::default(),
        ))
        .unwrap();
        let restored = MemoryVfs::new();
        restored
            .replace_entries(&original.export_entries().unwrap())
            .unwrap();
        let fs = restored.fuse();
        let file = stat_fuse_path(&fs, b"/dir/log", &Default::default()).unwrap();
        let alias = stat_fuse_path(&fs, b"/alias", &Default::default()).unwrap();
        assert_eq!(file.metadata.mode & 0o7777, 0o750);
        assert_eq!(file.metadata.nlink, Some(2));
        assert_eq!(file.metadata.identity, alias.metadata.identity);
        let sym = fs.lookup(fs.root(), b"sym", &Default::default()).unwrap();
        assert_eq!(
            fs.readlink(sym.ino, &Default::default()).unwrap(),
            b"dir/log"
        );
        fs.forget(sym.ino, 1).unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/sym", &Default::default())).unwrap(),
            b"first-second"
        );
    }
    #[test]
    fn terminal_dot_rename_refusals_preserve_entries() {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(mkdir_fuse_path(&fs, b"/d", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/d/file",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        for (from, to) in [
            (b"/d/.".as_slice(), b"/absent".as_slice()),
            (b"/d/file", b"/d/.."),
        ] {
            assert!(
                run_fuse_future(rename_fuse_path(&fs, from, to, false, &Default::default()))
                    .unwrap_err()
                    .starts_with("EBUSY:")
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/d/file", &Default::default())).unwrap(),
            b"keep"
        );
        assert!(
            fs.lookup(fs.root(), b"absent", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
}
