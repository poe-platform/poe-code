mod fuse;
pub use fuse::MemoryFuse;
pub(crate) use fuse::atomic::MemoryObservation;
mod descriptor;
mod ledger;
use ledger::{Allocation, MemoryLedger, Reservation};
use descriptor::DirectoryReadState;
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
        atime_ms: f64,
        mtime_ms: f64,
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
    atime_bits: AtomicU64,
    mtime_bits: AtomicU64,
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
            atime_bits: now.to_bits().into(),
            mtime_bits: now.to_bits().into(),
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
            atime_ms: now,
            mtime_ms: now,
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
            atime_ms,
            mtime_ms,
            ctime_ms,
            revision,
            ..
        } = self
            && let Some(handle) = retained.upgrade()
        {
            let mut state = handle.lock().unwrap();
            state.path = None;
            state.generation = *generation;
            state.stat.revision = Some(*revision);
            state.stat.mode = *mode;
            state.stat.atime_ms = *atime_ms;
            state.stat.mtime_ms = *mtime_ms;
            state.stat.ctime_ms = Some(*ctime_ms);
            state.stat.nlink = Some(0);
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
    atime_ms: f64,
    mtime_ms: f64,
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
    fn set_times(&mut self, (accessed, modified): (Option<f64>, Option<f64>)) {
        if let Some(t) = accessed {
            self.atime_ms = t;
        }
        if let Some(t) = modified {
            self.mtime_ms = t;
        }
    }
}

static NEXT_LINK_GROUP: AtomicU64 = AtomicU64::new(1);
static NEXT_FS_ID: AtomicU64 = AtomicU64::new(1);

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
            mtime_ms,
            ctime_ms,
            revision,
            generation,
            ..
        }) = self.nodes.get_mut(path)
        {
            *revision += 1;
            *generation += 1;
            *mtime_ms = now;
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
                atime_ms: now,
                mtime_ms: now,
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
                atime_ms: now,
                mtime_ms: now,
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
    generation: Arc<AtomicU64>,
}

impl Default for MemoryVfs {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryVfs {
    fn rename_nodes_locked(state: &mut MemoryState, from: String, to: String, no_replace: bool) -> Result<bool, String> {
        let node = state.nodes.get(&from).ok_or("ENOENT: missing rename source")?;
        let is_dir = matches!(node, MemoryNode::Directory { .. });
        let target = state.nodes.get(&to);
        let target_dir = matches!(target, Some(MemoryNode::Directory { .. }));
        if no_replace && target.is_some() {
            return Err("EEXIST: file already exists".into());
        }
        if from == to || target.is_some_and(|other| other.ino() == node.ino()) {
            return Ok(false);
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
        Ok(true)
    }

    pub(crate) fn set_devices(&self, devices: Devices) {
        let mut state = self.state.write().unwrap();
        state.devices = devices;
        state.device_generation += 1;
        state.directory_changed("/", super::now_ms());
        self.bump_generation();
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
            generation: Arc::new(AtomicU64::new(1)),
        })
    }

