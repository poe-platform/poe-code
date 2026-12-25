#[cfg(test)]
use crate::vfs::fuse_async;
mod cleanup;
mod publication;
mod operation;
mod restore;
#[cfg(test)]
mod reentrant_tests;
use crate::vfs::fuse::*;
use crate::vfs::{FileStat, VfsEntryKind};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

pub struct FuseMount {
    pub path: String,
    pub core: Arc<dyn FuseFileSystem>,
    pub read_only: bool,
}

/// Select a non-directory inode by lookup from a retained source parent.
/// The mount acquires and owns its reference; the caller keeps its own tokens.
pub struct FuseLeafMount {
    pub mount: FuseMount,
    pub parent: FuseInode,
    pub name: Vec<u8>,
}

#[derive(Default)]
struct Route {
    children: Vec<(Vec<u8>, usize)>,
    mount: Option<usize>,
    leaf: bool,
    leaf_ancestor: bool,
}
#[derive(Clone)]
struct RouteBacking {
    link: FuseAncestorBinding,
    ancestors: Vec<FuseAncestorBinding>,
    lookups: Vec<FuseInode>,
}
#[derive(Clone)]
struct Node {
    id: u64,
    mount: usize,
    backing: Option<FuseInode>,
    route: Option<usize>,
    route_backing: Option<RouteBacking>,
    boundary: u64,
    kind: VfsEntryKind,
    references: u64,
    backing_references: u64,
    opens: u64,
    closing: u64,
    dependents: u64,
    pending: u64,
}
#[derive(Clone, Copy)]
struct File {
    node: u64,
    backing: FuseFileHandle,
}
#[derive(Clone, Copy, Default)]
struct Position {
    ordinal: u64,
    synthetic: usize,
    backing: u64,
    anchor: u64,
    power: u64,
    distance: u64,
}
#[derive(Clone)]
struct Directory {
    node: u64,
    backing: Option<FuseDirectoryHandle>,
    last: Position,
    high_water: u64,
    checkpoints: VecDeque<Position>,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Handle {
    File(FuseFileHandle),
    Directory(FuseDirectoryHandle),
}
struct BorrowedHandle {
    count: u64,
    retired: Option<FuseReleaseOptions>,
}
#[derive(Default)]
struct State {
    next: u64,
    destroyed: Option<Result<(), String>>,
    destroying: bool,
    nodes: HashMap<u64, Node>,
    identities: HashMap<(usize, Option<FuseInode>, Option<usize>, u64), u64>,
    files: HashMap<u64, File>,
    directories: HashMap<u64, Directory>,
    cleanup_failure: Option<String>,
    failed_cleanups: Vec<Arc<dyn FuseTreeCleanup>>,
    borrowed_handles: HashMap<(u64, Handle), BorrowedHandle>,
    operations: HashMap<u64, crate::CancellationToken>,
}

/// An inode mount view borrowing its backing sessions. All references acquired
/// through this view are retired independently of the backing roots.
pub struct MountFuse {
    scope: u64,
    root: u64,
    mounts: Vec<FuseMount>,
    roots: Vec<u64>,
    routes: Vec<Route>,
    state: Mutex<State>,
    closing: AtomicBool,
    abort: crate::CancellationToken,
    destruction_done: crate::CancellationToken,
    restores: Arc<Mutex<HashMap<u64, Arc<restore::MountModeRestore>>>>,
}

struct DestructionCompletion<'a> {
    fs: &'a MountFuse,
    result: Result<(), String>,
}
impl Drop for DestructionCompletion<'_> {
    fn drop(&mut self) {
        let mut state = self.fs.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.destroyed = Some(self.result.clone());
        drop(state);
        self.fs.destruction_done.cancel();
    }
}

fn error(code: &str, message: &str) -> String {
    format!("{code}: {message}")
}
fn component(name: &[u8]) -> Result<(), String> {
    if name.is_empty() || name == b"." || name == b".." || name.contains(&0) || name.contains(&b'/')
    {
        return Err(error("EINVAL", "invalid mount name component"));
    }
    Ok(())
}
fn virtual_stat() -> FuseStat {
    FuseStat::new(
        0,
        FileStat {
            kind: VfsEntryKind::Directory,
            mode: 0o40555,
            size: 0,
            atime_ms: 0.,
            mtime_ms: 0.,
            ctime_ms: Some(0.),
            birthtime_ms: None,
            revision: None,
            nlink: Some(2),
            uid: Some(0),
            gid: Some(0),
            io_block_size: None,
            preferred_io_block_size: None,
            filesystem_type: None,
            allocated_bytes: None,
            identity: None,
        },
    )
}
impl State {
    fn allocate(&mut self) -> Result<u64, String> {
        self.next = self
            .next
            .checked_add(1)
            .ok_or_else(|| error("ENOSPC", "mount token capacity exceeded"))?;
        Ok(self.next)
    }
}
impl MountFuse {
    pub fn with_leaves(mut mounts: Vec<FuseMount>, leaves: Vec<FuseLeafMount>) -> Result<Self, String> {
        let mut sources = Vec::with_capacity(leaves.len());
        for leaf in leaves {
            component(&leaf.name)?;
            sources.push((mounts.len(), leaf.parent, leaf.name));
            mounts.push(leaf.mount);
        }
        let mut fs = Self::new(mounts)?;
        for (mount, parent, name) in sources {
            let state = fs.state.get_mut().unwrap();
            let id = fs.roots[mount];
            let node = state.nodes.get_mut(&id).unwrap();
            let route = node.route.unwrap();
            if route == 0 || !fs.routes[route].children.is_empty() {
                return Err(error("ENOTDIR", "leaf mount cannot contain mount routes"));
            }
            let core = &fs.mounts[mount].core;
            core.access(parent, 1, &Default::default())?;
            let entry = core.lookup(parent, &name, &Default::default())?;
            state.identities.remove(&(mount, node.backing, node.route, id));
            node.backing = Some(entry.ino);
            node.backing_references = 1;
            node.kind = entry.stat.metadata.kind;
            state.identities.insert((mount, node.backing, node.route, id), id);
            fs.routes[route].leaf = true;
            if node.kind == VfsEntryKind::Directory {
                return Err(error("EISDIR", "leaf mount source is a directory"));
            }
        }
        // Directory mounts keep their synthetic ancestors even when a sibling
        // route selects a leaf. Only branches made entirely of leaves overlay
        // the backing directory reached through a symlink.
        for route in (0..fs.routes.len()).rev() {
            fs.routes[route].leaf_ancestor = fs.routes[route].mount.is_none()
                && fs.routes[route].children.iter().all(|(_, child)| {
                    fs.routes[*child].leaf || fs.routes[*child].leaf_ancestor
                });
        }
        Ok(fs)
    }

