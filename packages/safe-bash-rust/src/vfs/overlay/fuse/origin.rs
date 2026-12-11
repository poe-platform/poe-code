use super::*;
use crate::vfs::fuse_runtime::{ResolveFusePathOptions, resolve_fuse_path};

#[derive(Clone)]
pub(super) struct Origin {
    path: Vec<u8>,
    pub target: Vec<u8>,
    canonical: Vec<u8>,
    binding: FuseAncestorBinding,
    lookups: Vec<FuseInode>,
    pub moves: Vec<(Vec<u8>, Vec<u8>)>,
}

pub(super) struct Prepared<'a> {
    fs: &'a OverlayFuse,
    pub origin: Option<Origin>,
}
impl Drop for Prepared<'_> {
    fn drop(&mut self) {
        if let Some(origin) = self.origin.take() { self.fs.record(self.fs.forget_origin(origin)); }
    }
}

fn within(parent: &[u8], path: &[u8]) -> bool {
    path.starts_with(parent) && (parent == b"/" || path.len() == parent.len() || path.get(parent.len()) == Some(&b'/'))
}
fn moved(path: &[u8], moves: &[(Vec<u8>, Vec<u8>)]) -> Vec<u8> {
    for (source, destination) in moves {
        if within(source, path) { return [destination.as_slice(), &path[source.len()..]].concat(); }
    }
    path.to_vec()
}
fn target_at(path: &[u8], target: &[u8]) -> Vec<u8> {
    let parent = &path[..path.iter().rposition(|byte| *byte == b'/').unwrap_or(0)];
    let joined = if target.starts_with(b"/") { target.to_vec() } else { [parent, b"/", target].concat() };
    let mut components = Vec::new();
    for component in joined.split(|byte| *byte == b'/') {
        match component { b"" | b"." => (), b".." => { components.pop(); }, _ => components.push(component) }
    }
    [b"/".as_slice(), components.join(&b'/').as_slice()].concat()
}
fn relocate(moves: &[(Vec<u8>, Vec<u8>)], source: &[u8], destination: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut next = Vec::new();
    for (index, (from, to)) in moves.iter().enumerate() {
        if within(source, to) {
            next.push((from.clone(), [destination, &to[source.len()..]].concat()));
        } else {
            next.push((from.clone(), to.clone()));
            if within(to, source) {
                let nested = [from.as_slice(), &source[to.len()..]].concat();
                if moves.iter().position(|(candidate, _)| within(candidate, &nested)) == Some(index) {
                    next.push((nested, destination.to_vec()));
                }
            }
        }
    }
    if !moves.iter().any(|(from, _)| within(from, source)) { next.push((source.to_vec(), destination.to_vec())); }
    next.sort_by_key(|(from, _)| std::cmp::Reverse(from.len()));
    let by_source: HashMap<_, _> = next.iter().map(|(from, to)| (from.as_slice(), to.as_slice())).collect();
    next.iter().filter(|(from, to)| {
        let mut parent = from.as_slice();
        while parent != b"/" {
            let end = parent.iter().rposition(|byte| *byte == b'/').unwrap_or(0).max(1);
            parent = &parent[..end];
            if let Some(inherited) = by_source.get(parent) {
                return *to != [*inherited, &from[parent.len()..]].concat();
            }
        }
        to != from
    }).cloned().collect()
}