    fn bump_generation(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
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
        let (kind, size, mode, atime_ms, mtime_ms, ctime, birth, ino, revision) =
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
                (kind, 0, mode, created, created, created, created, ino, None)
            } else {
                match state.nodes.get(resolved) {
                    Some(MemoryNode::File { ino }) => {
                        let file = &state.files[ino];
                        (
                            VfsEntryKind::File,
                            file.data.len(),
                            file.mode,
                            file.atime_ms,
                            file.mtime_ms,
                            file.ctime_ms,
                            file.birthtime_ms,
                            *ino,
                            Some(file.revision),
                        )
                    }
                    Some(MemoryNode::Directory {
                        ino,
                        mode,
                        atime_ms,
                        mtime_ms,
                        ctime_ms,
                        birthtime_ms,
                        revision,
                        ..
                    }) => (
                        VfsEntryKind::Directory,
                        0,
                        *mode,
                        *atime_ms,
                        *mtime_ms,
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
                    }) => (
                        VfsEntryKind::Symlink,
                        target.len(),
                        status.mode.load(Ordering::Relaxed),
                        f64::from_bits(status.atime_bits.load(Ordering::Relaxed)),
                        f64::from_bits(status.mtime_bits.load(Ordering::Relaxed)),
                        f64::from_bits(status.ctime_bits.load(Ordering::Relaxed)),
                        *birthtime_ms,
                        *ino,
                        Some(status.revision.load(Ordering::Relaxed)),
                    ),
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
            atime_ms,
            mtime_ms,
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
            file.mtime_ms = super::now_ms();
            file.status_changed(file.mtime_ms);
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
        self.bump_generation();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::SafeBashFs;

    #[test]
    fn file_ancestors_are_not_directories_even_through_links() {
        let fs = MemoryVfs::new();
        fs.write_file("/plain", b"x").unwrap();
        fs.symlink("plain", "/alias").unwrap();
        for path in ["/plain/child", "/alias/deep/child"] {
            assert!(fs.stat(path).unwrap_err().starts_with("ENOTDIR:"));
            assert!(fs.lstat(path).unwrap_err().starts_with("ENOTDIR:"));
        }
        assert!(fs.stat("/absent/child").unwrap_err().starts_with("ENOENT:"));
    }

    #[test]
    fn link_free_paths_require_the_last_symlink_name_to_be_gone() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/d").unwrap();
        fs.symlink("/missing", "/d/link").unwrap();
        fs.hard_link("/d/link", "/second").unwrap();
        let snapshot = fs.export_entries().unwrap();
        fs.rename("/d", "/renamed", false).unwrap();
        fs.remove_path("/renamed").unwrap();
        assert!(!fs.link_free_memory());
        fs.remove_one("/second", false).unwrap();
        assert!(fs.link_free_memory());
        fs.replace_entries(&snapshot).unwrap();
        assert!(!fs.link_free_memory());
        fs.write_file("/ordinary", b"data").unwrap();
        fs.rename("/ordinary", "/second", false).unwrap();
        assert!(!fs.link_free_memory());
        fs.remove_one("/d/link", false).unwrap();
        assert!(fs.link_free_memory());
    }

    #[test]
    fn mkdir_below_virtual_dev_uses_the_backing_directory() {
        let fs = MemoryVfs::new();
        fs.set_devices(Devices::Null);
        assert_eq!(
            fs.mkdir("/dev/../out", false, 0o755).unwrap_err().0,
            "ENOENT"
        );
        assert!(!fs.exists("/out"));
        fs.mkdir("/dev/sub", true, 0o700).unwrap();
        assert_eq!(fs.stat("/dev/sub").unwrap().mode & 0o777, 0o700);
        assert_eq!(fs.stat("/dev").unwrap().mode & 0o777, 0o755);
        fs.set_devices(Devices::None);
        assert_eq!(fs.stat("/dev").unwrap().mode & 0o777, 0o700);
    }

    #[test]
    fn rename_inspects_both_entries_before_rejecting_terminal_dots() {
        let fs = MemoryVfs::new();
        fs.set_devices(Devices::None);
        fs.write_file("/d/file", b"keep").unwrap();
        fs.mkdir_all("/locked").unwrap();
        fs.chmod("/locked", 0).unwrap();
        fs.symlink("/d", "/link").unwrap();
        for (from, to, reason) in [
            ("/.", "/missing/child", "ENOENT"),
            ("/d/.", "/d/file/", "ENOTDIR"),
            ("/", "/link/", "ENOTDIR"),
            ("/d/.", "/locked/..", "EACCES"),
            ("/d/.", "/absent", "EINVAL"),
            ("/d/file", "/d/..", "EINVAL"),
        ] {
            assert_eq!(
                fs.rename(from, to, false).unwrap_err().split(':').next(),
                Some(reason),
                "{from} -> {to}"
            );
        }
        assert_eq!(fs.read_file("/d/file").unwrap(), b"keep");
    }