    pub fn new(mounts: Vec<FuseMount>) -> Result<Self, String> {
        let mut routes = vec![Route::default()];
        let mut mount_routes = Vec::new();
        for (index, mount) in mounts.iter().enumerate() {
            if !mount.path.starts_with('/') || mount.path != "/" && mount.path.ends_with('/') {
                return Err(error("EINVAL", "mount path must be absolute"));
            }
            let mut route = 0;
            if mount.path != "/" {
                for name in mount.path.as_bytes()[1..].split(|byte| *byte == b'/') {
                    component(name)?;
                    let child = routes[route]
                        .children
                        .iter()
                        .find(|(part, _)| part == name)
                        .map(|(_, child)| *child);
                    route = match child {
                        Some(child) => child,
                        None => {
                            let child = routes.len();
                            routes.push(Route::default());
                            routes[route].children.push((name.to_vec(), child));
                            child
                        }
                    };
                }
            }
            if routes[route].mount.replace(index).is_some() {
                return Err(error("EINVAL", "duplicate mount path"));
            }
            mount_routes.push(route);
        }
        let root_mount = routes[0]
            .mount
            .ok_or_else(|| error("EINVAL", "root mount required"))?;
        let mut state = State::default();
        let mut roots = Vec::new();
        for (mount, route) in mount_routes.into_iter().enumerate() {
            let id = state.allocate()?;
            let backing = mounts[mount].core.root();
            state.nodes.insert(
                id,
                Node {
                    id,
                    mount,
                    route: Some(route),
                    route_backing: None,
                    backing: Some(backing),
                    boundary: id,
                    kind: VfsEntryKind::Directory,
                    references: 0,
                    backing_references: 0,
                    opens: 0,
                    closing: 0,
                    dependents: 0,
                    pending: 0,
                },
            );
            state
                .identities
                .insert((mount, Some(backing), Some(route), id), id);
            roots.push(id);
        }
        Ok(Self {
            scope: next_fuse_scope(),
            root: roots[root_mount],
            mounts,
            roots,
            routes,
            state: Mutex::new(state),
            closing: AtomicBool::new(false),
            abort: crate::CancellationToken::new(),
            destruction_done: crate::CancellationToken::new(),
            restores: Arc::default(),
        })
    }
    fn inode(&self, id: u64) -> FuseInode {
        FuseInode {
            scope: self.scope,
            id,
        }
    }
    fn live(&self) -> Result<MutexGuard<'_, State>, String> {
        let state = self
            .state
            .lock()
            .map_err(|_| error("EIO", "mount state poisoned"))?;
        if state.destroyed.is_some() || self.closing.load(Ordering::Acquire) {
            return Err(error("EBADF", "mount view destroyed"));
        }
        Ok(state)
    }
    fn node<'a>(&self, state: &'a State, ino: FuseInode) -> Result<&'a Node, String> {
        let node = state
            .nodes
            .get(&ino.id)
            .filter(|_| ino.scope == self.scope)
            .ok_or_else(|| error("EBADF", "foreign or retired mount inode"))?;
        if self.roots[node.mount] != ino.id
            && node.references == 0
            && node.opens == 0
            && node.dependents == 0
        {
            return Err(error("EBADF", "mount inode no longer retained"));
        }
        Ok(node)
    }
    fn route_child(&self, node: &Node, name: &[u8]) -> Option<usize> {
        node.route.and_then(|route| {
            self.routes[route]
                .children
                .iter()
                .find(|(part, _)| part == name)
                .map(|(_, child)| *child)
        })
    }
    fn qualify(&self, node: &Node, mut stat: FuseStat) -> FuseStat {
        let mount = &self.mounts[node.mount];
        let mut conditional = !mount.read_only;
        let mut route = 0;
        for part in mount.path.as_bytes().split(|byte| *byte == b'/').filter(|part| !part.is_empty()) {
            route = self.routes[route].children.iter().find(|(name, _)| name == part).unwrap().1;
            conditional &= self.routes[route].mount.is_some();
        }
        stat.conditional_removal &= conditional;
        stat.tree_removal &= !mount.read_only && node.route.is_none();
        stat.recursive_removal &= !mount.read_only && node.route.is_none();
        if mount.read_only {
            stat.snapshot_rmdir = false;
            stat.tree_cleanup = false;
            stat.anonymous_files = false;
            stat.atomic_publication = false;
            stat.preserve_identity_publication = false;
        }
        stat
    }
    fn retain_entry(
        &self,
        state: &mut State,
        mount: usize,
        backing: Option<FuseInode>,
        route: Option<usize>,
        boundary: u64,
        stat: FuseStat,
        acquired: bool,
        route_backing: Option<RouteBacking>,
    ) -> Result<FuseEntry, String> {
        // A resolved route retains the exact lookup proof, not an older cached chain.
        let cache = route_backing.is_none();
        let key = (mount, backing, route, boundary);
        let id = if let Some(id) = state.identities.get(&key).filter(|_| cache) {
            *id
        } else {
            let id = state.allocate()?;
            if boundary != 0 {
                state.nodes.get_mut(&boundary).unwrap().dependents += 1;
            }
            state.nodes.insert(
                id,
                Node {
                    id,
                    mount,
                    backing,
                    route,
                    route_backing,
                    boundary: if boundary == 0 { id } else { boundary },
                    kind: stat.metadata.kind,
                    references: 0,
                    backing_references: 0,
                    opens: 0,
                    closing: 0,
                    dependents: 0,
                    pending: 0,
                },
            );
            if cache { state.identities.insert(key, id); }
            id
        };
        let node = state.nodes.get_mut(&id).unwrap();
        node.references = node
            .references
            .checked_add(1)
            .ok_or_else(|| error("ENOSPC", "mount reference capacity exceeded"))?;
        if acquired {
            node.backing_references += 1;
        }
        Ok(FuseEntry {
            ino: self.inode(id),
            stat: self.qualify(node, stat),
            boundary: Some(self.inode(node.boundary)),
        })
    }
    fn collect(&self, state: &mut State, id: u64, retired: &mut Vec<Node>) {
        let Some(node) = state.nodes.get(&id) else { return; };
        if self.roots[node.mount] == id || node.references != 0 || node.opens != 0
            || node.dependents != 0 || node.pending != 0 || node.closing != 0 {
            return;
        }
        let node = state.nodes.remove(&id).unwrap();
        if node.route_backing.is_none() {
            state.identities.remove(&(
                node.mount, node.backing, node.route,
                if node.boundary == id { 0 } else { node.boundary },
            ));
        }
        let boundary = node.boundary;
        retired.push(node);
        if boundary != id {
            state.nodes.get_mut(&boundary).unwrap().dependents -= 1;
            self.collect(state, boundary, retired);
        }
    }
    fn forget_nodes(&self, retired: Vec<Node>) -> Result<(), String> {
        let mut failure = None;
        for node in retired {
            if node.backing_references != 0 {
                if let Err(reason) = self.mounts[node.mount].core
                    .forget(node.backing.unwrap(), node.backing_references) {
                    if failure.is_none() { failure = Some(reason); }
                    else { self.record_cleanup(Err(reason)); }
                }
            }
            if let Some(route) = node.route_backing {
                for ino in route.lookups.into_iter().rev() {
                    if let Err(reason) = self.mounts[node.mount].core.forget(ino, 1) {
                        if failure.is_none() { failure = Some(reason); }
                        else { self.record_cleanup(Err(reason)); }
                    }
                }
            }
        }
        failure.map_or(Ok(()), Err)
    }
    fn record_cleanup(&self, result: Result<(), String>) {
        if let Err(reason) = result {
            self.state.lock().unwrap().cleanup_failure.get_or_insert(reason);
        }
    }
    fn file(
        &self,
        state: &State,
        ino: FuseInode,
        fh: FuseFileHandle,
    ) -> Result<(Node, File), String> {
        let node = self.node(state, ino)?.clone();
        let file = state
            .files
            .get(&fh.id)
            .filter(|file| fh.scope == self.scope && file.node == ino.id)
            .ok_or_else(|| error("EBADF", "foreign mount file handle"))?;
        Ok((node, *file))
    }
    fn mutation_parent(&self, state: &State, ino: FuseInode, name: &[u8]) -> Result<Node, String> {
        component(name)?;
        let node = self.node(state, ino)?;
        if node.kind != VfsEntryKind::Directory {
            return Err(error("ENOTDIR", "mount parent is not a directory"));
        }
        if self.route_child(node, name).is_some() {
            return Err(error("EBUSY", "mount route is protected"));
        }
        if self.mounts[node.mount].read_only || node.backing.is_none() {
            return Err(error("EROFS", "read-only mount"));
        }
        Ok(node.clone())
    }
    fn guards(
        &self,
        state: &State,
        mount: usize,
        options: &FuseMutationOptions<'_>,
    ) -> Result<(Vec<FuseEntryBinding>, Vec<FuseAncestorBinding>), String> {
        let mut entries = Vec::new();
        for binding in options.entries {
            component(&binding.name)?;
            let parent = self.node(state, binding.parent)?;
            if parent.mount != mount
                || parent.backing.is_none()
                || self.route_child(parent, &binding.name).is_some()
            {
                return Err(error("ENOTSUP", "conditional entry spans mount routes"));
            }
            entries.push(FuseEntryBinding {
                parent: parent.backing.unwrap(),
                name: binding.name.clone(),
                expected: binding.expected.clone(),
            });
        }
        let mut ancestors = Vec::new();
        for binding in options.ancestors {
            component(&binding.name)?;
            let parent = self.node(state, binding.parent)?;
            let child = self.node(state, binding.ino)?;
            if let Some(route) = self.route_child(parent, &binding.name) {
                if self.routes[route].mount.is_some() || child.backing.is_none() {
                    if child.route != Some(route) {
                        return Err(error("EAGAIN", "mount boundary changed"));
                    }
                    continue;
                }
            }
            if parent.mount != mount
                || child.mount != mount
                || parent.backing.is_none()
                || child.backing.is_none()
            {
                return Err(error("ENOTSUP", "atomic ancestry spans mount cores"));
            }
            if let Some(route) = self.route_ancestors(parent, child, &binding.name)? {
                ancestors.extend_from_slice(route);
            } else {
                ancestors.push(FuseAncestorBinding {
                    parent: parent.backing.unwrap(), name: binding.name.clone(), ino: child.backing.unwrap(),
                });
            }
        }
        Ok((entries, ancestors))
    }
    fn route_ancestors<'a>(
        &self, parent: &Node, child: &'a Node, name: &[u8],
    ) -> Result<Option<&'a [FuseAncestorBinding]>, String> {
        if let Some(route) = &child.route_backing {
            if Some(route.link.parent) != parent.backing || route.link.name != name
                || self.route_child(parent, name) != child.route
            {
                return Err(error("EAGAIN", "resolved mount route changed binding"));
            }
            Ok(Some(&route.ancestors))
        } else {
            Ok(None)
        }
    }
    fn acquired(
        &self,
        state: &mut State,
        parent: &Node,
        entry: FuseEntry,
    ) -> Result<FuseEntry, String> {
        let boundary = match entry.boundary {
            None => parent.boundary,
            Some(boundary)
                if boundary == entry.ino && entry.stat.metadata.kind == VfsEntryKind::Directory =>
            {
                0
            }
            Some(boundary) if Some(boundary) == state.nodes[&self.roots[parent.mount]].backing => {
                self.roots[parent.mount]
            }
            Some(boundary) if Some(boundary) == state.nodes[&parent.boundary].backing => {
                parent.boundary
            }
            Some(boundary) if Some(boundary) == parent.backing => parent.id,
            _ => return Err(error("ENOTSUP", "unqualifiable acquired boundary")),
        };
        self.retain_entry(
            state,
            parent.mount,
            Some(entry.ino),
            None,
            boundary,
            entry.stat,
            true,
            None,
        )
    }
    fn backing_page(
        &self,
        node: &Node,
        directory: &Directory,
        position: Position,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        let page = self.mounts[node.mount].core.readdir(
            node.backing.unwrap(),
            directory.backing.unwrap(),
            position.backing,
            maximum,
            options,
        )?;
        options.check()?;
        if page.entries.len() > maximum
            || maximum == 0 && page.eof
            || maximum != 0 && page.entries.is_empty() && !page.eof
        {
            return Err(error("EIO", "invalid backing directory page"));
        }
        let mut previous = position.backing;
        for entry in &page.entries {
            component(&entry.name).map_err(|_| error("EIO", "invalid backing directory name"))?;
            if entry.cookie == 0 || entry.cookie == previous {
                return Err(error("EIO", "invalid backing directory cookie"));
            }
            previous = entry.cookie;
        }
        Ok(page)
    }
    fn consume(
        &self,
        node: &Node,
        directory: &Directory,
        mut position: Position,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<(Position, FuseDirectoryPage), String> {
        let mut entries = Vec::new();
        let children = node
            .route
            .map_or(&[][..], |route| self.routes[route].children.as_slice());
        while position.synthetic < children.len() && entries.len() < maximum {
            options.check()?;
            let (name, route) = &children[position.synthetic];
            let kind = if let Some(mount) = self.routes[*route].mount {
                let core = &self.mounts[mount].core;
                let backing = self.state.lock().unwrap().nodes[&self.roots[mount]].backing.unwrap();
                let kind = core.getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?.metadata.kind;
                if !self.routes[*route].leaf && kind != VfsEntryKind::Directory {
                    return Err(error("ENOTDIR", "mounted root is not a directory"));
                }
                options.check()?;
                kind
            } else { VfsEntryKind::Directory };
            position.ordinal = position
                .ordinal
                .checked_add(1)
                .ok_or_else(|| error("ENOSPC", "directory cookie capacity exceeded"))?;
            position.synthetic += 1;
            entries.push(FuseDirectoryEntry {
                name: name.clone(),
                kind,
                cookie: position.ordinal,
            });
        }
        if position.synthetic < children.len() {
            return Ok((
                position,
                FuseDirectoryPage {
                    entries,
                    eof: false,
                },
            ));
        }
        if directory.backing.is_none() {
            return Ok((position, FuseDirectoryPage { entries, eof: true }));
        }
        while entries.len() < maximum {
            options.check()?;
            let page = self.backing_page(
                node,
                directory,
                position,
                (maximum - entries.len()).min(128),
                options,
            )?;
            for entry in page.entries {
                position.distance = position.distance.saturating_add(1);
                if entry.cookie == position.anchor {
                    return Err(error("EIO", "cyclic backing directory cookies"));
                }
                if position.distance == position.power {
                    position.anchor = entry.cookie;
                    position.power = position.power.saturating_mul(2);
                    position.distance = 0;
                }
                position.backing = entry.cookie;
                if children.iter().any(|(name, _)| name == &entry.name) {
                    continue;
                }
                position.ordinal = position
                    .ordinal
                    .checked_add(1)
                    .ok_or_else(|| error("ENOSPC", "directory cookie capacity exceeded"))?;
                entries.push(FuseDirectoryEntry {
                    cookie: position.ordinal,
                    ..entry
                });
            }
            if page.eof {
                return Ok((position, FuseDirectoryPage { entries, eof: true }));
            }
        }
        Ok((
            position,
            FuseDirectoryPage {
                entries,
                eof: false,
            },
        ))
    }
}