impl OverlayFuse {
    pub(super) fn node_path(state: &State, id: u64) -> Vec<u8> {
        let node = &state.nodes[&id];
        node.parent.map_or_else(|| b"/".to_vec(), |parent| [b"/".as_slice(), Self::child_path(state, parent, &node.name).join(&b'/').as_slice()].concat())
    }
    pub(super) fn prepare_origin(&self, id: u64, controls: &FuseOptions<'_>) -> Result<Prepared<'_>, String> {
        let (path, previous, ino) = {
            let state = self.shared.state.lock().unwrap();
            let previous = state.origins.get(&id).cloned();
            (previous.as_ref().map_or_else(|| Self::node_path(&state, id), |origin| origin.path.clone()), previous, state.nodes[&id].lower)
        };
        let lower = self.shared.layers[1].as_ref();
        let mut source = resolve_fuse_path(lower, &path, &ResolveFusePathOptions { operation: controls.clone(), follow_final: false, ..Default::default() })?;
        let result = (|| {
            let binding = source.ancestors.last().ok_or("ENOTSUP: symlink origin has no binding")?.clone();
            if previous.as_ref().map_or(ino != Some(source.entry.ino), |origin| origin.binding != binding) { return Err("EAGAIN: lower symlink origin changed".into()); }
            let target = lower.readlink(source.entry.ino, controls)?;
            if previous.as_ref().is_some_and(|origin| origin.target != target) { return Err("EAGAIN: lower symlink target changed".into()); }
            let canonical = target_at(&source.canonical_path, &target);
            match resolve_fuse_path(lower, &path, &ResolveFusePathOptions { operation: controls.clone(), ..Default::default() }) {
                Ok(mut followed) => {
                    let checked = (|| {
                        if followed.canonical_path != canonical { return Err("ENOTSUP: indirect lower symlink origin".into()); }
                        for ancestor in &followed.ancestors {
                            if ancestor.ino != source.entry.ino && lower.getattr(ancestor.ino, None, &Default::default())?.metadata.kind == VfsEntryKind::Symlink {
                                return Err("ENOTSUP: chained lower symlink origin".into());
                            }
                        }
                        Ok(())
                    })();
                    crate::vfs::fuse_runtime::combine_cleanup(checked, followed.forget())?;
                }
                Err(reason) if reason.starts_with("ENOENT:") => (),
                Err(reason) => return Err(reason),
            }
            Ok(Origin { path: source.canonical_path.clone(), target, canonical, binding,
                lookups: source.take_lookups(), moves: previous.map_or_else(Vec::new, |origin| origin.moves) })
        })();
        let origin = crate::vfs::fuse_runtime::combine_cleanup(result, source.forget())?;
        Ok(Prepared { fs: self, origin: Some(origin) })
    }
    pub(super) fn attach_origin(&self, id: u64, prepared: &mut Prepared<'_>) {
        let origin = prepared.origin.take().unwrap();
        let previous = self.shared.state.lock().unwrap().origins.insert(id, origin);
        if let Some(previous) = previous { self.record(self.forget_origin(previous)); }
    }
    pub(super) fn forget_origin(&self, origin: Origin) -> Result<(), String> {
        let mut result = Ok(());
        for ino in origin.lookups.into_iter().rev() { result = result.and(self.shared.layers[1].forget(ino, 1)); }
        result
    }
    pub(super) fn release_origins(&self, id: u64, subtree: bool) {
        let (origins, retired) = {
            let mut state = self.shared.state.lock().unwrap();
            let mut pending = vec![id]; let mut origins = Vec::new(); let mut retired = Vec::new();
            while let Some(id) = pending.pop() {
                if subtree && let Some(node) = state.nodes.get(&id) { pending.extend(node.children.values().copied()); }
                if let Some(origin) = state.origins.remove(&id) { origins.push(origin); }
                self.collect(&mut state, id, &mut retired);
            }
            (origins, retired)
        };
        for origin in origins { self.record(self.forget_origin(origin)); }
        self.record(self.forget_backing(retired));
    }
    pub(super) fn relocated_origins(&self, id: u64, destination: &[u8], directory: bool) -> Result<Vec<(u64, Vec<(Vec<u8>, Vec<u8>)>)>, String> {
        let state = self.shared.state.lock().unwrap();
        let source = Self::node_path(&state, id);
        let mut pending = vec![id]; let mut result = Vec::new();
        while let Some(id) = pending.pop() {
            pending.extend(state.nodes[&id].children.values().copied());
            if let Some(origin) = state.origins.get(&id) {
                let path = Self::node_path(&state, id);
                let to = [destination, &path[source.len()..]].concat();
                let moves = if directory && !origin.target.starts_with(b"/") { relocate(&origin.moves, &source, destination) } else { origin.moves.clone() };
                if target_at(&to, &origin.target) != moved(&origin.canonical, &moves) { return Err("ENOTSUP: rename redirects a copied lower symlink".into()); }
                result.push((id, moves));
            }
        }
        Ok(result)
    }
    pub(super) fn origin_destination(&self, prepared: &Prepared<'_>, destination: &[u8]) -> Result<(), String> {
        let origin = prepared.origin.as_ref().unwrap();
        if target_at(destination, &origin.target) != moved(&origin.canonical, &origin.moves) { return Err("ENOTSUP: hardlink redirects a copied lower symlink".into()); }
        Ok(())
    }
    pub(super) fn confirm_origin(&self, proof: &FuseFollowConfirmation, origin: Origin, controls: &FuseOptions<'_>) -> Result<(), String> {
        let (path, scope, root, upper, parent) = {
            let state = self.shared.state.lock().unwrap();
            (Self::node_path(&state, proof.link.ino.id), Self::node_path(&state, proof.root.id), state.nodes[&proof.root.id].upper.ok_or("ENOENT: upper symlink scope missing")?, state.nodes[&proof.link.ino.id].upper.unwrap(), state.nodes[&proof.link.parent.id].upper.ok_or("ENOENT: upper symlink parent missing")?)
        };
        let prefix = if scope == b"/" { path.as_slice() } else { path.strip_prefix(scope.as_slice()).ok_or("ENOTSUP: symlink escapes scope")? };
        let mut current = resolve_fuse_path(self.shared.layers[0].as_ref(), prefix, &ResolveFusePathOptions { operation: controls.clone(), root: Some(root), follow_final: false, ..Default::default() })?;
        let valid = (|| {
            if current.entry.ino != upper || !current.ancestors.contains(&FuseAncestorBinding { parent, name: proof.link.name.clone(), ino: upper }) || self.shared.layers[0].readlink(upper, controls)? != origin.target {
                Err("EAGAIN: copied symlink changed".into())
            } else { Ok(()) }
        })();
        crate::vfs::fuse_runtime::combine_cleanup(valid, current.forget())?;
        if !within(prefix, &proof.operand) { return Err("EAGAIN: symlink operand changed".into()); }
        let mut original = proof.clone();
        original.operand = [origin.path.as_slice(), &proof.operand[prefix.len()..]].concat();
        original.canonical = if scope == b"/" { proof.canonical.clone() } else if proof.canonical == b"/" { scope } else { [scope.as_slice(), proof.canonical.as_slice()].concat() };
        original.confined = false;
        crate::vfs::fuse_runtime::confirm_owning_layer(self.shared.layers[1].as_ref(), &original, self.shared.layers[1].root(), &origin.binding, controls, &origin.moves)
    }
}