    #[test]
    fn only_one_publisher_can_use_a_file_revision() {
        let fs = MemoryVfs::new();
        fs.write_file("/out", b"old").unwrap();
        let parent = fs.stat("/").unwrap();
        let expected = fs.stat("/out").unwrap();
        let start = std::sync::Barrier::new(2);
        let publish = |bytes: &'static [u8]| {
            start.wait();
            fs.mutate_file_conditional(
                "/out",
                &parent,
                Some(&expected),
                Some(ConditionalFileWrite {
                    bytes,
                    append: false,
                    mode: 0o666,
                    atime_ms: None,
                    mtime_ms: None,
                }),
            )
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
        assert_eq!(winner.unwrap().unwrap(), fs.stat("/out").unwrap());
        assert!(stale.unwrap_err().starts_with("EAGAIN:"));
        assert_eq!(fs.read_file("/out").unwrap(), bytes);
    }

    #[test]
    fn conditional_chmod_checks_receipts_and_modifies_the_symlink_inode() {
        let fs = MemoryVfs::new();
        fs.mkdir("/d", false, 0o755).unwrap();
        fs.write_file("/d/target", b"data").unwrap();
        fs.symlink("target", "/d/link").unwrap();
        fs.hard_link("/d/link", "/alias").unwrap();
        let dir = fs.lstat("/d").unwrap();
        let chain = [("/", fs.lstat("/").unwrap()), ("/d", dir.clone())];
        let symlink = fs.lstat("/d/link").unwrap();
        fs.chmod_conditional("/d/link", 0o601, &chain, &dir, &symlink)
            .unwrap();
        assert_eq!(fs.lstat("/alias").unwrap().mode, 0o120601);
        assert_eq!(fs.stat("/d/link").unwrap().mode, 0o100644);
        assert!(
            fs.chmod_conditional("/d/link", 0o777, &chain, &dir, &symlink)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        let target = fs.stat("/d/target").unwrap();
        fs.write_file("/d/target", b"data").unwrap();
        assert!(
            fs.chmod_conditional("/d/target", 0o777, &chain, &dir, &target)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        fs.rename("/d", "/saved", false).unwrap();
        fs.mkdir("/d", false, 0o755).unwrap();
        fs.hard_link("/saved/target", "/d/target").unwrap();
        let target = fs.stat("/d/target").unwrap();
        assert!(
            fs.chmod_conditional("/d/target", 0o777, &chain, &dir, &target)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert_eq!(fs.stat("/d/target").unwrap().mode, 0o100644);
    }

    #[test]
    fn symlink_requires_an_existing_writable_parent_before_publishing() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/real/child").unwrap();
        fs.symlink("/real/child", "/alias").unwrap();
        fs.write_file("/real/file", b"x").unwrap();
        fs.chmod("/real", 0o555).unwrap();
        let generation = fs.generation();
        for (path, reason) in [
            ("/missing/dir/link", "ENOENT: no such file or directory"),
            ("/missing/../link", "ENOENT: no such file or directory"),
            ("/alias/../link", "EACCES: permission denied"),
            ("/alias/../file", "EEXIST: file already exists"),
            ("/real/file/", "ENOTDIR: not a directory"),
            ("/new/", "ENOENT: no such file or directory"),
        ] {
            assert_eq!(
                fs.symlink("text", path),
                Err(format!("{reason}, symlink '{path}'"))
            );
            assert_eq!(fs.generation(), generation);
        }
        assert!(!fs.exists("/missing"));
        assert!(fs.lstat("/link").is_err());
        fs.chmod("/real", 0o755).unwrap();
        fs.symlink("text", "/alias/../link").unwrap();
        assert_eq!(fs.readlink("/real/link").unwrap(), "text");
    }

    #[test]
    fn names_are_limited_to_255_bytes_before_publication() {
        let fs = MemoryVfs::new();
        let valid = format!("/{}a", "é".repeat(127));
        let long = format!("/{}", "é".repeat(128));
        fs.write_file(&valid, b"original").unwrap();
        fs.symlink(&long, "/alias").unwrap();
        let rev = fs.patch_revision(&long).unwrap();
        for result in [
            fs.write_file(&long, b"x"),
            fs.write_file("/alias", b"x"),
            fs.create_file(&long, b"x", 0o644),
            fs.rename(&valid, &long, true),
            fs.hard_link(&valid, &long),
            fs.mkdir_all(&long),
            fs.symlink(&valid, &long),
            fs.patch_file(&format!("{long}/child"), Some(b"x"), rev)
                .map(|_| ()),
        ] {
            assert!(result.unwrap_err().starts_with("ENAMETOOLONG:"));
        }
        let mut entries = fs.export_entries().unwrap();
        entries[0].path = long;
        assert!(
            fs.replace_entries(&entries)
                .unwrap_err()
                .starts_with("ENAMETOOLONG:")
        );
        assert_eq!(fs.read_file(&valid).unwrap(), b"original");
        assert_eq!(fs.patch_revision(&valid).unwrap(), rev);
    }

    #[test]
    fn reads_refresh_access_times_only_after_admission() {
        let fs = MemoryVfs::new();
        fs.write_file("/d/f", b"hi").unwrap();
        fs.set_times("/d", Some(1.0), Some(7.0)).unwrap();
        fs.set_times("/d/f", Some(2.0), Some(8.0)).unwrap();
        let handle = fs.retain_file("/d/f").unwrap();
        assert!(fs.directory_entries("/d", 0).is_err());
        assert_eq!(fs.stat("/d").unwrap().atime_ms, 1.0);
        fs.directory_entries("/d", 1).unwrap();
        assert!(fs.stat("/d").unwrap().atime_ms > 1.0);
        assert_eq!(fs.stat("/d/f").unwrap().atime_ms, 2.0);
        fs.read_file("/d/f").unwrap();
        assert!(handle.stat().atime_ms > 2.0);
        fs.set_times("/d/f", Some(3.0), None).unwrap();
        fs.remove_one("/d/f", false).unwrap();
        assert_eq!(handle.read(0, 1), b"h");
        assert!(handle.stat().atime_ms > 3.0);
        assert_eq!(handle.stat().mtime_ms, 8.0);
    }

    #[test]
    fn concurrent_exclusive_creates_publish_only_one_writer() {
        let fs = MemoryVfs::new();
        let gate = std::sync::Barrier::new(4);
        let winner = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..4u8)
                .map(|n| {
                    let (fs, gate) = (&fs, &gate);
                    scope.spawn(move || {
                        gate.wait();
                        (n, fs.create_file("/dst", &[n], 0o600))
                    })
                })
                .collect();
            let mut winners = Vec::new();
            for job in jobs {
                let (n, result) = job.join().unwrap();
                match result {
                    Ok(()) => winners.push(n),
                    Err(e) => assert!(e.starts_with("EEXIST:")),
                }
            }
            assert_eq!(winners.len(), 1);
            winners[0]
        });
        assert_eq!(fs.read_file("/dst").unwrap(), [winner]);
        assert_eq!(fs.stat("/dst").unwrap().mode & 0o777, 0o600);
    }

    #[test]
    fn directory_link_counts_follow_children_across_moves_and_removal() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/a/dir/sub").unwrap();
        fs.mkdir_all("/b").unwrap();
        assert_eq!(fs.stat("/a").unwrap().nlink, Some(3));
        fs.rename("/a/dir", "/b/dir", false).unwrap();
        assert_eq!(fs.stat("/a").unwrap().nlink, Some(2));
        assert_eq!(fs.stat("/b").unwrap().nlink, Some(3));
        assert_eq!(fs.stat("/b/dir").unwrap().nlink, Some(3));
        fs.remove_path("/b/dir").unwrap();
        assert_eq!(fs.stat("/b").unwrap().nlink, Some(2));
    }

    #[test]
    fn identities_survive_moves_and_hardlink_promotion_but_not_recreation() {
        let fs = MemoryVfs::new();
        fs.write_file("/dir/a", b"data").unwrap();
        fs.symlink("a", "/dir/sym").unwrap();
        fs.hard_link("/dir/a", "/alias").unwrap();
        let id = |path| fs.lstat(path).unwrap().identity.unwrap();
        let original = [id("/dir"), id("/dir/a"), id("/dir/sym")];
        fs.rename("/dir", "/moved", false).unwrap();
        assert_eq!([id("/moved"), id("/moved/a"), id("/moved/sym")], original);
        fs.write_file("/moved/a", b"new").unwrap();
        fs.remove_path("/moved/a").unwrap();
        assert_eq!(id("/alias"), original[1]);
        fs.write_file("/moved/a", b"new").unwrap();
        assert_ne!(id("/moved/a"), original[1]);
    }

    #[test]
    fn patch_publication_cannot_follow_a_replaced_parent_or_unlink_a_replacement() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/original").unwrap();
        fs.write_file("/outside/file", b"keep").unwrap();
        let rev = fs.patch_revision("/original/file").unwrap();
        fs.remove_path("/original").unwrap();
        fs.symlink("/outside", "/original").unwrap();
        assert!(fs.patch_file("/original/file", Some(b"bad"), rev).is_err());
        assert!(fs.patch_file("/original/file", None, rev).is_err());
        assert_eq!(fs.read_file("/outside/file").unwrap(), b"keep");

        let rev = fs.patch_revision("/outside/file").unwrap();
        fs.write_file("/outside/file", b"new").unwrap();
        assert!(fs.patch_file("/outside/file", None, rev).is_err());
        assert_eq!(fs.read_file("/outside/file").unwrap(), b"new");
    }

    #[test]
    fn replacing_a_file_entry_keeps_old_readers_and_links_and_rejects_stale_writes() {
        let fs = MemoryVfs::new();
        fs.write_file("/out", b"old").unwrap();
        let reader = fs.open_read_file("/out", false).unwrap();
        let revision = fs.generation();
        fs.hard_link("/out", "/alias").unwrap();
        assert!(
            fs.replace_file_entry("/out", b"stale", revision)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        fs.replace_file_entry("/out", b"new", fs.generation())
            .unwrap();
        assert_eq!(fs.read_file("/alias").unwrap(), b"old");
        fs.remove_one("/alias", false).unwrap();
        assert_eq!(reader.read(0, 3).unwrap(), b"old");
        assert_eq!(fs.read_file("/out").unwrap(), b"new");
    }

    #[test]
    fn backup_replacement_snapshots_fresh_inodes_without_retargeting_retained_writers() {
        for linked in [false, true] {
            let fs = MemoryVfs::new();
            fs.write_file("/file", b"old").unwrap();
            fs.chmod("/file", 0o640).unwrap();
            fs.set_mtime("/file", 123).unwrap();
            fs.write_file("/backup", b"keep").unwrap();
            if linked {
                fs.hard_link("/file", "/alias").unwrap();
            }
            let original = fs.stat("/file").unwrap();
            let old_backup = fs.stat("/backup").unwrap();
            let writer = fs.retain_file("/file").unwrap();
            let backup_writer = fs.retain_file("/backup").unwrap();
            let version = fs.generation();
            fs.replace_file_with_backup("/file", b"new", version, "/backup", version)
                .unwrap();
            let backup = fs.stat("/backup").unwrap();
            let edited = fs.stat("/file").unwrap();
            assert_ne!(backup.identity, original.identity);
            assert_ne!(backup.identity, old_backup.identity);
            assert_ne!(edited.identity, original.identity);
            assert_ne!(edited.identity, backup.identity);
            assert_eq!(backup.mode, original.mode);
            assert_eq!(backup.mtime_ms, original.mtime_ms);
            assert_eq!(writer.stat().nlink, Some(usize::from(linked)));
            assert_eq!(backup_writer.stat().nlink, Some(0));
            assert_eq!(writer.read(0, 3), b"old");
            assert_eq!(backup_writer.read(0, 4), b"keep");
            assert_eq!(fs.state.read().unwrap().total_bytes, 13);
            assert!(
                fs.commit_file_edit("/backup", &original, b"old", b"bad", true)
                    .unwrap_err()
                    .starts_with("EAGAIN:")
            );
            writer.write(Some(0), b"bad").unwrap();
            backup_writer.write(Some(0), b"lost").unwrap();
            assert_eq!(writer.read(0, 3), b"bad");
            assert_eq!(backup_writer.read(0, 4), b"lost");
            assert_eq!(fs.read_file("/file").unwrap(), b"new");
            assert_eq!(fs.read_file("/backup").unwrap(), b"old");
            if linked {
                assert_eq!(fs.read_file("/alias").unwrap(), b"bad");
            }
            drop(writer);
            drop(backup_writer);
            assert_eq!(
                fs.state.read().unwrap().total_bytes,
                if linked { 9 } else { 6 }
            );
        }
    }

    #[test]
    fn backup_replacement_admits_both_fresh_files_before_effects() {
        for limit in ["bytes", "entries", "file-size"] {
            let fs = MemoryVfs::new();
            fs.write_file("/file", b"old").unwrap();
            fs.write_file("/backup", b"keep").unwrap();
            let original = fs.stat("/file").unwrap();
            let backup = fs.stat("/backup").unwrap();
            match limit {
                "bytes" => fs.set_max_total_bytes(10),
                "entries" => {
                    let entries = fs.state.read().unwrap().entry_count();
                    fs.set_max_entries(entries + 1);
                }
                _ => fs.set_max_file_bytes(2),
            }
            let version = fs.generation();
            let error = fs
                .replace_file_with_backup("/file", b"x", version, "/backup", version)
                .unwrap_err();
            assert!(
                error.starts_with(if limit == "file-size" {
                    "EFBIG:"
                } else {
                    "ENOSPC:"
                }),
                "{limit}: {error}"
            );
            assert_eq!(fs.stat("/file").unwrap().identity, original.identity);
            assert_eq!(fs.stat("/backup").unwrap().identity, backup.identity);
            assert_eq!(fs.read_file("/file").unwrap(), b"old");
            assert_eq!(fs.read_file("/backup").unwrap(), b"keep");
            assert_eq!(fs.generation(), version);
            assert_eq!(fs.state.read().unwrap().total_bytes, 7);
        }
    }

    #[test]
    fn backup_replacement_rejects_stale_and_over_budget_edits_before_replacing_either_name() {
        let fs = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: 8,
            ..Default::default()
        }).unwrap();
        fs.write_file("/file", b"old").unwrap();
        let stale = fs.generation();
        fs.write_file("/backup", b"keep").unwrap();
        let current = fs.generation();
        for (bytes, source, backup, error) in [
            (b"x".as_slice(), stale, current, "EAGAIN"),
            (b"x", current, stale, "EAGAIN"),
            (b"new", current, current, "ENOSPC"),
        ] {
            assert!(
                fs.replace_file_with_backup("/file", bytes, source, "/backup", backup)
                    .unwrap_err()
                    .starts_with(error)
            );
            assert_eq!(fs.read_file("/file").unwrap(), b"old");
            assert_eq!(fs.read_file("/backup").unwrap(), b"keep");
        }
    }

    #[test]
    fn publication_cleanup_preserves_replacements_and_unrelated_files() {
        let fs = MemoryVfs::new();
        let a = fs
            .publish_file("/a", b"same", &[], fs.generation())
            .unwrap();
        let b = fs
            .publish_file("/b", b"other", &[], fs.generation())
            .unwrap();
        fs.remove_path("/a").unwrap();
        fs.write_file("/a", b"same").unwrap();
        assert!(!fs.remove_published("/a", a).unwrap());
        assert!(fs.remove_published("/b", b).unwrap());
        assert_eq!(fs.read_file("/a").unwrap(), b"same");
        assert!(!fs.exists("/b"));
        for change in ["chmod", "mtime", "link"] {
            let stamp = fs
                .publish_file("/a", b"revision", &[], fs.generation())
                .unwrap();
            match change {
                "chmod" => fs.chmod("/a", 0o600).unwrap(),
                "mtime" => fs.set_mtime("/a", 10).unwrap(),
                _ => fs.hard_link("/a", "/linked").unwrap(),
            }
            assert!(!fs.remove_published("/a", stamp).unwrap(), "{change}");
        }
    }

    #[test]
    fn conditional_edits_leave_original_on_quota_failure_and_update_hardlinks_in_place() {
        let fs = MemoryVfs::new();
        fs.write_file("/f", b"abc").unwrap();
        let original = fs.stat("/f").unwrap();
        fs.set_max_total_bytes(5);
        assert!(
            fs.commit_file_edit("/f", &original, b"abc", b"def", false)
                .unwrap_err()
                .starts_with("ENOSPC:")
        );
        assert_eq!(fs.stat("/f").unwrap().identity, original.identity);
        assert_eq!(fs.read_file("/f").unwrap(), b"abc");
        fs.hard_link("/f", "/alias").unwrap();
        assert!(
            fs.commit_file_edit("/f", &original, b"abc", b"stale", true)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        let linked = fs.stat("/f").unwrap();
        fs.commit_file_edit("/f", &linked, b"abc", b"def", true)
            .unwrap();
        assert_eq!(fs.read_file("/alias").unwrap(), b"def");
        assert_eq!(fs.stat("/alias").unwrap().identity, original.identity);
    }

    #[test]
    fn split_volumes_must_all_fit_in_the_staging_directory_before_replacement() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/scratch").unwrap();
        fs.write_file("/a.z01", b"old").unwrap();
        let used = fs.state.read().unwrap().entry_count();
        fs.set_max_entries(used + 5); // three private directories and three files need six slots
        let files = ["/a.z01", "/a.z02", "/a.zip"]
            .map(|p| (p.to_string(), vec![1], 0o644))
            .to_vec();
        let error = fs
            .publish_zip_volumes(files, &[], Some(("/scratch", 0)), fs.generation())
            .unwrap_err();
        assert!(error.starts_with("ENOSPC:"), "{error}");
        assert_eq!(fs.read_file("/a.z01").unwrap(), b"old");
        assert!(fs.read_dir("/scratch").unwrap().is_empty());
        assert!(!fs.exists("/a.z02") && !fs.exists("/a.zip"));
    }

    #[test]
    fn file_streams_check_ancestor_search_permissions_before_opening() {
        let fs = MemoryVfs::new();
        fs.mkdir_all("/private").unwrap();
        fs.write_file("/private/a", b"hidden").unwrap();
        fs.write_file("/public", b"visible").unwrap();
        fs.chmod("/private", 0o600).unwrap();
        for path in ["/private/a", "/private/../public"] {
            assert!(
                fs.open_chunks(path)
                    .err()
                    .is_some_and(|e| e.starts_with("EACCES:")),
                "{path}"
            );
        }
    }

    #[test]
    fn file_streams_retain_one_version_without_charging_old_bytes_to_logical_capacity() {
        let fs = MemoryVfs::new();
        fs.write_file("/file", b"abcd").unwrap();
        fs.hard_link("/file", "/alias").unwrap();
        let mut first = fs
            .open_chunks_sized("/file", std::num::NonZeroUsize::new(2).unwrap())
            .unwrap();
        let second = fs.open_chunks("/alias").unwrap();
        let mut chunk = Vec::new();
        first(&mut chunk).unwrap();
        assert_eq!(chunk, b"ab");
        fs.set_max_total_bytes(4);
        fs.write_file("/alias", b"wxyz").unwrap();
        first(&mut chunk).unwrap();
        assert_eq!(chunk, b"cd");
        assert_eq!(fs.read_file("/file").unwrap(), b"wxyz");
        first(&mut chunk).unwrap(); // EOF releases this reader's allocation.
        assert!(chunk.is_empty());
        assert!(
            fs.write_file("/new", b"x")
                .unwrap_err()
                .starts_with("ENOSPC")
        );
        let entries = fs.export_entries().unwrap();
        fs.replace_entries(&[]).unwrap(); // The old inode and snapshot are still pinned.
        assert!(
            fs.write_file("/new", b"x")
                .unwrap_err()
                .starts_with("ENOSPC")
        );
        drop(second);
        fs.replace_entries(&entries).unwrap();
        fs.set_max_total_bytes(8);
        fs.write_file("/new", b"more").unwrap();
    }

    #[test]
    fn descriptor_edits_detach_file_streams_without_changing_descriptor_identity() {
        let fs = MemoryVfs::new();
        fs.write_file("/f", b"abcd").unwrap();
        let descriptor = fs.retain_file("/f").unwrap();
        let mut stream = fs.open_chunks("/f").unwrap();
        fs.set_max_total_bytes(4);
        descriptor.write(Some(1), b"X").unwrap();
        descriptor.truncate(2).unwrap();
        descriptor.write(Some(1), b"X").unwrap();
        let mut original = Vec::new();
        stream(&mut original).unwrap();
        assert_eq!(original, b"abcd");
        assert_eq!(descriptor.read(0, 10), b"aX");
        drop(stream);
        descriptor.write(None, b"12").unwrap();
    }

    #[test]
    fn memory_vfs_enforces_max_file_bytes_max_total_bytes_and_max_entries() {
        let vfs = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: 16,
            max_file_bytes: 10,
            max_entries: 5,
            max_symlink_hops: 32,
            ..Default::default()
        }).unwrap();
        vfs.mkdir_all("/work").unwrap();

        // Per-file limit (10 bytes)
        let too_big = vfs.write_file("/work/big.txt", b"0123456789A");
        assert!(too_big.unwrap_err().contains("EFBIG"));

        // Within per-file and total limit
        vfs.write_file("/work/a.txt", b"0123456789").unwrap();
        // Exceeds total limit (10 + 8 > 16)
        let no_space = vfs.write_file("/work/b.txt", b"01234567");
        assert!(no_space.unwrap_err().contains("ENOSPC"));

        // Overwriting existing file reclaims its old bytes
        vfs.write_file("/work/a.txt", b"0123").unwrap();
        vfs.write_file("/work/b.txt", b"01234567").unwrap();

        // Unlinking reclaims space and entry count
        vfs.remove("/work/b.txt", false).unwrap();
        vfs.write_file("/work/c.txt", b"0123456789").unwrap();
    }

    #[test]
    fn memory_vfs_dev_virtual_devices_null_zero_random_urandom() {
        let vfs = MemoryVfs::new();
        vfs.mkdir_all("/dev").unwrap();
        vfs.write_file("/dev/null", b"").unwrap();
        vfs.write_file("/dev/zero", b"").unwrap();
        vfs.write_file("/dev/random", b"").unwrap();
        vfs.write_file("/dev/urandom", b"").unwrap();

        // Writing to /dev/null discards bytes
        vfs.write_file("/dev/null", b"discarded payload").unwrap();
        assert_eq!(vfs.read_file("/dev/null").unwrap(), b"");

        // Reading /dev/zero returns NUL bytes
        let zeros = vfs.read_file("/dev/zero").unwrap();
        assert!(!zeros.is_empty());
        assert!(zeros.iter().all(|&b| b == 0));

        // Reading /dev/urandom returns bytes from the host entropy source
        let rand_bytes = vfs.read_file("/dev/urandom").unwrap();
        assert!(!rand_bytes.is_empty());
        assert!(rand_bytes.iter().any(|&b| b != 0));
    }

    #[test]
    fn memory_vfs_symlinks_permissions_rename_and_copy() {
        let vfs = MemoryVfs::new();
        vfs.mkdir_all("/a/b").unwrap();
        vfs.write_file("/a/b/orig.txt", b"hello vfs").unwrap();
        vfs.chmod("/a/b/orig.txt", 0o750).unwrap();
        let st = vfs.stat("/a/b/orig.txt").unwrap();
        assert_eq!(st.mode & 0o777, 0o750);

        vfs.symlink("/a/b/orig.txt", "/a/link.txt").unwrap();
        assert_eq!(
            SafeBashFs::readlink(&vfs, "/a/link.txt").unwrap(),
            "/a/b/orig.txt"
        );
        assert_eq!(vfs.read_file("/a/link.txt").unwrap(), b"hello vfs");
        assert_eq!(vfs.list_dir("/a/b").unwrap(), vec!["orig.txt"]);
        let exported = vfs.export_entries().unwrap();
        assert!(exported.iter().any(|e| e.path == "/a/b/orig.txt"));
    }

    #[test]
    fn memory_vfs_append_and_replace_entries_roundtrip() {
        let vfs = MemoryVfs::new();
        vfs.mkdir_all("/logs").unwrap();
        vfs.write_file("/logs/app.log", b"line1\n").unwrap();
        vfs.set_times("/logs/app.log", Some(-123.5), None).unwrap();
        vfs.append_file("/logs/app.log", b"line2\n").unwrap();
        assert_eq!(vfs.stat("/logs/app.log").unwrap().atime_ms, -123.5);
        assert_eq!(vfs.read_file("/logs/app.log").unwrap(), b"line1\nline2\n");
        let snap = vfs.export_entries().unwrap();
        let vfs2 = MemoryVfs::new();
        vfs2.replace_entries(&snap).unwrap();
        assert_eq!(vfs2.read_file("/logs/app.log").unwrap(), b"line1\nline2\n");
    }
}