impl FuseFileSystem for MountFuse {
    fn same_inode(&self, ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String> {
        let mut state = self.live()?;
        options.check()?;
        let left = self.node(&state, ino)?.clone();
        let right = self.node(&state, other)?.clone();
        let _operation = self.operation(&mut state, vec![ino, other], None)?;
        drop(state);
        let result = match (left.backing, right.backing) {
            (Some(a), Some(b)) => compare_fuse_inodes(
                self.mounts[left.mount].core.as_ref(), a,
                self.mounts[right.mount].core.as_ref(), b, options,
            )?,
            _ => Some(ino == other),
        };
        options.check()?;
        Ok(result)
    }
    fn storage_identity(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        let result = if let Some(backing) = node.backing {
            self.mounts[node.mount].core.storage_identity(backing, options)?
        } else {
            Some(FuseStorageIdentity(StorageIdentity::Synthetic(ino)))
        };
        options.check()?;
        Ok(result)
    }

    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        let mut state = self.live()?;
        let entry;
        let ancestor;
        let (mount, mapped, pins) = match condition {
            FuseAtomicCondition::Revision { ino, expected } => {
                let node = self.node(&state, ino)?;
                let backing = node.backing.ok_or("ENOTSUP: virtual mount observation unavailable")?;
                (node.mount, FuseAtomicCondition::Revision { ino: backing, expected }, vec![ino])
            }
            FuseAtomicCondition::Entry(binding) => {
                validate_name(&binding.name)?;
                let node = self.node(&state, binding.parent)?;
                entry = FuseEntryBinding {
                    parent: node.backing.ok_or("ENOTSUP: virtual mount observation unavailable")?,
                    name: binding.name.clone(), expected: binding.expected.clone(),
                };
                (node.mount, FuseAtomicCondition::Entry(&entry), vec![binding.parent])
            }
            FuseAtomicCondition::Ancestor(binding) => {
                validate_name(&binding.name)?;
                let parent = self.node(&state, binding.parent)?;
                let target = self.node(&state, binding.ino)?;
                if parent.mount != target.mount { return Err("EXDEV: observation spans mounts".into()); }
                ancestor = if let Some(route) = self.route_ancestors(parent, target, &binding.name)? {
                    if route.len() != 1 {
                        return Err("ENOTSUP: atomic observation spans a resolved mount route".into());
                    }
                    route[0].clone()
                } else {
                    FuseAncestorBinding {
                        parent: parent.backing.ok_or("ENOTSUP: virtual mount observation unavailable")?,
                        name: binding.name.clone(),
                        ino: target.backing.ok_or("ENOTSUP: virtual mount observation unavailable")?,
                    }
                };
                (parent.mount, FuseAtomicCondition::Ancestor(&ancestor), vec![binding.parent, binding.ino])
            }
        };
        let _operation = self.operation(&mut state, pins, None)?;
        drop(state);
        let mut observed = self.mounts[mount].core.observe(mapped)?;
        observed.cancellation = crate::CancellationToken::linked([&observed.cancellation, &self.abort]);
        Ok(observed)
    }

