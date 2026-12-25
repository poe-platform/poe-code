mod copy_up;
mod cleanup;
mod restore;
mod materialize;
mod create;
mod link;
mod links;
mod metadata;
mod publication;
mod removal;
mod rename;
mod namespace;
mod origin;
use crate::CancellationToken;
use crate::vfs::fuse::*;
use crate::vfs::{EntryIdentity, VfsEntryKind};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(Clone)]
struct Node {
    parent: Option<u64>,
    name: Vec<u8>,
    upper: Option<FuseInode>,
    lower: Option<FuseInode>,
    boundary: Option<u64>,
    references: u64,
    opens: u64,
    closing: u64,
    dependents: u64,
    pending: u64,
    children: HashMap<Vec<u8>, u64>,
    version: u64,
    directory_layers: [Option<FuseRevision>; 2],
}
impl Node {
    fn selected(&self) -> (usize, FuseInode) {
        self.upper
            .map(|ino| (0, ino))
            .or_else(|| self.lower.map(|ino| (1, ino)))
            .unwrap()
    }
}
#[derive(Clone, Copy)]
struct File {
    node: u64,
    layer: usize,
    ino: FuseInode,
    fh: FuseFileHandle,
}
#[derive(Clone, Copy, Default)]
struct Cursor {
    ordinal: u64,
    phase: usize,
    offset: u64,
    checkpoint: u64,
    distance: u64,
    window: u64,
}
impl Cursor {
    fn next_layer(&mut self) {
        *self = Self {
            phase: self.phase + 1,
            ordinal: self.ordinal,
            ..Self::default()
        };
    }
    fn advance(&mut self, cookie: u64) -> Result<(), String> {
        if cookie == 0 || cookie == self.offset || cookie == self.checkpoint {
            return Err("EIO: cycling overlay backing cookie".into());
        }
        // Brent cycle detection keeps directory traversal memory bounded,
        // including when all lower entries are hidden by the upper layer.
        if self.distance == self.window {
            self.checkpoint = cookie;
            self.window = self.window.saturating_mul(2).max(1);
            self.distance = 0;
        }
        self.distance += 1;
        self.offset = cookie;
        Ok(())
    }
}
#[derive(Clone)]
struct Directory {
    node: u64,
    generation: u64,
    layers: [Option<(FuseInode, FuseDirectoryHandle)>; 2],
    cursor: Cursor,
    checkpoints: VecDeque<Cursor>,
    high_water: u64,
}
enum Held {
    File(File, FuseReleaseOptions),
    Directory(Directory),
}
impl Held {
    fn node(&self) -> u64 {
        match self {
            Self::File(file, _) => file.node,
            Self::Directory(dir) => dir.node,
        }
    }
}
struct Borrow {
    count: u64,
    retired: Option<Held>,
}
#[derive(Default)]
struct State {
    next: u64,
    generation: u64,
    whiteouts: HashMap<Vec<Vec<u8>>, usize>,
    whiteout_bytes: usize,
    removing: Vec<Vec<Vec<u8>>>,
    nodes: HashMap<u64, Node>,
    origins: HashMap<u64, origin::Origin>,
    files: HashMap<u64, File>,
    directories: HashMap<u64, Directory>,
    operations: HashMap<u64, CancellationToken>,
    borrowed: HashMap<u64, Borrow>,
    failure: Option<String>,
    mutating: Option<CancellationToken>,
    copying: bool,
    copies: Vec<materialize::Copy>,
    abandoned_copies: Vec<materialize::Copy>,
    cleanups: HashMap<u64, Arc<cleanup::Cleanup>>,
    failed_cleanups: Vec<Arc<dyn FuseTreeCleanup>>,
    restores: HashMap<u64, Arc<restore::Restore>>,
    destroying: bool,
    destroyed: Option<Result<(), String>>,
}

/// A retained inode view of an upper layer and its borrowed lower layer.
pub struct OverlayFuse {
    shared: Arc<Shared>,
}
struct Shared {
    scope: u64,
    layers: [Arc<dyn FuseFileSystem>; 2],
    state: Mutex<State>,
    closing: AtomicBool,
    abort: CancellationToken,
    destroyed: CancellationToken,
}
impl State {
    fn allocate(&mut self) -> Result<u64, String> {
        self.next = self
            .next
            .checked_add(1)
            .ok_or("ENOSPC: overlay token capacity exceeded")?;
        Ok(self.next)
    }
}
struct Completion<'a> {
    fs: &'a OverlayFuse,
    id: u64,
}
impl Drop for Completion<'_> {
    fn drop(&mut self) {
        let mut state = self.fs.shared.state.lock().unwrap_or_else(|p| p.into_inner());
        if std::thread::panicking() {
            state
                .failure
                .get_or_insert("EIO: overlay operation interrupted".into());
        }
        let done = state.operations.remove(&self.id).unwrap();
        drop(state);
        done.cancel();
    }
}
struct Operation<'a> {
    completion: Completion<'a>,
    pins: Vec<u64>,
    handle: Option<u64>,
}
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        let fs = self.completion.fs;
        let (held, mut retired) = {
            let mut state = fs.shared.state.lock().unwrap();
            for id in &self.pins {
                state.nodes.get_mut(id).unwrap().pending -= 1;
            }
            let held = self.handle.and_then(|handle| {
                let borrowed = state.borrowed.get_mut(&handle).unwrap();
                borrowed.count -= 1;
                if borrowed.count == 0 {
                    state.borrowed.remove(&handle).unwrap().retired
                } else {
                    None
                }
            });
            let mut retired = Vec::new();
            for id in &self.pins {
                fs.collect(&mut state, *id, &mut retired);
            }
            (held, retired)
        };
        if let Some(held) = held {
            fs.record(fs.close_backing(&held));
            let mut state = fs.shared.state.lock().unwrap();
            state.nodes.get_mut(&held.node()).unwrap().closing -= 1;
            fs.collect(&mut state, held.node(), &mut retired);
        }
        fs.record(fs.forget_backing(retired));
    }
}
// A lookup acquired inside a queued mutation must retire even when its future
// is dropped or destroy has already stopped public admission.
struct Lookup<'a> {
    fs: &'a OverlayFuse,
    ino: FuseInode,
}
impl Drop for Lookup<'_> {
    fn drop(&mut self) {
        let mut state = self.fs.shared.state.lock().unwrap();
        state.nodes.get_mut(&self.ino.id).unwrap().references -= 1;
        let mut retired = Vec::new();
        self.fs.collect(&mut state, self.ino.id, &mut retired);
        drop(state);
        self.fs.record(self.fs.forget_backing(retired));
    }
}

