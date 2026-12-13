use super::*;

// Whiteouts outlive inode references. Bound their retained path metadata even
// when both borrowed layers allow an unlimited sequence of temporary names.
pub(super) const MAX_WHITEOUT_BYTES: usize = 16 * 1024 * 1024;

pub(super) struct Removing<'a>(pub(super) &'a OverlayFuse);
impl Drop for Removing<'_> {
    fn drop(&mut self) {
        let mut state = self.0.shared.state.lock().unwrap();
        state.removing.clear();
        state.generation = state.generation.wrapping_add(1);
    }
}

impl OverlayFuse {
    pub(super) fn child_path(state: &State, parent: u64, name: &[u8]) -> Vec<Vec<u8>> {
        let mut path = vec![name.to_vec()];
        let mut current = parent;
        while let Some(parent) = state.nodes[&current].parent {
            let node = &state.nodes[&current];
            if !node.name.is_empty() { path.push(node.name.clone()); }
            current = parent;
        }
        path.reverse();
        path
    }
    pub(super) fn lower_visible(&self, parent: u64, name: &[u8]) -> bool {
        let state = self.shared.state.lock().unwrap();
        let path = Self::child_path(&state, parent, name);
        !(1..=path.len()).any(|length| state.whiteouts.contains_key(&path[..length]))
    }
    pub(super) fn prepare_whiteout(
        &self,
        parent: FuseInode,
        name: &[u8],
        directory: bool,
        observations: &mut Vec<FuseAtomicObservation>,
        options: &FuseOptions<'_>,
    ) -> Result<Option<(Vec<Vec<u8>>, usize)>, String> {
        let (lower, path) = {
            let state = self.shared.state.lock().unwrap();
            let Some(lower) = state.nodes[&parent.id].lower else { return Ok(None); };
            let path = Self::child_path(&state, parent.id, name);
            if (1..=path.len()).any(|length| state.whiteouts.contains_key(&path[..length])) { return Ok(None); }
            (lower, path)
        };
        if let Some(entry) = self.maybe(1, Some(lower), name, options)? {
            self.record(self.shared.layers[1].forget(entry.ino, 1));
        } else {
            // Omit a marker only when the lower absence stays true at commit.
            // A provider without observations still supports conservative hiding.
            match self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                parent: lower, name: name.to_vec(), expected: None,
            })) {
                Ok(observation) => { observations.push(observation); return Ok(None); }
                Err(reason) if reason.starts_with("ENOTSUP:") => (),
                Err(reason) => return Err(reason),
            }
        }
        let state = self.shared.state.lock().unwrap();
        let bytes = path.iter().try_fold(std::mem::size_of::<Vec<Vec<u8>>>() + std::mem::size_of::<usize>(), |total, component| {
            total.checked_add(std::mem::size_of::<Vec<u8>>())?.checked_add(component.len())
        }).ok_or("ENOSPC: overlay whiteout metadata limit")?;
        let reclaimed: usize = if directory { state.whiteouts.iter().filter(|(hidden, _)| hidden.starts_with(&path)).map(|(_, bytes)| *bytes).sum() } else { 0 };
        if bytes > MAX_WHITEOUT_BYTES.saturating_sub(state.whiteout_bytes - reclaimed) {
            return Err("ENOSPC: overlay whiteout metadata limit".into());
        }
        Ok(Some((path, bytes)))
    }
    pub(super) fn hide_entry(&self, parent: FuseInode, name: &[u8], ino: FuseInode, whiteout: Option<(Vec<Vec<u8>>, usize)>, directory: bool) {
        let mut state = self.shared.state.lock().unwrap();
        if directory {
            let path = Self::child_path(&state, parent.id, name);
            let mut reclaimed = 0;
            state.whiteouts.retain(|hidden, bytes| {
                if hidden.len() > path.len() && hidden.starts_with(&path) { reclaimed += *bytes; false } else { true }
            });
            state.whiteout_bytes -= reclaimed;
        }
        if let Some((path, bytes)) = whiteout {
            state.whiteouts.insert(path, bytes);
            state.whiteout_bytes += bytes;
        }
        let owner = state.nodes.get_mut(&parent.id).unwrap();
        owner.version = owner.version.wrapping_add(1);
        if owner.children.get(name) == Some(&ino.id) { owner.children.remove(name); }
    }
    pub(super) async fn remove_entry(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseRemoveOptions<'_>,
        directory: bool,
    ) -> Result<Option<FuseRemovalReceipt>, String> {
        let result = async {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                pins.extend(options.mutation.entries.iter().map(|binding| binding.parent));
                for binding in options.mutation.ancestors { pins.extend([binding.parent, binding.ino]); }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked([Some(&self.shared.abort), options.mutation.operation.cancel].into_iter().flatten());
            let controls = FuseOptions { cancel: Some(&cancel), check: options.mutation.operation.check, removal: options.mutation.operation.removal.clone() };
            let _mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
            let entry = self.lookup_pinned(parent, name, &controls)?;
            let _lookup = Lookup { fs: self, ino: entry.ino };
            if directory && entry.stat.metadata.kind != VfsEntryKind::Directory { return Err("ENOTDIR: rmdir requires a directory".into()); }
            if !directory && entry.stat.metadata.kind == VfsEntryKind::Directory { return Err("EISDIR: unlink cannot remove a directory".into()); }
            if let Some(expected) = &options.expected {
                self.getattr(entry.ino, None, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(expected.clone()),
                })?;
            }
            let (owner, target) = {
                let state = self.shared.state.lock().unwrap(); (state.nodes[&parent.id].clone(), state.nodes[&entry.ino.id].clone())
            };
            if !directory { self.check_access(parent.id, &owner, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?; }
            let mut observed = guards.observations.to_vec();
            let revision = options.expected.as_ref().or(entry.stat.revision.as_ref());
            let selected_revision = if directory {
                revision.and_then(|revision| revision.backing.as_deref()).cloned()
            } else { revision.cloned() };
            if directory {
                if target.upper.is_some()
                    && let Some(upper) = owner.upper
                    && self.shared.layers[0].getattr(upper, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?.snapshot_rmdir
                {
                    return Err("ENOTSUP: upper directory cannot enforce empty-only removal".into());
                }
                let lower_before = target.lower.map(|lower| {
                    let expected = if options.expected.is_some() {
                        if target.upper.is_some() { target.directory_layers[1].clone() }
                        else { selected_revision.clone() }
                    } else { None };
                    self.shared.layers[1].getattr(lower, None, &FuseGetattrOptions {
                        operation: controls.clone(), expected: expected.clone(),
                    }).map(|stat| (lower, expected.or(stat.revision)))
                }).transpose()?;
                let inspected: Result<(), String> = (|| {
                    for (layer, ino) in [target.upper, target.lower].into_iter().enumerate() {
                        let Some(ino) = ino else { continue; };
                        let stat = self.shared.layers[layer].getattr(ino, None, &FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                        if stat.metadata.kind != VfsEntryKind::Directory { continue; }
                        let observation = self.shared.layers[layer].observe(FuseAtomicCondition::Revision {
                            ino, expected: stat.revision.as_ref().ok_or("ENOTSUP: directory inspection requires revisions")?,
                        })?;
                        if observation.has_children(|name| {
                            if layer == 0 { return true; }
                            let state = self.shared.state.lock().unwrap();
                            let path = Self::child_path(&state, entry.ino.id, name);
                            !(1..=path.len()).any(|length| state.whiteouts.contains_key(&path[..length]))
                        }, &controls)? { return Err("ENOTEMPTY: overlay directory is not empty".into()); }
                        observed.push(observation);
                    }
                    Ok(())
                })();
                match inspected {
                    Ok(()) => (),
                    Err(reason) if reason.starts_with("ENOTSUP:") => {
                        let dh = self.opendir(entry.ino, &controls).map_err(|reason| {
                            if reason.starts_with("EACCES:") { "ENOTSUP: directory emptiness cannot be inspected".into() } else { reason }
                        })?;
                        let page = self.readdir(entry.ino, dh, 0, 1, &controls);
                        let cleanup = self.releasedir(entry.ino, dh);
                        let page = match page { Ok(page) => { cleanup?; page }, Err(reason) => { self.record(cleanup); return Err(reason); } };
                        if !page.entries.is_empty() { return Err("ENOTEMPTY: overlay directory is not empty".into()); }
                    }
                    Err(reason) => return Err(reason),
                }
                self.check_access(parent.id, &owner, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
                if let Some((lower, revision)) = lower_before {
                    observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Revision {
                        ino: lower, expected: revision.as_ref().ok_or("ENOTSUP: merged directory removal requires lower revisions")?,
                    })?);
                }
            }
            if target.upper.is_none() {
                let expected = selected_revision.clone().ok_or("ENOTSUP: lower removal requires revisions")?;
                observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: owner.lower.ok_or("ENOENT: overlay lower parent missing")?, name: name.to_vec(), expected: Some(expected) }))?);
            }
            let whiteout = self.prepare_whiteout(parent, name, directory, &mut observed, &controls)?;
            let guards = FuseMutationOptions { observations: &observed, ..guards };
            self.observations(&guards)?;
            let (upper, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let mut observations = self.observations(&guards)?;
            {
                let mut state = self.shared.state.lock().unwrap();
                state.removing = vec![Self::child_path(&state, parent.id, name)];
                state.generation = state.generation.wrapping_add(1);
            }
            let _removing = Removing(self);
            if target.upper.is_some() {
                let mapped = FuseRemoveOptions {
                    mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                    expected: if directory { Some(selected_revision.ok_or("ENOTSUP: directory removal requires upper revisions")?) } else { options.expected.clone() },
                    return_receipt: options.return_receipt,
                };
                let receipt = if directory { self.shared.layers[0].rmdir(upper, name, &mapped).await? } else { self.shared.layers[0].unlink(upper, name, &mapped).await? };
                self.hide_entry(parent, name, entry.ino, whiteout, directory);
                self.release_origins(entry.ino.id, true);
                drop(_removing);
                receipt.map(|receipt| Ok(FuseRemovalReceipt { entry: self.qualify(entry.ino.id, 0, receipt.entry, &options.mutation.operation)?, parent: self.qualify(parent.id, 0, receipt.parent, &options.mutation.operation)? })).transpose()
            } else {
                observations.push(self.shared.layers[0].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: upper, name: name.to_vec(), expected: None }))?);
                let parent_stat = if options.return_receipt {
                    let stat = self.shared.layers[0].getattr(upper, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                    observations.push(self.shared.layers[0].observe(FuseAtomicCondition::Revision { ino: upper, expected: stat.revision.as_ref().ok_or("ENOTSUP: removal receipt requires parent revisions")? })?);
                    Some(stat)
                } else { None };
                FuseAtomicObservation::commit(&observations, &controls, || { self.hide_entry(parent, name, entry.ino, whiteout, directory); Ok(()) })?;
                self.release_origins(entry.ino.id, true);
                drop(_removing);
                parent_stat.map(|parent_stat| {
                    let mut stat = entry.stat;
                    stat.metadata.nlink = if directory { Some(0) } else { stat.metadata.nlink.map(|count| count.saturating_sub(1)) };
                    stat.revision = selected_revision;
                    if directory { stat = self.qualify(entry.ino.id, 1, stat, &controls)?; }
                    Ok(FuseRemovalReceipt { entry: stat, parent: self.qualify(parent.id, 0, parent_stat, &controls)? })
                }).transpose()
            }
        }.await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") { "EBADF: overlay destroyed".into() } else { reason }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MemoryVfs;

    #[test]
    fn exhausted_whiteout_budget_refuses_unlink_before_effects_but_allows_reuse() {
        use std::task::{Context, Poll, Waker};
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        let mut cx = Context::from_waker(Waker::noop());
        let create = FuseCreateOptions::default(); let remove = FuseRemoveOptions::default();
        for layer in [&lower, &upper] {
            let Poll::Ready(Ok(file)) = layer.create(layer.root(), b"file", &create).as_mut().poll(&mut cx) else { panic!("memory creation must complete"); };
            layer.release(file.entry.ino, file.fh, &Default::default()).unwrap(); layer.forget(file.entry.ino, 1).unwrap();
        }
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        fs.shared.state.lock().unwrap().whiteout_bytes = MAX_WHITEOUT_BYTES;
        let Poll::Ready(Err(reason)) = fs.unlink(fs.root(), b"file", &remove).as_mut().poll(&mut cx) else { panic!("full whiteout budget accepted unlink"); };
        assert!(reason.starts_with("ENOSPC:"));
        for layer in [&lower, &upper] {
            let file = layer.lookup(layer.root(), b"file", &Default::default()).unwrap(); layer.forget(file.ino, 1).unwrap();
        }
        fs.shared.state.lock().unwrap().whiteout_bytes = 0;
        assert!(matches!(fs.unlink(fs.root(), b"file", &remove).as_mut().poll(&mut cx), Poll::Ready(Ok(None))));
        fs.shared.state.lock().unwrap().whiteout_bytes = MAX_WHITEOUT_BYTES;
        let Poll::Ready(Ok(file)) = fs.create(fs.root(), b"file", &create).as_mut().poll(&mut cx) else { panic!("whiteouted name should be reusable"); };
        fs.release(file.entry.ino, file.fh, &Default::default()).unwrap(); fs.forget(file.entry.ino, 1).unwrap();
        assert!(matches!(fs.unlink(fs.root(), b"file", &remove).as_mut().poll(&mut cx), Poll::Ready(Ok(None))));
        assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert!(matches!(fs.destroy().as_mut().poll(&mut cx), Poll::Ready(Ok(()))));
    }
    #[test]
    fn directory_removal_reclaims_child_budget_without_lower_marker() {
        use std::task::{Context, Poll, Waker};
        macro_rules! done { ($future:expr) => { match $future.as_mut().poll(&mut Context::from_waker(Waker::noop())) { Poll::Ready(result) => result.unwrap(), Poll::Pending => panic!("memory operation suspended") } }; }
        let lower = Arc::new(MemoryVfs::new().fuse());
        let dir = done!(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default()));
        let file = done!(lower.create(dir.entry.ino, b"child", &Default::default()));
        lower.release(file.entry.ino, file.fh, &Default::default()).unwrap(); lower.forget(file.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
        let retained = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        done!(fs.unlink(retained.ino, b"child", &Default::default()));
        assert!(fs.shared.state.lock().unwrap().whiteout_bytes > 0);
        done!(lower.unlink(dir.entry.ino, b"child", &Default::default()));
        done!(lower.rmdir(lower.root(), b"dir", &Default::default()));
        lower.forget(dir.entry.ino, 1).unwrap();
        done!(fs.rmdir(fs.root(), b"dir", &Default::default()));
        { let state = fs.shared.state.lock().unwrap(); assert!(state.whiteouts.is_empty()); assert_eq!(state.whiteout_bytes, 0); }
        fs.forget(retained.ino, 1).unwrap(); done!(fs.destroy());
    }

    #[test]
    fn directory_whiteout_reclaims_child_budget_at_capacity() {
        use std::task::{Context, Poll, Waker};
        macro_rules! done { ($future:expr) => { match $future.as_mut().poll(&mut Context::from_waker(Waker::noop())) { Poll::Ready(result) => result.unwrap(), Poll::Pending => panic!("memory operation suspended") } }; }
        let lower = Arc::new(MemoryVfs::new().fuse());
        let dir = done!(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default()));
        for name in [b"one".as_slice(), b"two".as_slice()] {
            let file = done!(lower.create(dir.entry.ino, name, &Default::default())); lower.release(file.entry.ino, file.fh, &Default::default()).unwrap(); lower.forget(file.entry.ino, 1).unwrap();
        }
        lower.forget(dir.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(); let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        for name in [b"one".as_slice(), b"two".as_slice()] { done!(fs.unlink(dir.ino, name, &Default::default())); }
        fs.shared.state.lock().unwrap().whiteout_bytes = MAX_WHITEOUT_BYTES;
        done!(fs.rmdir(fs.root(), b"dir", &Default::default()));
        { let state = fs.shared.state.lock().unwrap(); assert_eq!(state.whiteouts.len(), 1); assert!(state.whiteout_bytes < MAX_WHITEOUT_BYTES); }
        assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        fs.forget(dir.ino, 1).unwrap(); done!(fs.destroy());
        let state = fs.shared.state.lock().unwrap(); assert_eq!(state.whiteout_bytes, 0); assert_eq!(state.whiteouts.capacity(), 0);
    }

}