    fn root(&self) -> FuseInode {
        self.inode(self.root)
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.closing.store(true, Ordering::Release);
        self.abort.cancel();
        Box::pin(async move {
            let pending: Vec<_> = self
                .state
                .lock()
                .map_err(|_| error("EIO", "mount state poisoned"))?
                .operations
                .values()
                .cloned()
                .collect();
            for done in pending {
                done.cancelled().await;
            }
            // Keep ownership in the registry until asynchronous restoration
            // settles. Dropping a destroy future must not discard live handles.
            let restores: Vec<_> = self
                .restores
                .lock()
                .map_err(|_| error("EIO", "mount restoration registry poisoned"))?
                .values()
                .cloned()
                .collect();
            for lease in restores {
                self.record_cleanup(lease.retire().await);
            }
            let cleanups = self.state.lock().unwrap().failed_cleanups.clone();
            for lease in cleanups {
                self.remove_failed_cleanup(lease).await;
            }
            let work = {
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| error("EIO", "mount state poisoned"))?;
                if let Some(result) = &state.destroyed {
                    return result.clone();
                }
                if state.destroying {
                    None
                } else {
                    state.destroying = true;
                    state.identities.clear();
                    Some((
                        std::mem::take(&mut state.files),
                        std::mem::take(&mut state.directories),
                        std::mem::take(&mut state.nodes),
                        state.cleanup_failure.take(),
                    ))
                }
            };
            let Some((files, directories, nodes, mut failure)) = work else {
                self.destruction_done.cancelled().await;
                return self
                    .state
                    .lock()
                    .map_err(|_| error("EIO", "mount state poisoned"))?
                    .destroyed
                    .as_ref()
                    .unwrap()
                    .clone();
            };
            let mut completion = DestructionCompletion {
                fs: self,
                result: Err(error("EIO", "mount destruction interrupted")),
            };
            // Backing callbacks can host-suspend or re-enter this view. Keep the
            // state unlocked; other destroy futures await the shared result.
            for file in files.values() {
                let node = &nodes[&file.node];
                if let Err(reason) = self.mounts[node.mount]
                    .core
                    .release(node.backing.unwrap(), file.backing, &FuseReleaseOptions { discard: true })
                {
                    failure.get_or_insert(reason);
                }
            }
            for directory in directories.values() {
                let node = &nodes[&directory.node];
                if let Some(backing) = directory.backing {
                    if let Err(reason) = self.mounts[node.mount]
                        .core
                        .releasedir(node.backing.unwrap(), backing)
                    {
                        failure.get_or_insert(reason);
                    }
                }
            }
            if let Err(reason) = self.forget_nodes(nodes.into_values().collect()) {
                failure.get_or_insert(reason);
            }
            let result = failure.map_or(Ok(()), Err);
            completion.result = result.clone();
            drop(completion);
            result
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
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(self.publish_files(files, options))
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut state = self.live()?;
        options.check()?;
        component(name)?;
        let node = self.node(&state, parent)?.clone();
        if node.kind != VfsEntryKind::Directory {
            return Err(error("ENOTDIR", "mount lookup requires directory"));
        }
        let _operation = self.operation(&mut state, vec![parent], None)?;
        drop(state);
        let core = &self.mounts[node.mount].core;
        if let Some(backing) = node.backing {
            core.access(backing, 1, &FuseAccessOptions { operation: options.clone(), ..Default::default() })?;
            options.check()?;
        }
        let route = self.route_child(&node, name);
        if let Some(mount) = route.and_then(|route| self.routes[route].mount) {
            let core = &self.mounts[mount].core;
            let backing = self.state.lock().unwrap().nodes[&self.roots[mount]].backing.unwrap();
            let stat = core.getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?;
            options.check()?;
            if !self.routes[route.unwrap()].leaf && stat.metadata.kind != VfsEntryKind::Directory {
                return Err(error("ENOTDIR", "mounted root is not a directory"));
            }
            let leaf = self.routes[route.unwrap()].leaf && stat.metadata.kind != VfsEntryKind::Symlink;
            let mut entry = self.retain_entry(
                &mut self.state.lock().unwrap(), mount, Some(backing), route,
                self.roots[mount], stat, false, None,
            )?;
            if leaf {
                // A terminal inode occupies this namespace; it is not a new
                // directory authority through which a symlink could escape.
                entry.boundary = Some(self.inode(node.boundary));
            }
            return Ok(entry);
        }
        let mut entry = if let Some(backing) = node.backing {
            match core.lookup(backing, name, options) {
                Ok(entry) => Some(entry),
                Err(reason) if route.is_some() && reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            }
        } else { None };
        if let Err(reason) = options.check() {
            if let Some(entry) = entry { self.record_cleanup(core.forget(entry.ino, 1)); }
            return Err(reason);
        }
        let mut resolved = None;
        let mut route_backing = None;
        let mut acquired = true;
        if route.is_some_and(|route| self.routes[route].leaf_ancestor) && entry.as_ref()
            .is_some_and(|entry| entry.stat.metadata.kind == VfsEntryKind::Symlink)
        {
            let link = FuseAncestorBinding {
                parent: node.backing.unwrap(), name: name.to_vec(), ino: entry.as_ref().unwrap().ino,
            };
            let resolution = (|| {
                let root = self.state.lock().unwrap().nodes[&node.boundary].backing
                    .ok_or_else(|| error("EACCES", "route has no retained backing root"))?;
                let root_path = core.getpath(root, options)?;
                let parent_path = core.getpath(link.parent, options)?;
                let relative = if root_path == b"/" {
                    parent_path.strip_prefix(b"/")
                } else {
                    parent_path.strip_prefix(root_path.as_slice()).and_then(|rest| {
                        if rest.is_empty() { Some(rest) } else { rest.strip_prefix(b"/") }
                    })
                }.ok_or_else(|| error("EAGAIN", "route parent left its retained root"))?;
                let mut path = relative.to_vec();
                if !path.is_empty() { path.push(b'/'); }
                path.extend_from_slice(name);
                let mut path = crate::vfs::fuse_runtime::resolve_fuse_path(core.as_ref(), &path,
                    &crate::vfs::fuse_runtime::ResolveFusePathOptions {
                        root: Some(root), operation: options.clone(), ..Default::default()
                    })?;
                // getpath is only a display operand. The rewalk must recover the
                // original retained parent/name/inode before it grants authority.
                if !path.ancestors.contains(&link) {
                    self.record_cleanup(path.forget());
                    return Err(error("EAGAIN", "route symlink changed during resolution"));
                }
                Ok(path)
            })();
            let cleanup = core.forget(link.ino, 1);
            match resolution {
                Ok(mut path) => {
                    if let Err(reason) = cleanup {
                        self.record_cleanup(path.forget());
                        return Err(reason);
                    }
                    entry = Some(path.entry.clone());
                    route_backing = Some(RouteBacking {
                        link, ancestors: path.ancestors.clone(), lookups: Vec::new(),
                    });
                    acquired = false;
                    resolved = Some(path);
                }
                Err(reason) if (reason.starts_with("ENOENT:") || reason.starts_with("ENOTDIR:"))
                    && !reason.contains("; lookup cleanup also failed:") =>
                {
                    cleanup?;
                    entry = None;
                }
                Err(reason) => {
                    self.record_cleanup(cleanup);
                    return Err(reason);
                }
            }
        }
        if route.is_some() && entry.as_ref()
            .is_none_or(|entry| entry.stat.metadata.kind != VfsEntryKind::Directory) {
            if let Some(path) = &mut resolved { path.forget()?; }
            else if let Some(entry) = entry { core.forget(entry.ino, 1)?; }
            return self.retain_entry(
                &mut self.state.lock().unwrap(), node.mount, None, route,
                node.boundary, virtual_stat(), false, None,
            );
        }
        let entry = entry.ok_or_else(|| error("ENOENT", "mount entry missing"))?;
        let mut state = self.state.lock().unwrap();
        let boundary = match entry.boundary {
            None => node.boundary,
            Some(boundary) if boundary == entry.ino && entry.stat.metadata.kind == VfsEntryKind::Directory => 0,
            Some(boundary) if Some(boundary) == state.nodes[&self.roots[node.mount]].backing => self.roots[node.mount],
            Some(boundary) if Some(boundary) == state.nodes[&node.boundary].backing => node.boundary,
            Some(boundary) if Some(boundary) == node.backing => parent.id,
            _ => {
                drop(state);
                if let Some(path) = &mut resolved { self.record_cleanup(path.forget()); }
                else { self.record_cleanup(core.forget(entry.ino, 1)); }
                return Err(error("ENOTSUP", "unqualifiable backing boundary"));
            }
        };
        let ino = entry.ino;
        let result = self.retain_entry(
            &mut state, node.mount, Some(ino), route, boundary, entry.stat, acquired, route_backing,
        );
        if let (Ok(entry), Some(path)) = (&result, &mut resolved) {
            state.nodes.get_mut(&entry.ino.id).unwrap().route_backing.as_mut().unwrap().lookups =
                path.take_lookups();
        }
        drop(state);
        if result.is_err() && acquired { self.record_cleanup(core.forget(ino, 1)); }
        if let Some(path) = &mut resolved { self.record_cleanup(path.forget()); }
        result
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        let mut state = self.live()?;
        let node = self.node(&state, ino)?;
        if count > node.references {
            return Err(error("EINVAL", "too many mount references forgotten"));
        }
        let _operation = self.operation(&mut state, vec![], None)?;
        state.nodes.get_mut(&ino.id).unwrap().references -= count;
        let mut retired = Vec::new();
        self.collect(&mut state, ino.id, &mut retired);
        drop(state);
        self.forget_nodes(retired)
    }
    fn access(&self, ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String> {
        let mut state = self.live()?;
        options.operation.check()?;
        let node = self.node(&state, ino)?.clone();
        if mask > 7 || options.append_bytes.is_some() && mask & 2 == 0 {
            return Err(error("EINVAL", "invalid access mask"));
        }
        if mask & 2 != 0 && (self.mounts[node.mount].read_only || node.backing.is_none()) {
            return Err(error("EROFS", "read-only mount"));
        }
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        if options.synchronization.is_some()
            && (node.backing.is_none() || !self.mounts[node.mount].core.supports_fsync()) {
            return Err(error("ENOTSUP", "synchronization unavailable"));
        }
        if let Some(backing) = node.backing {
            self.mounts[node.mount]
                .core
                .access(backing, mask, options)?;
        }
        options.operation.check()
    }
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        if node.kind != VfsEntryKind::Directory {
            return Err(error("ENOTDIR", "mount inode is not a directory"));
        }
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        if let Some(backing) = node.backing.filter(|_| node.route_backing.is_none()) {
            let mount = &self.mounts[node.mount];
            let path = mount.core.getpath(backing, options)?;
            options.check()?;
            if !path.starts_with(b"/") {
                return Err(error("EIO", "backing directory path is not absolute"));
            }
            if mount.path == "/" {
                return Ok(path);
            }
            let mut result = mount.path.as_bytes().to_vec();
            if path != b"/" {
                result.extend_from_slice(&path);
            }
            return Ok(result);
        }
        let mut pending = vec![(0, Vec::new())];
        while let Some((route, path)) = pending.pop() {
            options.check()?;
            if node.route == Some(route) {
                return Ok(if path.is_empty() { vec![b'/'] } else { path });
            }
            for (name, child) in &self.routes[route].children {
                let mut path = path.clone();
                path.push(b'/');
                path.extend_from_slice(name);
                pending.push((*child, path));
            }
        }
        Err(error("ENOENT", "directory is outside this mount view"))
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &crate::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut state = self.live()?;
        options.operation.check()?;
        let node = self.node(&state, ino)?.clone();
        let fh = fh
            .map(|fh| self.file(&state, ino, fh).map(|(_, file)| file.backing))
            .transpose()?;
        let _operation = self.operation(&mut state, vec![ino], fh.map(|fh| (ino.id, Handle::File(fh))))?;
        drop(state);
        let stat = if let Some(backing) = node.backing {
            self.mounts[node.mount].core.getattr(backing, fh, options)?
        } else {
            if options.expected.is_some() { return Err("ENOTSUP: synthetic directory has no revision".into()); }
            virtual_stat()
        };
        options.operation.check()?;
        Ok(self.qualify(&node, stat))
    }
    fn open_snapshot<'a>(
        &'a self,
        ino: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let (node, backing, id, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.node(&state, ino)?.clone();
                let backing = node.backing
                    .ok_or_else(|| error("ENOTSUP", "synthetic directory has no snapshot"))?;
                let id = state.allocate()?;
                let operation = self.operation(&mut state, vec![ino], None)?;
                (node, backing, id, operation)
            };
            let cancel = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            let controls = FuseOptions { cancel: Some(&cancel), check: options.check, removal: options.removal.clone() };
            let core = &self.mounts[node.mount].core;
            let handle = operation.await_backing(core.open_snapshot(backing, &controls)).await?;
            if let Err(reason) = options.check() {
                self.record_cleanup(core.release(backing, handle, &FuseReleaseOptions { discard: true }));
                return Err(reason);
            }
            let mut state = self.state.lock().unwrap();
            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
            state.files.insert(id, File { node: ino.id, backing: handle });
            Ok(FuseFileHandle { scope: self.scope, id })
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
            let (node, backing, id, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.node(&state, ino)?.clone();
                let backing = node.backing
                    .ok_or_else(|| error("ENOTSUP", "synthetic directory has no read range"))?;
                let id = state.allocate()?;
                let operation = self.operation(&mut state, vec![ino], None)?;
                (node, backing, id, operation)
            };
            let cancel = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            let controls = FuseOptions { cancel: Some(&cancel), check: options.check, removal: options.removal.clone() };
            let core = &self.mounts[node.mount].core;
            let handle = operation.await_backing(core.open_read_range(backing, start, end_exclusive, &controls)).await?;
            if let Err(reason) = options.check() {
                self.record_cleanup(core.release(backing, handle, &FuseReleaseOptions { discard: true }));
                return Err(reason);
            }
            let mut state = self.state.lock().unwrap();
            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
            state.files.insert(id, File { node: ino.id, backing: handle });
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
            let (node, backing, id, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.operation.check()?;
                let node = self.node(&state, ino)?.clone();
                if self.mounts[node.mount].read_only && open.access != FuseAccess::Read {
                    return Err(error("EROFS", "read-only mount"));
                }
                let backing = node
                    .backing
                    .ok_or_else(|| error("EISDIR", "synthetic directory"))?;
                let id = state.allocate()?;
                let (entries, ancestors) = self.guards(&state, node.mount, options)?;
                let mut pins = vec![ino];
                Self::mutation_pins(&mut pins, options);
                let operation = self.operation(&mut state, pins, None)?;
                (node, backing, id, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.operation.cancel].into_iter().flatten(),
            );
            let mapped_options = FuseMutationOptions {
                operation: FuseOptions { cancel: Some(&combined), check: options.operation.check, removal: options.operation.removal.clone() },
                entries: &entries, ancestors: &ancestors, observations: options.observations,
            };

            let core = &self.mounts[node.mount].core;
            if open.synchronization.is_some() && !core.supports_fsync() {
                return Err(error("ENOTSUP", "synchronization unavailable"));
            }
            let handle = operation
                .await_backing(core.open(backing, open, &mapped_options))
                .await?;
            if let Err(reason) = options.operation.check() {
                if let Err(cleanup) = core.release(backing, handle, &FuseReleaseOptions { discard: true }) {
                    self.record_cleanup(Err(cleanup));
                }
                return Err(reason);
            }
            let mut state = self.state.lock().unwrap();
            state.nodes.get_mut(&ino.id).unwrap().opens += 1;
            state.files.insert(
                id,
                File {
                    node: ino.id,
                    backing: handle,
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
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let result =
            self.mounts[node.mount]
                .core
                .file_info(node.backing.unwrap(), file.backing, options)?;
        options.check()?;
        Ok(result)
    }
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let result =
            self.mounts[node.mount]
                .core
                .seek_end(node.backing.unwrap(), file.backing, options)?;
        options.check()?;
        Ok(result)
    }
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let result = self.mounts[node.mount].core.probe_read(
            node.backing.unwrap(),
            file.backing,
            options,
        )?;
        options.check()?;
        Ok(result)
    }
    fn set_noatime(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        self.mounts[node.mount].core.set_noatime(node.backing.unwrap(), file.backing, options)?;
        options.check()
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let result = self.mounts[node.mount].core.read(
            node.backing.unwrap(),
            file.backing,
            offset,
            size,
            options,
        )?;
        options.check()?;
        Ok(result)
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        let mut state = self.live()?;
        options.operation.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        if self.mounts[node.mount].read_only {
            return Err(error("EROFS", "read-only mount"));
        }
        let (entries, ancestors) = self.guards(&state, node.mount, options)?;
        let mut pins = vec![ino];
        Self::mutation_pins(&mut pins, options);
        let _operation = self.operation(&mut state, pins, Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let mapped = FuseMutationOptions { operation: options.operation.clone(), entries: &entries, ancestors: &ancestors, observations: options.observations };
        self.mounts[node.mount].core.write(
            node.backing.unwrap(),
            file.backing,
            offset,
            bytes,
            &mapped,
        )
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        let mut state = self.live()?;
        options.operation.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        if self.mounts[node.mount].read_only {
            return Err(error("EROFS", "read-only mount"));
        }
        let (entries, ancestors) = self.guards(&state, node.mount, options)?;
        let mut pins = vec![ino];
        Self::mutation_pins(&mut pins, options);
        let _operation = self.operation(&mut state, pins, Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        let mapped = FuseMutationOptions { operation: options.operation.clone(), entries: &entries, ancestors: &ancestors, observations: options.observations };
        self.mounts[node.mount]
            .core
            .append(node.backing.unwrap(), file.backing, bytes, &mapped)
    }
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        let mut state = self.live()?;
        options.operation.check()?;
        let selected = options
            .entries
            .first()
            .map(|binding| binding.parent)
            .or_else(|| options.ancestors.last().map(|binding| binding.ino))
            .unwrap_or_else(|| self.root());
        let node = self.node(&state, selected)?.clone();
        let (entries, ancestors) = self.guards(&state, node.mount, options)?;
        let mut pins = vec![selected];
        Self::mutation_pins(&mut pins, options);
        let _operation = self.operation(&mut state, pins, None)?;
        drop(state);
        self.mounts[node.mount]
            .core
            .check_entries(&FuseMutationOptions {
                operation: options.operation.clone(),
                entries: &entries,
                ancestors: &ancestors,
                observations: options.observations,
            })
    }
    fn create_anonymous<'a>(
        &'a self,
        parent: FuseInode,
        mode: u32,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let (node, id, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.node(&state, parent)?.clone();
                if node.kind != VfsEntryKind::Directory {
                    return Err(error(
                        "ENOTDIR",
                        "anonymous file parent must be a directory",
                    ));
                }
                if self.mounts[node.mount].read_only || node.backing.is_none() {
                    return Err(error("EROFS", "read-only mount"));
                }
                let id = state.allocate()?;
                let pins = vec![parent];
                let operation = self.operation(&mut state, pins, None)?;
                (node, id, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            let mapped_options = FuseOptions {
                cancel: Some(&combined),
                check: options.check,
                removal: options.removal.clone(),
            };

            let core = &self.mounts[node.mount].core;
            let created = operation
                .await_backing(core.create_anonymous(node.backing.unwrap(), mode, &mapped_options))
                .await?;
            let backing = created.entry.ino;
            let acquired = {
                let mut state = self.state.lock().unwrap();
                self.acquired(&mut state, &node, created.entry).inspect(|entry| {
                    state.nodes.get_mut(&entry.ino.id).unwrap().opens += 1;
                    state.files.insert(
                        id,
                        File {
                            node: entry.ino.id,
                            backing: created.fh,
                        },
                    );
                })
            };
            match acquired {
                Ok(entry) => Ok(FuseCreatedEntry {
                    entry,
                    fh: FuseFileHandle {
                        scope: self.scope,
                        id,
                    },
                    creation: created.creation,
                    cleanup: created.cleanup,
                }),
                Err(reason) => {
                    let cleanup = created.cleanup.map(|lease| self.remove_failed_cleanup(lease));
                    if let Err(cleanup) = core.release(backing, created.fh, &FuseReleaseOptions { discard: true }) {
                        self.record_cleanup(Err(cleanup));
                    }
                    self.record_cleanup(core.forget(backing, 1));
                    if let Some(cleanup) = cleanup {
                        cleanup.await;
                    }
                    Err(reason)
                }
            }
        })
    }
    fn prepare_tree_cleanup<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        ino: FuseInode,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Arc<dyn FuseTreeCleanup>> {
        Box::pin(async move {
            let (node, child, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let child = self.node(&state, ino)?.clone();
                if child.mount != node.mount || child.backing.is_none() {
                    return Err(error("EXDEV", "cleanup spans mounts"));
                }
                let (entries, ancestors) = self.guards(&state, node.mount, options)?;
                let mut pins = vec![parent, ino];
                Self::mutation_pins(&mut pins, options);
                let operation = self.operation(&mut state, pins, None)?;
                (node, child, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            let lease = operation
                .await_backing(self.mounts[node.mount].core.prepare_tree_cleanup(
                    node.backing.unwrap(),
                    name,
                    child.backing.unwrap(),
                    &FuseMutationOptions {
                        operation: FuseOptions {
                            cancel: Some(&combined),
                            check: options.operation.check,
                            removal: options.operation.removal.clone(),
                        },
                        entries: &entries,
                        ancestors: &ancestors,
                        observations: options.observations,
                    },
                ))
                .await?;
            if let Err(reason) = options.operation.check() {
                self.remove_failed_cleanup(lease).await;
                return Err(reason);
            }
            Ok(lease)
        })
    }
    fn check_tree_cleanup(
        &self,
        cleanup: &Arc<dyn FuseTreeCleanup>,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let pins = vec![ino];
        let _operation = self.operation(&mut state, pins, None)?;
        drop(state);
        self.mounts[node.mount].core.check_tree_cleanup(
            cleanup,
            node.backing
                .ok_or_else(|| error("ENOTSUP", "synthetic cleanup unavailable"))?,
            options,
        )
    }
    fn remove_recursive<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let (node, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            operation
                .await_backing(self.mounts[node.mount].core.remove_recursive(
                    node.backing.unwrap(),
                    name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: options.mutation.observations,
                        },
                        expected: options.expected.clone(),
                        return_receipt: options.return_receipt,
                    },
                ))
                .await
        })
    }
    fn remove_tree<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let (node, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            operation
                .await_backing(self.mounts[node.mount].core.remove_tree(
                    node.backing.unwrap(),
                    name,
                    &FuseTreeRemoveOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: options.mutation.observations,
                        },
                        expected: options.expected.clone(),
                    },
                ))
                .await
        })
    }
    fn supports_symlink_publication(&self) -> bool {
        self.mounts.iter().any(|mount| mount.core.supports_symlink_publication())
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
            let (node, entries, ancestors, remove, backup, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let (remove, _) = self.guards(
                    &state,
                    node.mount,
                    &FuseMutationOptions {
                        operation: options.mutation.operation.clone(),
                        entries: options.remove,
                        ancestors: &[],
                        observations: options.mutation.observations,
                    },
                )?;
                let backup = if let Some(backup) = &options.backup {
                    let destination = self.mutation_parent(&state, backup.parent, &backup.name)?;
                    if destination.mount != node.mount {
                        return Err(error("EXDEV", "publication backup spans mounts"));
                    }
                    let (entries, ancestors) = self.guards(&state, node.mount, &backup.mutation)?;
                    Some((destination.backing.unwrap(), entries, ancestors))
                } else {
                    None
                };

                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                pins.extend(options.remove.iter().map(|binding| binding.parent));
                if let Some(backup) = &options.backup {
                    pins.push(backup.parent);
                    Self::mutation_pins(&mut pins, &backup.mutation);
                }
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, remove, backup, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel, options.backup.as_ref().and_then(|b| b.mutation.operation.cancel)]
                    .into_iter()
                    .flatten(),
            );
            let mapped = FusePublicationOptions {
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&combined),
                        check: options.mutation.operation.check,
                        removal: options.mutation.operation.removal.clone(),
                    },
                    entries: &entries,
                    ancestors: &ancestors,
                    observations: options.mutation.observations,
                },
                expected: options.expected.clone(),
                max_bytes: options.max_bytes,
                mode: options.mode,
                atime_ns: options.atime_ns,
                mtime_ns: options.mtime_ns,
                own_cleanup: options.own_cleanup,
                preserve_identity: options.preserve_identity,
                reserve_copy_up_capacity: options.reserve_copy_up_capacity,
                remove: &remove,
                backup: options.backup.as_ref().zip(backup.as_ref()).map(
                    |(original, (parent, entries, ancestors))| FusePublicationBackup {
                    rename: original.rename,
                        mutation: FuseMutationOptions {
                            operation: original.mutation.operation.clone(),
                            entries,
                            ancestors,
                            observations: original.mutation.observations,
                        },
                        parent: *parent,
                        name: original.name.clone(),
                        expected: original.expected.clone(),
                    },
                ),
            };

            let core = &self.mounts[node.mount].core;
            let entry = operation
                .await_backing(core.publish_symlink(node.backing.unwrap(), name, target, &mapped))
                .await?;
            let backing = entry.ino;
            let mut state = self.state.lock().unwrap();
            let result = self.acquired(&mut state, &node, entry);
            drop(state);
            if result.is_err() {
                if let Err(cleanup) = core.forget(backing, 1) {
                    self.record_cleanup(Err(cleanup));
                }
            }
            result
        })
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let (node, entries, ancestors, id, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;

                let id = state.allocate()?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, id, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );
            let mapped = FuseCreateOptions {
                synchronization: options.synchronization,
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&combined),
                        check: options.mutation.operation.check,
                        removal: options.mutation.operation.removal.clone(),
                    },
                    entries: &entries,
                    ancestors: &ancestors,
                    observations: options.mutation.observations,
                },
                write_operation: options.write_operation,
                expected: options.expected.clone(),
                flag: options.flag,
                access: options.access,
                mode: options.mode,
                own_cleanup: options.own_cleanup,
            };

            let core = &self.mounts[node.mount].core;
            if options.synchronization.is_some() && !core.supports_fsync() {
                return Err(error("ENOTSUP", "synchronization unavailable"));
            }
            let created = operation
                .await_backing(core.create(node.backing.unwrap(), name, &mapped))
                .await?;
            let backing = created.entry.ino;
            let acquired = {
                let mut state = self.state.lock().unwrap();
                self.acquired(&mut state, &node, created.entry).inspect(|entry| {
                    state.nodes.get_mut(&entry.ino.id).unwrap().opens += 1;
                    state.files.insert(
                        id,
                        File {
                            node: entry.ino.id,
                            backing: created.fh,
                        },
                    );
                })
            };
            match acquired {
                Ok(entry) => Ok(FuseCreatedEntry {
                    entry,
                    fh: FuseFileHandle {
                        scope: self.scope,
                        id,
                    },
                    creation: created.creation,
                    cleanup: created.cleanup,
                }),
                Err(reason) => {
                    let cleanup = created.cleanup.map(|lease| self.remove_failed_cleanup(lease));
                    if let Err(cleanup) = core.release(backing, created.fh, &FuseReleaseOptions { discard: true }) {
                        self.record_cleanup(Err(cleanup));
                    }
                    self.record_cleanup(core.forget(backing, 1));
                    if let Some(cleanup) = cleanup {
                        cleanup.await;
                    }
                    Err(reason)
                }
            }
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
            let (node, entries, ancestors, restore_id, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let restore_id = state.allocate()?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, restore_id, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );
            let mapped = FuseMkdirOptions {
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&combined),
                        check: options.mutation.operation.check,
                        removal: options.mutation.operation.removal.clone(),
                    },
                    entries: &entries,
                    ancestors: &ancestors,
                    observations: options.mutation.observations,
                },
                expected: options.expected.clone(),
                materialize: options.materialize,
                own_cleanup: options.own_cleanup,
                restore_mode: options.restore_mode,
            };
            let core = &self.mounts[node.mount].core;
            let mut created = operation
                .await_backing(core.mkdir(node.backing.unwrap(), name, mode, &mapped))
                .await?;
            let backing = created.entry.ino;
            let acquired = {
                let mut state = self.state.lock().unwrap();
                self.acquired(&mut state, &node, created.entry)
            };
            match acquired {
                Ok(entry) => Ok(FuseDirectoryCreation {
                    entry,
                    cleanup: created.cleanup,
                    mode_restore: created
                        .mode_restore
                        .map(|lease| self.own_restore(restore_id, lease, None)),
                }),
                Err(reason) => {
                    if let Some(lease) = created.mode_restore {
                        // Keep failed-creation cleanup registered across suspension
                        // and dropped futures; restore the mode before removing it.
                        let lease = self.own_restore(restore_id, lease, created.cleanup.take());
                        self.record_cleanup(core.forget(backing, 1));
                        self.record_cleanup(lease.restore().await);
                        return Err(reason);
                    }
                    let cleanup = created.cleanup.map(|lease| self.remove_failed_cleanup(lease));
                    self.record_cleanup(core.forget(backing, 1));
                    if let Some(cleanup) = cleanup {
                        cleanup.await;
                    }
                    Err(reason)
                }
            }
        })
    }
    fn trash_put<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let (node, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let operation = self.operation(&mut state, vec![parent], None)?;
                (node, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            operation
                .await_backing(self.mounts[node.mount].core.trash_put(
                    node.backing.unwrap(),
                    name,
                    &FuseOptions {
                        cancel: Some(&combined),
                        check: options.check,
                        removal: options.removal.clone(),
                    },
                ))
                .await
        })
    }
    fn trash_list<'a>(
        &'a self,
        directory: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        Box::pin(async move {
            let (node, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.node(&state, directory)?.clone();
                if node.kind != VfsEntryKind::Directory {
                    return Err(error(
                        "ENOTDIR",
                        "trash provider selector is not a directory",
                    ));
                }
                if node.backing.is_none() {
                    return Err(error(
                        "ENOTSUP",
                        "synthetic directory has no trash provider",
                    ));
                }
                let operation = self.operation(&mut state, vec![directory], None)?;
                (node, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            operation
                .await_backing(self.mounts[node.mount].core.trash_list(
                    node.backing.unwrap(),
                    &FuseOptions {
                        cancel: Some(&combined),
                        check: options.check,
                        removal: options.removal.clone(),
                    },
                ))
                .await
        })
    }
    fn trash_restore<'a>(
        &'a self,
        directory: FuseInode,
        item: &'a str,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let (node, operation) = {
                let mut state = self.live()?;
                options.check()?;
                let node = self.node(&state, directory)?.clone();
                if node.kind != VfsEntryKind::Directory {
                    return Err(error(
                        "ENOTDIR",
                        "trash provider selector is not a directory",
                    ));
                }
                if self.mounts[node.mount].read_only || node.backing.is_none() {
                    return Err(error("EROFS", "read-only mount"));
                }
                let operation = self.operation(&mut state, vec![directory], None)?;
                (node, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.cancel].into_iter().flatten(),
            );
            operation
                .await_backing(self.mounts[node.mount].core.trash_restore(
                    node.backing.unwrap(),
                    item,
                    &FuseOptions {
                        cancel: Some(&combined),
                        check: options.check,
                        removal: options.removal.clone(),
                    },
                ))
                .await
        })
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            let (node, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            operation
                .await_backing(self.mounts[node.mount].core.unlink(
                    node.backing.unwrap(),
                    name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: options.mutation.observations,
                        },
                        expected: options.expected.clone(),
                        return_receipt: options.return_receipt,
                    },
                ))
                .await
        })
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            let (node, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            operation
                .await_backing(self.mounts[node.mount].core.rmdir(
                    node.backing.unwrap(),
                    name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: options.mutation.observations,
                        },
                        expected: options.expected.clone(),
                        return_receipt: options.return_receipt,
                    },
                ))
                .await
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
            let (node, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let (entries, ancestors) = self.guards(&state, node.mount, options)?;
                let mut pins = vec![parent];
                Self::mutation_pins(&mut pins, options);
                let operation = self.operation(&mut state, pins, None)?;
                (node, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            let core = &self.mounts[node.mount].core;
            let entry = operation
                .await_backing(core.symlink(
                    node.backing.unwrap(),
                    name,
                    target,
                    &FuseMutationOptions {
                        operation: FuseOptions {
                            cancel: Some(&combined),
                            check: options.operation.check,
                            removal: options.operation.removal.clone(),
                        },
                        entries: &entries,
                        ancestors: &ancestors,
                        observations: options.observations,
                    },
                ))
                .await?;
            let backing = entry.ino;
            let mut state = self.state.lock().unwrap();
            let result = self.acquired(&mut state, &node, entry);
            drop(state);
            if result.is_err() {
                if let Err(cleanup) = core.forget(backing, 1) {
                    self.record_cleanup(Err(cleanup));
                }
            }
            result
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
            let source = self.lookup(parent, name, &options.mutation.operation)?;
            self.forget(source.ino, 1)?;
            let (node, other, entries, ancestors, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let other = self.mutation_parent(&state, destination, new_name)?;
                if node.mount != other.mount {
                    return Err(error("EXDEV", "rename spans mounts"));
                }
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let mut pins = vec![parent, destination];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, other, entries, ancestors, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            operation
                .await_backing(self.mounts[node.mount].core.rename(
                    node.backing.unwrap(),
                    name,
                    other.backing.unwrap(),
                    new_name,
                    &FuseRenameOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: options.mutation.observations,
                        },
                        no_replace: options.no_replace,
                    },
                ))
                .await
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
        let (source, target, _operation) = {
            let mut state = self.live()?;
            let source = self.mutation_parent(&state, source_parent, source_name)?;
            let target = self.mutation_parent(&state, target_parent, target_name)?;
            if source.mount != target.mount { return Err(error("EXDEV", "link spans mounts")); }
            let operation = self.operation(&mut state, vec![source_parent, target_parent], None)?;
            (source, target, operation)
        };
        self.mounts[source.mount].core.check_link(source.backing.unwrap(), source_name, target.backing.unwrap(), target_name, options)?;
        options.check()
    }
    fn link<'a>(
        &'a self,
        ino: FuseInode,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            let (node, source, entries, ancestors, backup, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.mutation_parent(&state, parent, name)?;
                let source = self.node(&state, ino)?.clone();
                if source.mount != node.mount {
                    return Err(error("EXDEV", "link spans mounts"));
                }
                let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
                let backup = if let Some(backup) = &options.backup {
                    let destination = self.mutation_parent(&state, backup.parent, &backup.name)?;
                    if node.mount != destination.mount { return Err(error("EXDEV", "link backup spans mounts")); }
                    let (entries, ancestors) = self.guards(&state, node.mount, &backup.mutation)?;
                    Some((destination.backing.unwrap(), entries, ancestors))
                } else { None };
                let mut pins = vec![parent, ino];
                if let Some(backup) = &options.backup {
                    pins.push(backup.parent);
                    Self::mutation_pins(&mut pins, &backup.mutation);
                }
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation = self.operation(&mut state, pins, None)?;
                (node, source, entries, ancestors, backup, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel, options.backup.as_ref().and_then(|b| b.mutation.operation.cancel)]
                    .into_iter()
                    .flatten(),
            );

            let core = &self.mounts[node.mount].core;
            let entry = operation
                .await_backing(
                    core.link(
                        source
                            .backing
                            .ok_or_else(|| error("EPERM", "cannot link synthetic directory"))?,
                        node.backing.unwrap(),
                        name,
                        &FuseLinkOptions {
                            mutation: FuseMutationOptions {
                                operation: FuseOptions {
                                    cancel: Some(&combined),
                                    check: options.mutation.operation.check,
                                    removal: options.mutation.operation.removal.clone(),
                                },
                                entries: &entries,
                                ancestors: &ancestors,
                                observations: options.mutation.observations,
                            },
                            expected: options.expected.clone(),
                            backup: options.backup.as_ref().zip(backup.as_ref()).map(|(original, (parent, entries, ancestors))| FusePublicationBackup {
                                rename: original.rename, parent: *parent, name: original.name.clone(), expected: original.expected.clone(),
                                mutation: FuseMutationOptions { operation: original.mutation.operation.clone(), entries, ancestors, observations: original.mutation.observations },
                            }),
                        },
                    ),
                )
                .await?;
            let backing = entry.ino;
            let mut state = self.state.lock().unwrap();
            let result = self.acquired(&mut state, &node, entry);
            drop(state);
            if result.is_err() {
                if let Err(cleanup) = core.forget(backing, 1) {
                    self.record_cleanup(Err(cleanup));
                }
            }
            result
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
            let (node, fh, entries, ancestors, foreign, operation) = {
                let mut state = self.live()?;
                options.mutation.operation.check()?;
                let node = self.node(&state, ino)?.clone();
                if self.mounts[node.mount].read_only || node.backing.is_none() {
                    return Err(error("EROFS", "read-only mount"));
                }
                let fh = fh
                    .map(|fh| self.file(&state, ino, fh).map(|(_, file)| file.backing))
                    .transpose()?;
                let mut local = Vec::new();
                let mut foreign = Vec::new();
                for binding in options.mutation.ancestors {
                    component(&binding.name)?;
                    let parent = self.node(&state, binding.parent)?;
                    let child = self.node(&state, binding.ino)?;
                    if parent.mount != node.mount && parent.mount == child.mount
                        && let (Some(parent_backing), Some(child_backing)) = (parent.backing, child.backing)
                        && self.route_child(parent, &binding.name)
                            .is_none_or(|route| self.routes[route].mount.is_none())
                    {
                        if let Some(route) = self.route_ancestors(parent, child, &binding.name)? {
                            foreign.extend(route.iter().cloned().map(|binding| (parent.mount, binding)));
                        } else {
                            foreign.push((parent.mount, FuseAncestorBinding {
                                parent: parent_backing, name: binding.name.clone(), ino: child_backing,
                            }));
                        }
                    } else {
                        local.push(binding.clone());
                    }
                }
                let (entries, ancestors) = self.guards(&state, node.mount, &FuseMutationOptions {
                    operation: options.mutation.operation.clone(),
                    entries: options.mutation.entries,
                    ancestors: &local,
                    observations: options.mutation.observations,
                })?;
                let mut pins = vec![ino];
                Self::mutation_pins(&mut pins, &options.mutation);
                let operation =
                    self.operation(&mut state, pins, fh.map(|fh| (ino.id, Handle::File(fh))))?;
                (node, fh, entries, ancestors, foreign, operation)
            };
            let combined = crate::CancellationToken::linked(
                [Some(&self.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );

            let core = &self.mounts[node.mount].core;
            if !foreign.is_empty() && !core.supports_atomic_observations() {
                return Err(error("ENOTSUP", "atomic ancestry spans mount cores"));
            }
            // Acquire observations outside the mount lock; the backing commit
            // checks them while holding every observed storage lock.
            let mut observations = options.mutation.observations.to_vec();
            for (mount, binding) in foreign {
                observations.push(self.mounts[mount].core.observe(FuseAtomicCondition::Ancestor(&binding))?);
            }
            operation
                .await_backing(core.setattr(
                    node.backing.unwrap(),
                    changes,
                    fh,
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: FuseOptions {
                                cancel: Some(&combined),
                                check: options.mutation.operation.check,
                                removal: options.mutation.operation.removal.clone(),
                            },
                            entries: &entries,
                            ancestors: &ancestors,
                            observations: &observations,
                        },
                        expected: options.expected.clone(),
                    },
                ))
                .await.map(|stat| self.qualify(&node, stat))
        })
    }
    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        self.mounts[node.mount]
            .core
            .flush(node.backing.unwrap(), file.backing, options)
    }
    fn supports_fsync(&self) -> bool {
        self.mounts.iter().any(|mount| mount.core.supports_fsync())
    }
    fn fsync(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        data_only: bool,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::File(file.backing))))?;
        drop(state);
        self.mounts[node.mount]
            .core
            .fsync(node.backing.unwrap(), file.backing, data_only, options)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        let mut state = self.live()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(&mut state, vec![], None)?;
        state.files.remove(&fh.id);
        let node_state = state.nodes.get_mut(&ino.id).unwrap();
        node_state.opens -= 1;
        node_state.closing += 1;
        if let Some(borrowed) = state.borrowed_handles.get_mut(&(ino.id, Handle::File(file.backing))) {
            borrowed.retired = Some(*options);
            drop(state);
            return Ok(());
        }
        drop(state);
        let result = self.mounts[node.mount].core.release(node.backing.unwrap(), file.backing, options);
        let mut state = self.state.lock().unwrap();
        state.nodes.get_mut(&ino.id).unwrap().closing -= 1;
        let mut retired = Vec::new();
        self.collect(&mut state, ino.id, &mut retired);
        drop(state);
        let cleanup = self.forget_nodes(retired);
        match (result, cleanup) {
            (Err(primary), Err(suppressed)) => {
                self.record_cleanup(Err(suppressed));
                Err(primary)
            }
            (Ok(()), result) | (result, Ok(())) => result,
        }
    }
    fn getxattr(
        &self,
        ino: FuseInode,
        name: &str,
        options: &FuseOptions<'_>,
    ) -> Result<Option<Vec<u8>>, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let backing = node
            .backing
            .ok_or_else(|| error("ENOTSUP", "synthetic directory has no extended attributes"))?;
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        let result = self.mounts[node.mount]
            .core
            .getxattr(backing, name, options)?;
        options.check()?;
        Ok(result)
    }
    fn listxattr(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let backing = node
            .backing
            .ok_or_else(|| error("ENOTSUP", "synthetic directory has no extended attributes"))?;
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        let result = self.mounts[node.mount].core.listxattr(backing, options)?;
        options.check()?;
        Ok(result)
    }
    fn ioctl(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        operation: &str,
        input: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        let mut state = self.live()?;
        options.check()?;
        let (node, file) = self.file(&state, ino, fh)?;
        let _operation = self.operation(
            &mut state,
            vec![ino],
            Some((ino.id, Handle::File(file.backing))),
        )?;
        drop(state);
        let result = self.mounts[node.mount].core.ioctl(
            node.backing.unwrap(),
            file.backing,
            operation,
            input,
            options,
        )?;
        options.check()?;
        Ok(result)
    }
    fn confirm_follow(&self, proof: &FuseFollowConfirmation, controls: &FuseOptions<'_>) -> Result<(), String> {
        controls.check()?;
        let mut state = self.live()?;
        let mount = self.node(&state, proof.link.ino)?.mount;
        let translate = |ino| -> Result<FuseInode, String> {
            let node = self.node(&state, ino)?;
            if node.mount != mount { return Err(error("EACCES", "symlink escapes mounted filesystem")); }
            node.backing.ok_or_else(|| error("EACCES", "symlink crosses a synthetic directory"))
        };
        let mut translated = proof.clone();
        translated.root = translate(proof.root)?;
        translated.link.parent = translate(proof.link.parent)?;
        translated.link.ino = translate(proof.link.ino)?;
        let _operation = self.operation(&mut state, vec![proof.root, proof.link.parent, proof.link.ino], None)?;
        drop(state);
        self.mounts[mount].core.confirm_follow(&translated, controls)?;
        controls.check()
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let backing = node
            .backing
            .ok_or_else(|| error("EINVAL", "synthetic directory is not a symlink"))?;
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        let result = self.mounts[node.mount].core.readlink(backing, options)?;
        options.check()?;
        Ok(result)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        if node.kind != VfsEntryKind::Directory {
            return Err(error("ENOTDIR", "mount inode is not a directory"));
        }
        let id = state.allocate()?;
        let _operation = self.operation(&mut state, vec![ino], None)?;
        drop(state);
        let backing = node
            .backing
            .map(|backing| self.mounts[node.mount].core.opendir(backing, options))
            .transpose()?;
        if let Err(reason) = options.check() {
            if let Some(backing) = backing {
                if let Err(cleanup) = self.mounts[node.mount]
                    .core
                    .releasedir(node.backing.unwrap(), backing)
                {
                    self.record_cleanup(Err(cleanup));
                }
            }
            return Err(reason);
        }
        let mut state = self.state.lock().unwrap();
        state.nodes.get_mut(&ino.id).unwrap().opens += 1;
        state.directories.insert(
            id,
            Directory {
                node: ino.id,
                backing,
                last: Position {
                    power: 1,
                    ..Default::default()
                },
                high_water: 0,
                checkpoints: VecDeque::new(),
            },
        );
        Ok(FuseDirectoryHandle {
            scope: self.scope,
            id,
        })
    }
    fn fsyncdir(
        &self, ino: FuseInode, dh: FuseDirectoryHandle, data_only: bool, options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let mut state = self.live()?;
        let node = self.node(&state, ino)?.clone();
        let directory = state.directories.get(&dh.id)
            .filter(|dir| dh.scope == self.scope && dir.node == ino.id)
            .ok_or("EBADF: invalid mount directory handle")?;
        let (Some(backing), Some(handle)) = (node.backing, directory.backing) else {
            return Err("ENOTSUP: synthetic mount directory has no backing handle".into());
        };
        let _operation = self.operation(&mut state, vec![ino], Some((ino.id, Handle::Directory(handle))))?;
        drop(state);
        self.mounts[node.mount].core.fsyncdir(backing, handle, data_only, options)
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        let mut state = self.live()?;
        options.check()?;
        let node = self.node(&state, ino)?.clone();
        let directory = state
            .directories
            .get(&dh.id)
            .filter(|directory| dh.scope == self.scope && directory.node == ino.id)
            .cloned()
            .ok_or_else(|| error("EBADF", "foreign mount directory handle"))?;
        if offset > directory.high_water {
            return Err(error("EINVAL", "directory cookie was not issued"));
        }
        let _operation = self.operation(&mut state, vec![ino], directory.backing.map(|dh| (ino.id, Handle::Directory(dh))))?;
        drop(state);
        let origin = Position {
            power: 1,
            ..Default::default()
        };
        if maximum == 0 {
            let position = if offset == 0 {
                origin
            } else if directory.last.ordinal == offset {
                directory.last
            } else {
                directory
                    .checkpoints
                    .iter()
                    .find(|p| p.ordinal == offset)
                    .copied()
                    .unwrap_or(origin)
            };
            if directory.backing.is_some() {
                self.backing_page(&node, &directory, position, 0, options)?;
            }
            return Ok(FuseDirectoryPage {
                entries: vec![],
                eof: false,
            });
        }
        let mut position = origin;
        if offset > 0 {
            if directory.last.ordinal <= offset {
                position = directory.last;
            }
            for point in &directory.checkpoints {
                if point.ordinal <= offset && point.ordinal > position.ordinal {
                    position = *point;
                }
            }
        }
        if node
            .route
            .is_some_and(|route| position.synthetic < self.routes[route].children.len())
            && directory.backing.is_some()
        {
            self.backing_page(&node, &directory, position, 0, options)?;
        }
        while position.ordinal < offset {
            let (next, page) = self.consume(
                &node,
                &directory,
                position,
                (offset - position.ordinal).min(128) as usize,
                options,
            )?;
            position = next;
            if page.eof && position.ordinal < offset {
                return Err(error("EAGAIN", "directory changed during cookie replay"));
            }
        }
        let start = position;
        let (position, page) =
            self.consume(&node, &directory, position, maximum.min(128), options)?;
        let mut state = self.state.lock().unwrap();
        if let Some(directory) = state.directories.get_mut(&dh.id) {
            for point in [start, position] {
                if point.ordinal == 0 {
                    continue;
                }
                directory.checkpoints.retain(|p| p.ordinal != point.ordinal);
                directory.checkpoints.push_back(point);
                if directory.checkpoints.len() > 32 {
                    directory.checkpoints.pop_front();
                }
            }
            directory.last = position;
            directory.high_water = directory.high_water.max(position.ordinal);
        }
        drop(state);
        Ok(page)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        let mut state = self.live()?;
        let node = self.node(&state, ino)?.clone();
        let directory = state
            .directories
            .get(&dh.id)
            .filter(|directory| dh.scope == self.scope && directory.node == ino.id)
            .ok_or_else(|| error("EBADF", "foreign mount directory handle"))?;
        let backing = directory.backing;
        let _operation = self.operation(&mut state, vec![], None)?;
        state.directories.remove(&dh.id);
        let node_state = state.nodes.get_mut(&ino.id).unwrap();
        node_state.opens -= 1;
        node_state.closing += 1;
        if let Some(backing) = backing {
            if let Some(borrowed) = state.borrowed_handles.get_mut(&(ino.id, Handle::Directory(backing))) {
                borrowed.retired = Some(Default::default());
                drop(state);
                return Ok(());
            }
        }
        drop(state);
        let result = backing.map_or(Ok(()), |backing| {
            self.mounts[node.mount]
                .core
                .releasedir(node.backing.unwrap(), backing)
        });
        let mut state = self.state.lock().unwrap();
        state.nodes.get_mut(&ino.id).unwrap().closing -= 1;
        let mut retired = Vec::new();
        self.collect(&mut state, ino.id, &mut retired);
        drop(state);
        let cleanup = self.forget_nodes(retired);
        match (result, cleanup) {
            (Err(primary), Err(suppressed)) => {
                self.record_cleanup(Err(suppressed));
                Err(primary)
            }
            (Ok(()), result) | (result, Ok(())) => result,
        }
    }
}