struct Destruction<'a> {
    fs: &'a OverlayFuse,
    result: Result<(), String>,
}
impl Drop for Destruction<'_> {
    fn drop(&mut self) {
        self.fs
            .shared.state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .destroyed = Some(self.result.clone());
        self.fs.shared.destroyed.cancel();
    }
}
impl OverlayFuse {
    pub fn new(
        lower: Arc<dyn FuseFileSystem>,
        upper: Arc<dyn FuseFileSystem>,
    ) -> Result<Self, String> {
        if Arc::ptr_eq(&lower, &upper) {
            return Err("EINVAL: overlay layers must be distinct".into());
        }
        let roots = [upper.root(), lower.root()];
        for (layer, root) in [(&upper, roots[0]), (&lower, roots[1])] {
            if layer
                .getattr(root, None, &Default::default())?
                .metadata
                .kind
                != VfsEntryKind::Directory
            {
                return Err("ENOTDIR: overlay layer root must be a directory".into());
            }
        }
        let mut state = State {
            next: 1,
            ..Default::default()
        };
        state.nodes.insert(
            1,
            Node {
                parent: None,
                name: Vec::new(),
                upper: Some(roots[0]),
                lower: Some(roots[1]),
                boundary: None,
                references: 0,
                opens: 0,
                closing: 0,
                dependents: 0,
                pending: 0,
                children: HashMap::new(),
                version: 0,
                directory_layers: [None, None],
            },
        );
        Ok(Self { shared: Arc::new(Shared {
            scope: next_fuse_scope(),
            layers: [upper, lower],
            state: Mutex::new(state),
            closing: AtomicBool::new(false),
            abort: CancellationToken::new(),
            destroyed: CancellationToken::new(),
        }) })
    }
    fn inode(&self, id: u64) -> FuseInode {
        FuseInode {
            scope: self.shared.scope,
            id,
        }
    }
    fn node<'a>(&self, state: &'a State, ino: FuseInode) -> Result<&'a Node, String> {
        let node = state
            .nodes
            .get(&ino.id)
            .filter(|_| ino.scope == self.shared.scope)
            .ok_or("EBADF: foreign or retired overlay inode")?;
        if ino.id != 1 && node.references == 0 && node.opens == 0 && node.dependents == 0 {
            return Err("EBADF: overlay inode no longer retained".into());
        }
        Ok(node)
    }
    fn live(&self) -> Result<MutexGuard<'_, State>, String> {
        let state = self
            .shared.state
            .lock()
            .map_err(|_| "EIO: overlay state poisoned")?;
        if self.shared.closing.load(Ordering::Acquire) {
            return Err("EBADF: overlay destroyed".into());
        }
        Ok(state)
    }
    fn operation<'a>(
        &'a self,
        state: &mut State,
        mut pins: Vec<FuseInode>,
        handle: Option<u64>,
    ) -> Result<Operation<'a>, String> {
        pins.sort_unstable_by_key(|ino| ino.id);
        pins.dedup();
        for ino in &pins {
            self.node(state, *ino)?;
        }
        let id = state.allocate()?;
        for ino in &pins {
            state.nodes.get_mut(&ino.id).unwrap().pending += 1;
        }
        state.operations.insert(id, CancellationToken::new());
        if let Some(handle) = handle {
            state
                .borrowed
                .entry(handle)
                .or_insert(Borrow {
                    count: 0,
                    retired: None,
                })
                .count += 1;
        }
        Ok(Operation {
            completion: Completion { fs: self, id },
            pins: pins.into_iter().map(|ino| ino.id).collect(),
            handle,
        })
    }
    fn admit(&self, ino: FuseInode) -> Result<(Node, Operation<'_>), String> {
        let mut state = self.live()?;
        let node = self.node(&state, ino)?.clone();
        let operation = self.operation(&mut state, vec![ino], None)?;
        Ok((node, operation))
    }
    fn file(&self, ino: FuseInode, fh: FuseFileHandle) -> Result<(File, Operation<'_>), String> {
        if fh.scope != self.shared.scope {
            return Err("EBADF: foreign overlay file handle".into());
        }
        let mut state = self.live()?;
        self.node(&state, ino)?;
        let file = *state
            .files
            .get(&fh.id)
            .filter(|file| file.node == ino.id)
            .ok_or("EBADF: invalid overlay file handle")?;
        let operation = self.operation(&mut state, vec![ino], Some(fh.id))?;
        Ok((file, operation))
    }
    fn collect(&self, state: &mut State, id: u64, retired: &mut Vec<Node>) {
        let Some(node) = state.nodes.get(&id) else {
            return;
        };
        if id == 1
            || state.origins.contains_key(&id)
            || node.references != 0
            || node.opens != 0
            || node.closing != 0
            || node.dependents != 0
            || node.pending != 0
        {
            return;
        }
        let node = state.nodes.remove(&id).unwrap();
        if let Some(parent) = node.parent {
            let owner = state.nodes.get_mut(&parent).unwrap();
            if owner.children.get(&node.name) == Some(&id) {
                owner.children.remove(&node.name);
            }
            owner.dependents -= 1;
        }
        let parent = node.parent;
        retired.push(node);
        if let Some(parent) = parent {
            self.collect(state, parent, retired);
        }
    }
    fn forget_backing(&self, nodes: Vec<Node>) -> Result<(), String> {
        let mut result = Ok(());
        for node in nodes {
            for (layer, ino) in [node.upper, node.lower].into_iter().enumerate() {
                if let Some(ino) = ino {
                    let next = self.shared.layers[layer].forget(ino, 1);
                    result = result.and(next);
                }
            }
        }
        result
    }
    fn record(&self, result: Result<(), String>) {
        if let Err(reason) = result {
            self.shared.state.lock().unwrap().failure.get_or_insert(reason);
        }
    }
    fn close_backing(&self, held: &Held) -> Result<(), String> {
        match held {
            Held::File(file, options) => self.shared.layers[file.layer].release(file.ino, file.fh, options),
            Held::Directory(dir) => {
                let mut result = Ok(());
                for (layer, held) in dir.layers.iter().enumerate() {
                    if let Some((ino, dh)) = held {
                        let next = self.shared.layers[layer].releasedir(*ino, *dh);
                        result = result.and(next);
                    }
                }
                result
            }
        }
    }
    fn retire_handle(
        &self,
        mut state: MutexGuard<'_, State>,
        id: u64,
        held: Held,
    ) -> Result<(), String> {
        {
            let node = state.nodes.get_mut(&held.node()).unwrap();
            node.opens -= 1;
            node.closing += 1;
            if let Some(borrowed) = state.borrowed.get_mut(&id) {
                borrowed.retired = Some(held);
                return Ok(());
            }
        }
        drop(state);
        let result = self.close_backing(&held);
        let retired = {
            let mut state = self.shared.state.lock().unwrap();
            state.nodes.get_mut(&held.node()).unwrap().closing -= 1;
            let mut retired = Vec::new();
            self.collect(&mut state, held.node(), &mut retired);
            retired
        };
        let cleanup = self.forget_backing(retired);
        if result.is_err() {
            self.record(cleanup);
            result
        } else {
            cleanup
        }
    }
    fn qualify(&self, id: u64, layer: usize, mut stat: FuseStat, options: &FuseOptions<'_>) -> Result<FuseStat, String> {
        let node = self.shared.state.lock().unwrap().nodes[&id].clone();
        let upper = &self.shared.layers[0];
        let atomic = upper.supports_atomic_observations() && self.shared.layers[1].supports_atomic_observations();
        let upper_stat = if layer == 0 { Some(stat.clone()) }
            else if upper.supports_atomic_observations() {
                Some(upper.getattr(upper.root(), None, &Default::default())?)
            } else { None };
        let directory = stat.metadata.kind == VfsEntryKind::Directory;
        stat.conditional_removal = directory && atomic && upper_stat.as_ref().is_some_and(|st| st.conditional_removal);
        stat.snapshot_rmdir = false;
        stat.tree_removal = false;
        stat.tree_cleanup = directory && upper_stat.as_ref().is_some_and(|st| st.tree_cleanup);
        stat.anonymous_files = directory && upper_stat.as_ref().is_some_and(|st| st.anonymous_files);
        stat.atomic_publication = directory && (node.lower.is_none() || atomic) && upper_stat.as_ref().is_some_and(|st| st.atomic_publication);
        stat.preserve_identity_publication = upper_stat.as_ref().is_some_and(|st| st.preserve_identity_publication)
            && (layer == 0 || directory || stat.metadata.nlink == Some(1) && node.opens == 0);
        if stat.metadata.kind == VfsEntryKind::Directory {
            let mut layers = [None, None];
            layers[layer] = stat.revision.clone();
            if layer == 0 && let Some(lower) = node.lower {
                layers[1] = self.shared.layers[1].getattr(lower, None, &Default::default())?.revision;
            }
            let mut changed = false;
            for (side, current) in layers.iter().enumerate() {
                match (&node.directory_layers[side], current) {
                    (None, None) => {}
                    (Some(expected), Some(_)) => {
                        let backing = [node.upper, node.lower][side].ok_or("EAGAIN: overlay directory changed")?;
                        match self.shared.layers[side].getattr(backing, None, &FuseGetattrOptions {
                            expected: Some(expected.clone()), ..Default::default()
                        }) {
                            Ok(_) => {}
                            Err(error) if error.starts_with("EAGAIN:") || error.starts_with("ENOTSUP:") => changed = true,
                            Err(error) => return Err(error),
                        }
                    }
                    _ => changed = true,
                }
            }
            let version = {
                let mut state = self.shared.state.lock().unwrap();
                let node = state.nodes.get_mut(&id).unwrap();
                node.directory_layers = layers;
                if changed { node.version = node.version.wrapping_add(1); }
                node.version
            };
            stat.metadata.identity = Some(EntryIdentity::OverlayDirectory {
                scope: self.shared.scope,
                dev: 0,
                ino: id,
            });
            stat.revision = stat.revision.map(|backing| FuseRevision {
                scope: self.shared.scope,
                identity: stat.metadata.identity.clone().unwrap(),
                version,
                backing: Some(Arc::new(backing)),
            });
        }
        if layer == 1 && stat.metadata.kind == VfsEntryKind::File {
            stat.metadata.nlink = self.visible_link_count(&stat, options)?;
        }
        stat.recursive_removal = false;
        Ok(stat)
    }
    fn maybe(
        &self,
        layer: usize,
        parent: Option<FuseInode>,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<Option<FuseEntry>, String> {
        let Some(parent) = parent else {
            return Ok(None);
        };
        match self.shared.layers[layer].lookup(parent, name, options) {
            Ok(entry) => Ok(Some(entry)),
            Err(reason) if reason.starts_with("ENOENT:") || reason.starts_with("ENOTDIR:") => {
                Ok(None)
            }
            Err(reason) => Err(reason),
        }
    }
    fn page(
        &self,
        dir: &Directory,
        cursor: &mut Cursor,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<FuseDirectoryEntry>, String> {
        let mut entries = Vec::new();
        while cursor.phase < 2 && entries.len() < maximum {
            options.check()?;
            let Some((ino, dh)) = dir.layers[cursor.phase] else {
                cursor.next_layer();
                continue;
            };
            let remaining = (maximum - entries.len()).min(128);
            let page = self.shared.layers[cursor.phase].readdir(ino, dh, cursor.offset, remaining, options)?;
            options.check()?;
            if page.entries.len() > remaining || page.entries.is_empty() && !page.eof {
                return Err("EIO: invalid overlay backing directory page".into());
            }
            for mut entry in page.entries {
                options.check()?;
                validate_name(&entry.name).map_err(|_| "EIO: invalid overlay backing directory name")?;
                cursor.advance(entry.cookie)?;
                if cursor.phase == 1 {
                    if !self.lower_visible(dir.node, &entry.name) { continue; }
                    if let Some((parent, _)) = dir.layers[0] {
                        if let Some(high) = self.maybe(0, Some(parent), &entry.name, options)? {
                            self.shared.layers[0].forget(high.ino, 1)?;
                            continue;
                        }
                    }
                }
                cursor.ordinal = cursor
                    .ordinal
                    .checked_add(1)
                    .ok_or("ENOSPC: overlay directory cookie capacity")?;
                entry.cookie = cursor.ordinal;
                entries.push(entry);
            }
            if page.eof {
                cursor.next_layer();
            }
        }
        options.check()?;
        Ok(entries)
    }
}
impl OverlayFuse {
    fn check_access(
        &self,
        id: u64,
        node: &Node,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        options.operation.check()?;
        if mask > 7 || options.append_bytes.is_some() && mask & 2 == 0 {
            return Err("EINVAL: invalid overlay access mask".into());
        }
        let (layer, backing) = node.selected();
        if layer == 0 || mask & 2 == 0 && options.write_operation.is_none() {
            return self.shared.layers[layer].access(backing, mask, options);
        }
        // Copy-up writes into the nearest retained upper directory. Capability
        // and destination permission checks must precede ancestor creation.
        let (destination, parents) = {
            let state = self.shared.state.lock().unwrap();
            let mut current = id;
            let mut parents = Vec::new();
            loop {
                let node = &state.nodes[&current];
                if let Some(upper) = node.upper {
                    break (upper, parents);
                }
                if current != id {
                    parents.push(node.lower.unwrap());
                }
                current = node.parent.ok_or("EBADF: overlay copy-up has no parent")?;
            }
        };
        if options.synchronization.is_some() && !self.shared.layers[0].supports_fsync() {
            return Err("ENOTSUP: upper synchronization unavailable".into());
        }
        let stat = self.shared.layers[1].getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.operation.clone(), expected: None })?;
        let mut upper_options = options.clone();
        if let Some(bytes) = options.append_bytes
            && stat.metadata.mode & 0o170000 == 0o100000
        {
            upper_options.append_bytes = Some(stat.metadata.size.checked_add(bytes).ok_or("EFBIG: append size overflow")?);
        }
        self.shared.layers[0].access(destination, 3, &upper_options)?;
        self.shared.layers[1].access(
            backing,
            mask & !2,
            &FuseAccessOptions {
                operation: options.operation.clone(),
                ..Default::default()
            },
        )?;
        if (stat.metadata.mode >> 6) & mask != mask {
            return Err("EACCES: overlay access denied".into());
        }
        for parent in parents {
            self.shared.layers[1].access(
                parent,
                1,
                &FuseAccessOptions {
                    operation: options.operation.clone(),
                    ..Default::default()
                },
            )?;
            let stat = self.shared.layers[1].getattr(parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.operation.clone(), expected: None })?;
            if (stat.metadata.mode >> 6) & 3 != 3 {
                return Err("EACCES: overlay copy-up parent denied".into());
            }
        }
        Ok(())
    }
}
impl OverlayFuse {
    // The caller has already admitted and pinned the parent for this lookup.
    fn lookup_pinned(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        loop {
            options.check()?;
            let (node, generation, path) = {
                let state = self.shared.state.lock().unwrap();
                let path = Self::child_path(&state, parent.id, name);
                (state.nodes[&parent.id].clone(), state.generation, path)
            };
            let (layer, ino) = node.selected();
            if self.shared.layers[layer]
                .getattr(ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?
                .metadata
                .kind
                != VfsEntryKind::Directory
            {
                return Err("ENOTDIR: overlay lookup parent is not a directory".into());
            }
            self.shared.layers[layer].access(
                ino,
                1,
                &FuseAccessOptions {
                    operation: options.clone(),
                    ..Default::default()
                },
            )?;
            let high = self.maybe(0, node.upper, name, options)?;
            let mut low = if self.lower_visible(parent.id, name) && high
                .as_ref()
                .is_none_or(|entry| entry.stat.metadata.kind == VfsEntryKind::Directory)
            {
                match self.maybe(1, node.lower, name, options) {
                    Ok(low) => low,
                    Err(reason) => {
                        if let Some(high) = high {
                            self.record(self.shared.layers[0].forget(high.ino, 1));
                        }
                        return Err(reason);
                    }
                }
            } else {
                None
            };
            // Only directories merge. A lower file hidden by an upper directory
            // contributes neither children nor retained directory authority.
            if let Some(high) = &high
                && low
                    .as_ref()
                    .is_some_and(|entry| entry.stat.metadata.kind != VfsEntryKind::Directory)
            {
                if let Err(reason) = self.shared.layers[1].forget(low.take().unwrap().ino, 1) {
                    self.record(self.shared.layers[0].forget(high.ino, 1));
                    return Err(reason);
                }
            }
            let Some(selected) = high.as_ref().or(low.as_ref()) else {
                let missing = path.join(&b'/');
                return Err(format!("ENOENT: no such file or directory, overlay '/{}'",
                    crate::vfs::bytes_to_stream_string(&missing)));
            };
            let stat = selected.stat.clone();
            let boundary = selected.boundary;
            let side = usize::from(high.is_none());
            let backing = selected.ino;
            let acquired: Result<Option<(u64, Option<u64>, bool)>, String> = (|| {
                let mut state = self.shared.state.lock().unwrap();
                if state.generation != generation {
                    return Ok(None);
                }
                let high_ino = high.as_ref().map(|entry| entry.ino);
                let low_ino = low.as_ref().map(|entry| entry.ino);
                if let Some(id) = state.nodes[&parent.id].children.get(name).copied() {
                    let copying = state.mutating.is_some();
                    let prior = state.nodes.get_mut(&id).unwrap();
                    if copying && prior.upper.is_none() && high_ino.is_some() {
                        // A backing commit may be visible before copy-up attaches
                        // its acquired inode. Synchronous lookup cannot wait for
                        // that operation, including a reentrant backing callback.
                        return Err("EAGAIN: overlay copy-up is attaching its inode".into());
                    }
                    if prior.upper == high_ino
                        && (high.is_some() && stat.metadata.kind != VfsEntryKind::Directory
                            || prior.lower == low_ino)
                    {
                        prior.references = prior
                            .references
                            .checked_add(1)
                            .ok_or("ENOSPC: overlay references exceeded")?;
                        return Ok(Some((id, prior.boundary, true)));
                    }
                }
                let id = state.allocate()?;
                let inherited = node.boundary;
                let boundary = match boundary {
                    Some(limit)
                        if limit == backing && stat.metadata.kind == VfsEntryKind::Directory =>
                    {
                        Some(id)
                    }
                    Some(limit) => {
                        let mut current = Some(parent.id);
                        let mut found = None;
                        while let Some(id) = current {
                            let ancestor = &state.nodes[&id];
                            if [ancestor.upper, ancestor.lower][side] == Some(limit) {
                                found = Some(id);
                                break;
                            }
                            current = ancestor.parent;
                        }
                        let found = found.ok_or("ENOTSUP: unqualifiable overlay boundary")?;
                        let mut current = parent.id;
                        loop {
                            if Some(current) == inherited || current == found {
                                break Some(current);
                            }
                            current = state.nodes[&current].parent.unwrap();
                        }
                    }
                    None => inherited,
                };
                let owner = state.nodes.get_mut(&parent.id).unwrap();
                owner.children.insert(name.to_vec(), id);
                owner.dependents += 1;
                state.nodes.insert(
                    id,
                    Node {
                        parent: Some(parent.id),
                        name: name.to_vec(),
                        upper: high_ino,
                        lower: low_ino,
                        boundary,
                        references: 1,
                        opens: 0,
                        closing: 0,
                        dependents: 0,
                        pending: 0,
                        children: HashMap::new(),
                        version: 0,
                        directory_layers: [None, None],
                    },
                );
                Ok(Some((id, boundary, false)))
            })();
            if matches!(&acquired, Err(_) | Ok(None) | Ok(Some((_, _, true)))) {
                let mut cleanup = Ok(());
                for (layer, entry) in [high, low].into_iter().enumerate() {
                    if let Some(entry) = entry {
                        let next = self.shared.layers[layer].forget(entry.ino, 1);
                        cleanup = cleanup.and(next);
                    }
                }
                if let Err(reason) = cleanup {
                    if let Ok(Some((id, _, _))) = &acquired {
                        let retired = {
                            let mut state = self.shared.state.lock().unwrap();
                            state.nodes.get_mut(id).unwrap().references -= 1;
                            let mut retired = Vec::new();
                            self.collect(&mut state, *id, &mut retired);
                            retired
                        };
                        self.record(self.forget_backing(retired));
                        return Err(reason);
                    }
                    self.record(Err(reason));
                }
            }
            let Some((id, boundary, _)) = acquired? else {
                continue;
            };
            let stat = match self.qualify(id, side, stat, options) {
                Ok(stat) => stat,
                Err(error) => { self.record(self.forget(self.inode(id), 1)); return Err(error); }
            };
            return Ok(FuseEntry {
                ino: self.inode(id),
                stat,
                boundary: boundary.map(|id| self.inode(id)),
            });
        }
    }
}
impl FuseFileSystem for OverlayFuse {
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        let _operation = {
            let mut state = self.live()?;
            let mut pins: Vec<_> = options.entries.iter().map(|binding| binding.parent).collect();
            for binding in options.ancestors { pins.extend([binding.parent, binding.ino]); }
            self.operation(&mut state, pins, None)?
        };
        self.observations(options).map(|_| ())
    }

    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        let (layer, backing) = node.selected();
        let result = self.shared.layers[layer].storage_identity(backing, options)?;
        options.check()?;
        Ok(result)
    }

    fn root(&self) -> FuseInode {
        self.inode(1)
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.shared.closing.store(true, Ordering::Release);
        self.shared.abort.cancel();
        Box::pin(async move {
            let pending: Vec<_> = self
                .shared.state
                .lock()
                .unwrap()
                .operations
                .values()
                .cloned()
                .collect();
            for done in pending {
                done.cancelled().await;
            }
            let mutation = self.mutation(&Default::default()).await?;
            drop(mutation);
            let restores: Vec<_> = self.shared.state.lock().unwrap().restores.values().cloned().collect();
            for restore in restores { self.record(restore.restore().await); }
            let failed = self.shared.state.lock().unwrap().failed_cleanups.clone();
            for cleanup in failed { self.discard_cleanup(cleanup).await; }
            let _mutation = self.mutation(&Default::default()).await?;
            let work = {
                let mut state = self.shared.state.lock().unwrap();
                if let Some(result) = &state.destroyed {
                    return result.clone();
                }
                if state.destroying {
                    None
                } else {
                    state.destroying = true;
                    // Caller leases belong to the borrowed upper provider and
                    // remain usable independently of this destroyed view.
                    state.cleanups.clear();
                    state.whiteouts = HashMap::new();
                    state.whiteout_bytes = 0;
                    Some((
                        std::mem::take(&mut state.files),
                        std::mem::take(&mut state.directories),
                        std::mem::take(&mut state.nodes),
                        std::mem::take(&mut state.origins),
                        state.failure.take(),
                    ))
                }
            };
            let Some((files, directories, mut nodes, origins, failure)) = work else {
                self.shared.destroyed.cancelled().await;
                return self
                    .shared.state
                    .lock()
                    .unwrap()
                    .destroyed
                    .as_ref()
                    .unwrap()
                    .clone();
            };
            let mut completion = Destruction {
                fs: self,
                result: Err("EIO: overlay destruction interrupted".into()),
            };
            let mut result = failure.map_or(Ok(()), Err);
            for origin in origins.into_values() { result = result.and(self.forget_origin(origin)); }
            for file in files.into_values() {
                let next = self.close_backing(&Held::File(file, FuseReleaseOptions { discard: true }));
                result = result.and(next);
            }
            for dir in directories.into_values() {
                let next = self.close_backing(&Held::Directory(dir));
                result = result.and(next);
            }
            nodes.remove(&1);
            let cleanup = self.forget_backing(nodes.into_values().collect());
            result = result.and(cleanup);
            completion.result = result.clone();
            result
        })
    }
    fn prepare_tree_cleanup<'a>(&'a self, parent: FuseInode, name: &'a [u8], ino: FuseInode, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, Arc<dyn FuseTreeCleanup>> {
        Box::pin(self.prepare_cleanup(parent, name, ino, options))
    }
    fn check_tree_cleanup(&self, cleanup: &Arc<dyn FuseTreeCleanup>, ino: FuseInode, options: &FuseOptions<'_>) -> Result<(), String> {
        options.check()?;
        let state = self.live()?;
        self.node(&state, ino)?;
        if state.cleanups.values().any(|lease| lease.ino == ino && Arc::ptr_eq(&(lease.clone() as Arc<dyn FuseTreeCleanup>), cleanup)) { Ok(()) }
        else { Err("EAGAIN: foreign or settled overlay cleanup".into()) }
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        validate_name(name)?;
        std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
        options.check()?;
        let (_, _operation) = self.admit(parent)?;
        loop {
            options.check()?;
            let generation = {
                let state = self.shared.state.lock().unwrap();
                let path = Self::child_path(&state, parent.id, name);
                if state.removing.iter().any(|removing| path.starts_with(removing)) {
                    return Err("EAGAIN: overlay entry removal pending".into());
                }
                state.generation
            };
            let entry = self.lookup_pinned(parent, name, options);
            // A backing callback may start or finish a reservation. Recheck before
            // exposing an inode; internal observations still rewalk reserved names.
            if self.shared.state.lock().unwrap().generation == generation {
                return entry;
            }
            if let Ok(entry) = entry {
                self.forget(entry.ino, 1)?;
            }
        }
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        let (retired, _operation) = {
            let mut state = self.live()?;
            let node = self.node(&state, ino)?;
            if count > node.references {
                return Err("EINVAL: excessive overlay forget".into());
            }
            let operation = self.operation(&mut state, vec![], None)?;
            state.nodes.get_mut(&ino.id).unwrap().references -= count;
            let mut retired = Vec::new();
            self.collect(&mut state, ino.id, &mut retired);
            (retired, operation)
        };
        self.forget_backing(retired)
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        options.operation.check()?;
        let (node, _operation) = self.admit(ino)?;
        self.check_access(ino.id, &node, mask, options)
    }
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        use crate::vfs::fuse_runtime::{ResolveFusePathOptions, resolve_fuse_path};
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        let selected = node.selected();
        let path = self.shared.layers[selected.0].getpath(selected.1, options)?;
        options.check()?;
        // A lower directory can remain retained after a whiteout or replacement.
        // Validate visibility without using the observed name as inode authority.
        let mut visible = resolve_fuse_path(
            self,
            &path,
            &ResolveFusePathOptions {
                operation: options.clone(),
                ..Default::default()
            },
        )?;
        let result = (|| {
            let (node, _operation) = self.admit(visible.entry.ino)?;
            if node.selected() != selected {
                return Err("ENOENT: retained directory is hidden".into());
            }
            options.check()?;
            Ok(path)
        })();
        let cleanup = visible.forget();
        match (result, cleanup) {
            (Ok(path), Ok(())) => Ok(path),
            (Err(error), Ok(())) | (Ok(_), Err(error)) => Err(error),
            (Err(error), Err(cleanup)) => {
                Err(format!("{error}; lookup cleanup also failed: {cleanup}"))
            }
        }
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &crate::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        options.operation.check()?;
        if let Some(fh) = fh {
            let (file, _operation) = self.file(ino, fh)?;
            let stat = self.shared.layers[file.layer].getattr(file.ino, Some(file.fh), options)?;
            self.qualify(ino.id, file.layer, stat, &options.operation)
        } else {
            let (node, _operation) = self.admit(ino)?;
            let (layer, backing) = node.selected();
            let mut mapped = options.clone();
            if let Some(expected) = options.expected.as_ref().filter(|revision| revision.scope == self.shared.scope) {
                if expected.identity != (EntryIdentity::OverlayDirectory { scope: self.shared.scope, dev: 0, ino: ino.id })
                    || expected.version != node.version
                {
                    return Err("EAGAIN: overlay directory revision changed".into());
                }
                mapped.expected = Some(expected.backing.as_deref().ok_or("EAGAIN: invalid overlay directory revision")?.clone());
                if layer == 0 && let Some(lower) = node.lower {
                    self.shared.layers[1].getattr(lower, None, &FuseGetattrOptions {
                        operation: options.operation.clone(),
                        expected: Some(node.directory_layers[1].clone().ok_or("ENOTSUP: lower directory revision unavailable")?),
                    })?;
                }
            }
            let stat = self.shared.layers[layer].getattr(backing, None, &mapped)?;
            let stat = self.qualify(ino.id, layer, stat, &options.operation)?;
            if stat.metadata.kind == VfsEntryKind::Directory && let Some(expected) = &options.expected {
                let current = stat.revision.as_ref().ok_or("ENOTSUP: overlay directory revision unavailable")?;
                if current.scope != expected.scope || current.identity != expected.identity || current.version != expected.version {
                    return Err("EAGAIN: overlay directory revision changed".into());
                }
            }
            Ok(stat)
        }
    }

    fn open_snapshot<'a>(
        &'a self,
        ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let result = async {
                options.check()?;
                let _operation = {
                    let mut state = self.live()?;
                    self.operation(&mut state, vec![ino], None)?
                };
                let cancel = CancellationToken::linked(
                    [Some(&self.shared.abort), options.cancel].into_iter().flatten(),
                );
                let controls = FuseOptions { cancel: Some(&cancel), check: options.check, removal: options.removal.clone() };
                let _mutation = self.mutation(&controls).await?;
                let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
                self.check_access(ino.id, &node, 4, &FuseAccessOptions {
                    operation: controls.clone(),
                    ..Default::default()
                })?;
                let (layer, backing) = node.selected();
                let fh = self.shared.layers[layer].open_snapshot(backing, &controls).await?;
                if let Err(reason) = controls.check() {
                    self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                    return Err(reason);
                }
                let id = {
                    let mut state = self.shared.state.lock().unwrap();
                    match state.allocate() {
                        Ok(id) => {
                            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
                            state.files.insert(id, File { node: ino.id, layer, ino: backing, fh });
                            id
                        }
                        Err(reason) => {
                            drop(state);
                            self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                            return Err(reason);
                        }
                    }
                };
                Ok(FuseFileHandle { scope: self.shared.scope, id })
            }.await;
            result.map_err(|reason: String| {
                if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                    "EBADF: overlay destroyed".into()
                } else { reason }
            })
        })
    }

    fn open_read_range<'a>(
        &'a self,
        ino: FuseInode,
        start: u64,
        end_exclusive: Option<u64>,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let result = async {
                options.check()?;
                let _operation = {
                    let mut state = self.live()?;
                    self.operation(&mut state, vec![ino], None)?
                };
                let cancel = CancellationToken::linked(
                    [Some(&self.shared.abort), options.cancel].into_iter().flatten(),
                );
                let controls = FuseOptions { cancel: Some(&cancel), check: options.check, removal: options.removal.clone() };
                let _mutation = self.mutation(&controls).await?;
                let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
                self.check_access(ino.id, &node, 4, &FuseAccessOptions {
                    operation: controls.clone(),
                    ..Default::default()
                })?;
                let (layer, backing) = node.selected();
                let fh = self.shared.layers[layer].open_read_range(backing, start, end_exclusive, &controls).await?;
                if let Err(reason) = controls.check() {
                    self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                    return Err(reason);
                }
                let id = {
                    let mut state = self.shared.state.lock().unwrap();
                    match state.allocate() {
                        Ok(id) => {
                            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
                            state.files.insert(id, File { node: ino.id, layer, ino: backing, fh });
                            id
                        }
                        Err(reason) => {
                            drop(state);
                            self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                            return Err(reason);
                        }
                    }
                };
                Ok(FuseFileHandle { scope: self.shared.scope, id })
            }.await;
            result.map_err(|reason: String| {
                if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                    "EBADF: overlay destroyed".into()
                } else { reason }
            })
        })
    }

    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let result = async {
                options.operation.check()?;
                let _operation = {
                    let mut state = self.live()?;
                    let mut pins = vec![ino];
                    pins.extend(options.entries.iter().map(|binding| binding.parent));
                    for binding in options.ancestors { pins.extend([binding.parent, binding.ino]); }
                    self.operation(&mut state, pins, None)?
                };
                let cancel = CancellationToken::linked(
                    [Some(&self.shared.abort), options.operation.cancel].into_iter().flatten(),
                );
                let controls = FuseOptions {
                    cancel: Some(&cancel),
                    check: options.operation.check,
                    removal: options.operation.removal.clone(),
                };
                let _mutation = self.mutation(&controls).await?;
                let guards = FuseMutationOptions { operation: controls.clone(), ..*options };
                self.observations(&guards)?;
                let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
                self.check_access(
                    ino.id,
                    &node,
                    match open.access {
                        FuseAccess::Read => 4,
                        FuseAccess::Write => 2,
                        FuseAccess::ReadWrite => 6,
                    },
                    &FuseAccessOptions {
                        operation: controls.clone(),
                        synchronization: open.synchronization,
                        write_operation: open.write_operation,
                        append_bytes: None,
                    },
                )?;
                if open.access.writable() && node.upper.is_none() {
                    let kind = self.shared.layers[1]
                        .getattr(node.lower.unwrap(), None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
                        .metadata
                        .kind;
                    if open.special.is_some() {
                        return Err("ENOTSUP: special-file copy-up unavailable".into());
                    }
                    match kind {
                        VfsEntryKind::Directory => {
                            return Err("EISDIR: cannot open a directory for writing".into());
                        }
                        VfsEntryKind::Symlink => {
                            return Err("ELOOP: open does not follow symlinks".into());
                        }
                        _ => (),
                    }
                }
                let (layer, backing) = if open.access.writable() {
                    (0, self.copy_up(ino.id, &controls, &guards, None).await?.0)
                } else {
                    node.selected()
                };
                let observations = self.observations(&guards)?;
                let fh = self.shared.layers[layer].open(backing, open, &FuseMutationOptions { operation: controls.clone(), observations: &observations, ..Default::default() }).await?;
                if let Err(reason) = controls.check() {
                    self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                    return Err(reason);
                }
                let id = {
                    let mut state = self.shared.state.lock().unwrap();
                    match state.allocate() {
                        Ok(id) => {
                            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
                            state.files.insert(
                                id,
                                File {
                                    node: ino.id,
                                    layer,
                                    ino: backing,
                                    fh,
                                },
                            );
                            id
                        }
                        Err(reason) => {
                            drop(state);
                            self.record(self.shared.layers[layer].release(backing, fh, &FuseReleaseOptions { discard: true }));
                            return Err(reason);
                        }
                    }
                };
                Ok(FuseFileHandle {
                    scope: self.shared.scope,
                    id,
                })
            }
            .await;
            result.map_err(|reason: String| {
                if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                    "EBADF: overlay destroyed".into()
                } else {
                    reason
                }
            })
        })
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(self.create_file(parent, name, options))
    }
    fn create_anonymous<'a>(
        &'a self,
        parent: FuseInode,
        mode: u32,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(self.create_private_file(parent, mode, options))
    }
    fn publish<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(self.publish_entry(parent, name, publication::Content::File(source), options))
    }
    fn publish_batch<'a>(
        &'a self,
        files: Vec<FuseBatchFile<'a>>,
        mutation: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(self.publish_files(files, mutation))
    }
    fn supports_symlink_publication(&self) -> bool {
        self.shared.layers[0].supports_symlink_publication()
    }
    fn publish_symlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        target: &'a [u8],
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            self.publish_entry(parent, name, publication::Content::Symlink(target), options)
                .await.map(|published| published.entry)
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
        Box::pin(self.rename_entry(parent, name, destination, new_name, options))
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(self.remove_entry(parent, name, options, false))
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(self.remove_entry(parent, name, options, true))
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
        for name in [source_name, target_name] {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
        }
        let (source, target, source_lower, target_lower, _operation) = {
            let mut state = self.live()?;
            let source = self.node(&state, source_parent)?;
            let target = self.node(&state, target_parent)?;
            if source.boundary != target.boundary {
                return Err("EXDEV: hard link crosses overlay boundary".into());
            }
            let parents = (
                source.upper.ok_or("ENOTSUP: prospective source parent requires copy-up")?,
                target.upper.ok_or("ENOTSUP: prospective target parent requires copy-up")?,
                source.lower, target.lower,
            );
            let operation = self.operation(&mut state, vec![source_parent, target_parent], None)?;
            (parents.0, parents.1, parents.2, parents.3, operation)
        };
        let upper = &self.shared.layers[0];
        upper.check_link(source, source_name, target, target_name, options)?;
        let kind = |layer, directory, name: &[u8]| -> Result<Option<VfsEntryKind>, String> {
            let Some(entry) = self.maybe(layer, directory, name, options)? else { return Ok(None) };
            self.shared.layers[layer].forget(entry.ino, 1)?;
            Ok(Some(entry.stat.metadata.kind))
        };
        match kind(0, Some(source), source_name)? {
            Some(VfsEntryKind::Directory) => return Err("EPERM: directory hardlinks are forbidden".into()),
            Some(VfsEntryKind::File | VfsEntryKind::Symlink) => (),
            Some(_) => return Err("ENOTSUP: special-file hardlinks unavailable".into()),
            None if self.lower_visible(source_parent.id, source_name) && kind(1, source_lower, source_name)?.is_some() =>
                return Err("ENOTSUP: prospective source requires copy-up".into()),
            None => (),
        }
        if target_lower.is_some() && self.lower_visible(target_parent.id, target_name)
            && kind(0, Some(target), target_name)?.is_none()
            && !(upper.supports_atomic_observations() && self.shared.layers[1].supports_atomic_observations())
        {
            return Err("ENOTSUP: lower destination cannot be observed at link commit".into());
        }
        options.check()
    }
    fn link<'a>(
        &'a self,
        ino: FuseInode,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(self.make_link(ino, parent, name, options))
    }
    fn mkdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        mode: Option<u32>,
        options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(self.make_directory(parent, name, mode, options))
    }
    fn symlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        target: &'a [u8],
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(self.make_symlink(parent, name, target, options))
    }
    fn setattr<'a>(
        &'a self,
        ino: FuseInode,
        attributes: &'a FuseAttributes,
        fh: Option<FuseFileHandle>,
        options: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        Box::pin(self.set_attributes(ino, attributes, fh, options))
    }
    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].file_info(file.ino, file.fh, options)
    }
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].seek_end(file.ino, file.fh, options)
    }
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].probe_read(file.ino, file.fh, options)
    }
    fn set_noatime(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].set_noatime(file.ino, file.fh, options)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].read(file.ino, file.fh, offset, size, options)
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        options.operation.check()?;
        let (file, _operation) = {
            let mut state = self.live()?;
            self.node(&state, ino)?;
            let file = *state.files.get(&fh.id).filter(|file| fh.scope == self.shared.scope && file.node == ino.id).ok_or("EBADF: invalid overlay file handle")?;
            let mut pins = vec![ino];
            pins.extend(options.entries.iter().map(|binding| binding.parent));
            for binding in options.ancestors { pins.extend([binding.parent, binding.ino]); }
            (file, self.operation(&mut state, pins, Some(fh.id))?)
        };
        let observations = self.observations(options)?;
        let mapped = FuseMutationOptions { operation: options.operation.clone(), observations: &observations, ..Default::default() };
        self.shared.layers[file.layer].write(file.ino, file.fh, offset, bytes, &mapped)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        options.operation.check()?;
        let (file, _operation) = {
            let mut state = self.live()?;
            self.node(&state, ino)?;
            let file = *state.files.get(&fh.id).filter(|file| fh.scope == self.shared.scope && file.node == ino.id).ok_or("EBADF: invalid overlay file handle")?;
            let mut pins = vec![ino];
            pins.extend(options.entries.iter().map(|binding| binding.parent));
            for binding in options.ancestors { pins.extend([binding.parent, binding.ino]); }
            (file, self.operation(&mut state, pins, Some(fh.id))?)
        };
        let observations = self.observations(options)?;
        let mapped = FuseMutationOptions { operation: options.operation.clone(), observations: &observations, ..Default::default() };
        self.shared.layers[file.layer].append(file.ino, file.fh, bytes, &mapped)
    }
    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].flush(file.ino, file.fh, options)
    }
    fn supports_fsync(&self) -> bool {
        self.shared.layers.iter().any(|layer| layer.supports_fsync())
    }
    fn fsync(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].fsync(file.ino, file.fh, data_only, options)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        let mut state = self.live()?;
        self.node(&state, ino)?;
        if fh.scope != self.shared.scope
            || !state
                .files
                .get(&fh.id)
                .is_some_and(|file| file.node == ino.id)
        {
            return Err("EBADF: invalid overlay file handle".into());
        }
        let _operation = self.operation(&mut state, vec![], None)?;
        let held = state.files.remove(&fh.id).unwrap();
        self.retire_handle(state, fh.id, Held::File(held, *options))
    }
    fn getxattr(
        &self,
        ino: FuseInode,
        name: &str,
        options: &FuseOptions<'_>,
    ) -> Result<Option<Vec<u8>>, String> {
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        let (layer, backing) = node.selected();
        self.shared.layers[layer].getxattr(backing, name, options)
    }
    fn listxattr(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        let (layer, backing) = node.selected();
        self.shared.layers[layer].listxattr(backing, options)
    }
    fn ioctl(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        operation: &str,
        input: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        options.check()?;
        let (file, _operation) = self.file(ino, fh)?;
        self.shared.layers[file.layer].ioctl(file.ino, file.fh, operation, input, options)
    }
    fn confirm_follow(&self, proof: &FuseFollowConfirmation, controls: &FuseOptions<'_>) -> Result<(), String> {
        controls.check()?;
        let mut state = self.live()?;
        let node = self.node(&state, proof.link.ino)?;
        if node.parent != Some(proof.link.parent.id) || node.name != proof.link.name {
            return Err("EAGAIN: followed overlay symlink changed binding".into());
        }
        if let Some(origin) = state.origins.get(&proof.link.ino.id).cloned() {
            let _operation = self.operation(&mut state, vec![proof.root, proof.link.parent, proof.link.ino], None)?;
            drop(state);
            return self.confirm_origin(proof, origin, controls);
        }
        let (layer, ino) = node.selected();
        let backing = |id| -> Result<FuseInode, String> {
            let node = self.node(&state, id)?;
            (if layer == 0 { node.upper } else { node.lower })
                .ok_or_else(|| "ENOENT: symlink walk is absent from its owning layer".to_owned())
        };
        let root = backing(proof.root)?;
        let parent = backing(proof.link.parent)?;
        let _operation = self.operation(&mut state, vec![proof.root, proof.link.parent, proof.link.ino], None)?;
        drop(state);
        let binding = FuseAncestorBinding { parent, name: proof.link.name.clone(), ino };
        crate::vfs::fuse_runtime::confirm_owning_layer(self.shared.layers[layer].as_ref(), proof, root, &binding, controls, &[])
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        let (layer, backing) = node.selected();
        self.shared.layers[layer].readlink(backing, options)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        options.check()?;
        let (node, _operation) = self.admit(ino)?;
        if !self.shared.state.lock().unwrap().removing.is_empty() { return Err("EAGAIN: overlay removal pending".into()); }
        let mut directory = Directory {
            node: ino.id,
            generation: self.shared.state.lock().unwrap().generation,
            layers: [None, None],
            cursor: Cursor::default(),
            checkpoints: VecDeque::new(),
            high_water: 0,
        };
        for (layer, backing) in [node.upper, node.lower].into_iter().enumerate() {
            if let Some(backing) = backing {
                let opened = self.shared.layers[layer].opendir(backing, options)
                    .map(|dh| directory.layers[layer] = Some((backing, dh)))
                    .and_then(|()| options.check());
                if let Err(reason) = opened {
                    self.record(self.close_backing(&Held::Directory(directory)));
                    return Err(reason);
                }
            }
        }
        let mut state = self.shared.state.lock().unwrap();
        let id = match state.allocate() {
            Ok(id) => id,
            Err(reason) => {
                drop(state);
                self.record(self.close_backing(&Held::Directory(directory)));
                return Err(reason);
            }
        };
        state.nodes.get_mut(&ino.id).unwrap().opens += 1;
        state.directories.insert(id, directory);
        Ok(FuseDirectoryHandle {
            scope: self.shared.scope,
            id,
        })
    }
    fn fsyncdir(
        &self, ino: FuseInode, dh: FuseDirectoryHandle, _data_only: bool, options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let state = self.live()?;
        self.node(&state, ino)?;
        if dh.scope != self.shared.scope || !state.directories.get(&dh.id).is_some_and(|dir| dir.node == ino.id) {
            return Err("EBADF: invalid overlay directory handle".into());
        }
        Err("ENOTSUP: overlay whiteouts are not durable".into())
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        options.check()?;
        if dh.scope != self.shared.scope {
            return Err("EBADF: foreign overlay directory handle".into());
        }
        let (held, _operation) = {
            let mut state = self.live()?;
            self.node(&state, ino)?;
            let held = state
                .directories
                .get(&dh.id)
                .filter(|dir| dir.node == ino.id)
                .cloned()
                .ok_or("EBADF: invalid overlay directory handle")?;
            let operation = self.operation(&mut state, vec![ino], Some(dh.id))?;
            (held, operation)
        };
        {
            let state = self.shared.state.lock().unwrap();
            if held.generation != state.generation || !state.removing.is_empty() {
                return Err("EAGAIN: overlay directory changed".into());
            }
        }
        for (layer, backing) in held.layers.iter().enumerate() {
            if let Some((ino, dh)) = backing {
                let page = self.shared.layers[layer].readdir(*ino, *dh, 0, 0, options)?;
                options.check()?;
                if !page.entries.is_empty() || page.eof {
                    return Err("EIO: invalid overlay backing directory probe".into());
                }
            }
        }
        {
            let state = self.shared.state.lock().unwrap();
            if held.generation != state.generation || !state.removing.is_empty() {
                return Err("EAGAIN: overlay directory changed".into());
            }
        }
        if offset > held.high_water {
            return Err("EINVAL: unobserved overlay directory cookie".into());
        }
        if maximum == 0 {
            return Ok(FuseDirectoryPage {
                entries: Vec::new(),
                eof: false,
            });
        }
        let mut cursor = Cursor::default();
        if offset != 0 {
            for position in std::iter::once(&held.cursor).chain(&held.checkpoints) {
                if position.ordinal <= offset && position.ordinal > cursor.ordinal {
                    cursor = *position;
                }
            }
        }
        while cursor.ordinal < offset && cursor.phase < 2 {
            let remaining = (offset - cursor.ordinal).min(128) as usize;
            self.page(&held, &mut cursor, remaining, options)?;
        }
        if cursor.ordinal != offset {
            return Err("EAGAIN: overlay directory changed".into());
        }
        let start = cursor;
        let entries = self.page(&held, &mut cursor, maximum, options)?;
        {
            let mut state = self.shared.state.lock().unwrap();
            if held.generation != state.generation || !state.removing.is_empty() {
                return Err("EAGAIN: overlay directory changed".into());
            }
            if let Some(held) = state.directories.get_mut(&dh.id) {
                // Keep both page boundaries, bounded independently of directory size.
                for position in [start, cursor] {
                    if position.ordinal == 0 { continue; }
                    held.checkpoints.retain(|saved| saved.ordinal != position.ordinal);
                    held.checkpoints.push_back(position);
                    if held.checkpoints.len() > 32 { held.checkpoints.pop_front(); }
                }
                held.cursor = cursor;
                held.high_water = held.high_water.max(cursor.ordinal);
            }
        }
        Ok(FuseDirectoryPage {
            entries,
            eof: cursor.phase == 2,
        })
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        let mut state = self.live()?;
        self.node(&state, ino)?;
        if dh.scope != self.shared.scope
            || !state
                .directories
                .get(&dh.id)
                .is_some_and(|dir| dir.node == ino.id)
        {
            return Err("EBADF: invalid overlay directory handle".into());
        }
        let _operation = self.operation(&mut state, vec![], None)?;
        let held = state.directories.remove(&dh.id).unwrap();
        self.retire_handle(state, dh.id, Held::Directory(held))
    }
}



impl Drop for Shared {
    fn drop(&mut self) {
        let Ok(state) = self.state.get_mut() else { return; };
        for file in state.files.values() { let _ = self.layers[file.layer].release(file.ino, file.fh, &FuseReleaseOptions { discard: true }); }
        for directory in state.directories.values() {
            for (layer, backing) in directory.layers.iter().enumerate() {
                if let Some((ino, dh)) = backing { let _ = self.layers[layer].releasedir(*ino, *dh); }
            }
        }
        for (id, node) in &state.nodes {
            if *id == 1 { continue; }
            for (layer, ino) in [node.upper, node.lower].into_iter().enumerate() {
                if let Some(ino) = ino { let _ = self.layers[layer].forget(ino, 1); }
            }
        }
    }
}