impl Drop for MountFuse {
    fn drop(&mut self) {
        // Async operations borrow the view. Once it can be dropped, release the
        // remaining borrowed tokens; explicit destroy is required to report errors.
        let Ok(state) = self.state.get_mut() else {
            return;
        };
        for file in state.files.values() {
            let node = &state.nodes[&file.node];
            let _ = self.mounts[node.mount]
                .core
                .release(node.backing.unwrap(), file.backing, &FuseReleaseOptions { discard: true });
        }
        for directory in state.directories.values() {
            if let Some(backing) = directory.backing {
                let node = &state.nodes[&directory.node];
                let _ = self.mounts[node.mount]
                    .core
                    .releasedir(node.backing.unwrap(), backing);
            }
        }
        for node in state.nodes.values() {
            if node.backing_references != 0 {
                let _ = self.mounts[node.mount]
                    .core
                    .forget(node.backing.unwrap(), node.backing_references);
            }
            if let Some(route) = &node.route_backing {
                for ino in route.lookups.iter().rev() {
                    let _ = self.mounts[node.mount].core.forget(*ino, 1);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[derive(Debug)]
    struct BlockingRestore {
        entered: mpsc::Sender<()>,
        proceed: Mutex<mpsc::Receiver<()>>,
    }
    impl FuseModeRestore for BlockingRestore {
        fn restore(&self) -> FuseFuture<'_, ()> {
            Box::pin(async move {
                self.entered.send(()).unwrap();
                self.proceed.lock().unwrap().recv().unwrap();
                Err("EIO: restore failed".into())
            })
        }
    }

    fn destroy(fs: &MountFuse) -> Result<(), String> {
        let mut future = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        match future.as_mut().poll(&mut cx) {
            std::task::Poll::Ready(result) => result,
            std::task::Poll::Pending => panic!("no pending publications"),
        }
    }

    struct ReentrantRestore(std::sync::Weak<MountFuse>);
    impl std::fmt::Debug for ReentrantRestore {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("ReentrantRestore")
        }
    }
    impl FuseModeRestore for ReentrantRestore {
        fn restore(&self) -> FuseFuture<'_, ()> {
            Box::pin(async move {
                let fs = self.0.upgrade().unwrap();
                // Fail without deadlocking the test on the old locked callback path.
                if fs.state.try_lock().is_err() {
                    return Err("EIO: backing cleanup ran under the mount lock".into());
                }
                assert!(
                    fs.getattr(fs.root(), None, &Default::default())
                        .unwrap_err()
                        .starts_with("EBADF:")
                );
                let mut nested = fs.destroy();
                let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
                assert!(nested.as_mut().poll(&mut cx).is_pending());
                Err("EIO: reentrant restore failed".into())
            })
        }
    }

    #[test]
    fn destruction_callbacks_can_reenter_and_nested_destroy_waits() {
        let fs = Arc::new(MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: Arc::new(crate::MemoryVfs::new().fuse()),
            read_only: false,
        }]).unwrap());
        let _lease = fs.own_restore(1, Arc::new(ReentrantRestore(Arc::downgrade(&fs))), None);
        assert_eq!(destroy(&fs), Err("EIO: reentrant restore failed".into()));
        assert_eq!(destroy(&fs), Err("EIO: reentrant restore failed".into()));
    }

    #[test]
    fn concurrent_destroy_waits_for_restoration_and_shares_failure() {
        let fs = Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(crate::MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        );
        let (entered_tx, entered_rx) = mpsc::channel();
        let (proceed_tx, proceed_rx) = mpsc::channel();
        let _lease = fs.own_restore(
            1,
            Arc::new(BlockingRestore {
                entered: entered_tx,
                proceed: Mutex::new(proceed_rx),
            }),
            None,
        );
        std::thread::scope(|scope| {
            let first = scope.spawn(|| destroy(&fs));
            entered_rx.recv().unwrap();
            struct WakeCount(std::sync::atomic::AtomicUsize);
            impl std::task::Wake for WakeCount {
                fn wake(self: Arc<Self>) { self.0.fetch_add(1, Ordering::Relaxed); }
            }
            let wakes = Arc::new(WakeCount(std::sync::atomic::AtomicUsize::new(0)));
            let waker = std::task::Waker::from(wakes.clone());
            let mut cx = std::task::Context::from_waker(&waker);
            let mut second = fs.destroy();
            assert!(second.as_mut().poll(&mut cx).is_pending());
            proceed_tx.send(()).unwrap();
            let first = first.join().unwrap();
            assert_eq!(wakes.0.load(Ordering::Relaxed), 1);
            let std::task::Poll::Ready(second) = second.as_mut().poll(&mut cx) else {
                panic!("destruction did not settle after restoration");
            };
            assert_eq!(first, Err("EIO: restore failed".into()));
            assert_eq!(second, first);
        });
    }
}
