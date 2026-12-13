use super::*;

impl OverlayFuse {
    pub(super) async fn rename_entry(
        &self,
        parent: FuseInode,
        name: &[u8],
        destination: FuseInode,
        new_name: &[u8],
        options: &FuseRenameOptions<'_>,
    ) -> Result<(), String> {
        let result = async {
            for name in [name, new_name] {
                validate_name(name)?;
                std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            }
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent, destination];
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
            let _source = Lookup { fs: self, ino: entry.ino };
            if parent == destination && name == new_name {
                return if options.no_replace { Err("EEXIST: rename destination exists".into()) } else { Ok(()) };
            }
            let directory = entry.stat.metadata.kind == VfsEntryKind::Directory;
            if directory {
                let state = self.shared.state.lock().unwrap();
                let before = Self::child_path(&state, parent.id, name);
                if Self::child_path(&state, destination.id, new_name).starts_with(&before) {
                    return Err("EINVAL: directory rename would create a cycle".into());
                }
            } else if !matches!(entry.stat.metadata.kind, VfsEntryKind::File | VfsEntryKind::Symlink)
                && self.shared.state.lock().unwrap().nodes[&entry.ino.id].upper.is_none()
            {
                return Err("ENOTSUP: overlay special-file copy-up unavailable".into());
            }
            let replaced = match self.lookup_pinned(destination, new_name, &controls) {
                Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                Err(reason) if reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            };
            if replaced.is_some() && options.no_replace { return Err("EEXIST: rename destination exists".into()); }
            let mut directory_observed = Vec::new();
            if let Some((_, replaced)) = &replaced {
                let target_directory = replaced.stat.metadata.kind == VfsEntryKind::Directory;
                if directory && !target_directory { return Err("ENOTDIR: directory rename destination is not a directory".into()); }
                if !directory && target_directory { return Err("EISDIR: file rename destination is a directory".into()); }
                if directory {
                    let lower = self.shared.state.lock().unwrap().nodes[&replaced.ino.id].lower;
                    if let Some(lower) = lower {
                        let before = self.shared.layers[1].getattr(lower, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                        directory_observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Revision {
                            ino: lower, expected: before.revision.as_ref().ok_or("ENOTSUP: directory rename requires lower revisions")?,
                        })?);
                    }
                    let dh = self.opendir(replaced.ino, &controls)?;
                    let page = self.readdir(replaced.ino, dh, 0, 1, &controls);
                    let cleanup = self.releasedir(replaced.ino, dh);
                    let page = match page { Ok(page) => { cleanup?; page }, Err(reason) => { self.record(cleanup); return Err(reason); } };
                    if !page.entries.is_empty() { return Err("ENOTEMPTY: rename destination is not empty".into()); }
                }
            }
            let (origin, target, source_node, replaced_node) = {
                let state = self.shared.state.lock().unwrap();
                (state.nodes[&parent.id].clone(), state.nodes[&destination.id].clone(), state.nodes[&entry.ino.id].clone(), replaced.as_ref().map(|(_, entry)| state.nodes[&entry.ino.id].clone()))
            };
            if source_node.boundary != target.boundary { return Err("EXDEV: rename crosses overlay boundary".into()); }
            if let Some((_, replaced)) = &replaced {
                if source_node.selected().0 == replaced_node.as_ref().unwrap().selected().0
                    && entry.stat.metadata.identity.is_some()
                    && entry.stat.metadata.identity == replaced.stat.metadata.identity { return Ok(()); }
            }
            self.check_access(parent.id, &origin, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            self.check_access(destination.id, &target, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            let mut observed = guards.observations.to_vec();
            observed.extend(directory_observed);
            if source_node.upper.is_none() && !directory {
                if entry.stat.metadata.nlink.is_some_and(|count| count > 1) { return Err("ENOTSUP: rename cannot split a lower hardlink group".into()); }
                let expected = entry.stat.revision.clone().ok_or("ENOTSUP: rename source revisions unavailable")?;
                observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                    parent: origin.lower.ok_or("ENOENT: lower source parent missing")?, name: name.to_vec(), expected: Some(expected),
                }))?);
            }
            let replaced_upper = replaced_node.as_ref().and_then(|node| node.upper);
            let expected = replaced.as_ref().map(|(_, entry)| {
                let revision = if directory { entry.stat.revision.as_ref().and_then(|revision| revision.backing.as_deref()).cloned() } else { entry.stat.revision.clone() };
                revision.ok_or("ENOTSUP: rename destination revisions unavailable")
            }).transpose()?;
            if replaced_upper.is_none() && self.lower_visible(destination.id, new_name) {
                if let Some(lower) = target.lower {
                    observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: lower, name: new_name.to_vec(), expected: expected.clone() }))?);
                }
            }
            let origin_whiteout = self.prepare_whiteout(parent, name, directory, &mut observed, &controls)?;
            let target_whiteout = self.prepare_whiteout(destination, new_name, directory, &mut observed, &controls)?;
            self.shared.state.lock().unwrap().copying = true;
            let copying = materialize::Copying(self);
            let result = async {
                if directory && source_node.lower.is_some() { self.materialize_tree(entry.ino, &controls, &guards, &mut observed).await?; }
                let source_node = self.shared.state.lock().unwrap().nodes[&entry.ino.id].clone();
                let mut origin = if source_node.upper.is_none() && entry.stat.metadata.kind == VfsEntryKind::Symlink {
                    Some(self.prepare_origin(entry.ino.id, &controls)?)
                } else { None };
                let destination_path = {
                    let state = self.shared.state.lock().unwrap();
                    [b"/".as_slice(), Self::child_path(&state, destination.id, new_name).join(&b'/').as_slice()].concat()
                };
                if let Some(origin) = &origin { self.origin_destination(origin, &destination_path)?; }
                let moved_origins = self.relocated_origins(entry.ino.id, &destination_path, directory)?;
                let guards = FuseMutationOptions { observations: &observed, ..guards };
                self.observations(&guards)?;
                let added: usize = [origin_whiteout.as_ref(), target_whiteout.as_ref()].into_iter().flatten().map(|(_, bytes)| *bytes).sum();
                {
                    let state = self.shared.state.lock().unwrap();
                    let before = Self::child_path(&state, parent.id, name); let after = Self::child_path(&state, destination.id, new_name);
                    let reclaimed: usize = if directory { state.whiteouts.iter().filter(|(path, _)| path.len() > before.len() && path.starts_with(&before) || path.len() > after.len() && path.starts_with(&after)).map(|(_, bytes)| *bytes).sum() } else { 0 };
                    if added > removal::MAX_WHITEOUT_BYTES.saturating_sub(state.whiteout_bytes - reclaimed) { return Err("ENOSPC: overlay whiteout metadata limit".into()); }
                }
                {
                    let mut state = self.shared.state.lock().unwrap();
                    state.removing = vec![Self::child_path(&state, parent.id, name), Self::child_path(&state, destination.id, new_name)];
                    state.generation = state.generation.wrapping_add(1);
                }
                let changing = removal::Removing(self);
                // A lower source is staged directly at the destination. Failed or
                // cancelled rename must not leave an upper copy hiding its writer.
                let source = if source_node.upper.is_none() && entry.stat.metadata.kind == VfsEntryKind::File {
                    let lower = source_node.lower.unwrap();
                    let fh = self.shared.layers[1].open(lower, &FuseOpenOptions {
                        access: FuseAccess::Read, synchronization: None, write_operation: None, special: None,
                    }, &FuseMutationOptions { operation: controls.clone(), ..Default::default() }).await?;
                    Some(copy_up::Source {
                        fs: self, ino: lower, fh, options: controls.clone(), revision: entry.stat.revision.clone().unwrap(),
                        size: entry.stat.metadata.size, limit: None, offset: 0, closed: false,
                    })
                } else { None };
                let link_target = if source_node.upper.is_none() && entry.stat.metadata.kind == VfsEntryKind::Symlink {
                    Some(self.shared.layers[1].readlink(source_node.lower.unwrap(), &controls)?)
                } else { None };
                let (upper_target, _) = self.copy_up(destination.id, &controls, &guards, None).await?;
                let upper_origin = if source_node.upper.is_some() {
                    Some(self.copy_up(parent.id, &controls, &guards, None).await?.0)
                } else { None };
                let observations = self.observations(&guards)?;
                let upper_source = if let Some(upper_source) = source_node.upper {
                    let upper_origin = upper_origin.unwrap();
                    let ancestors = [FuseAncestorBinding { parent: upper_origin, name: name.to_vec(), ino: upper_source }];
                    let entries = [FuseEntryBinding { parent: upper_target, name: new_name.to_vec(), expected: replaced_upper.and(expected) }];
                    self.shared.layers[0].rename(upper_origin, name, upper_target, new_name, &FuseRenameOptions {
                        mutation: FuseMutationOptions { operation: controls, observations: &observations, ancestors: &ancestors, entries: if options.no_replace { &[] } else { &entries } },
                        no_replace: options.no_replace,
                    }).await?;
                    upper_source
                } else {
                    let expected = replaced_upper.and(expected);
                    let entries = [FuseEntryBinding { parent: upper_target, name: new_name.to_vec(), expected: expected.clone() }];
                    let mapped = FusePublicationOptions {
                        mutation: FuseMutationOptions { operation: controls, observations: &observations, entries: if options.no_replace { &[] } else { &entries }, ..Default::default() },
                        expected, max_bytes: Some(entry.stat.metadata.size),
                        mode: Some(entry.stat.metadata.mode & 0o7777), atime_ns: entry.stat.atime_ns, mtime_ns: entry.stat.mtime_ns,
                        ..Default::default()
                    };
                    if let Some(source) = source {
                        self.shared.layers[0].publish(upper_target, new_name, Box::new(source), &mapped).await?.entry.ino
                    } else {
                        self.shared.layers[0].publish_symlink(upper_target, new_name, link_target.as_ref().unwrap(), &mapped).await?.ino
                    }
                };
                if let Some(origin) = &mut origin { self.attach_origin(entry.ino.id, origin); }
                self.hide_entry(parent, name, entry.ino, origin_whiteout, directory);
                self.hide_entry(destination, new_name, replaced.as_ref().map_or(entry.ino, |(_, entry)| entry.ino), target_whiteout, directory);
                let lower = {
                    let mut state = self.shared.state.lock().unwrap();
                    for (id, moves) in moved_origins { state.origins.get_mut(&id).unwrap().moves = moves; }
                    state.nodes.get_mut(&parent.id).unwrap().dependents -= 1;
                    let node = state.nodes.get_mut(&entry.ino.id).unwrap();
                    node.parent = Some(destination.id); node.name = new_name.to_vec(); node.upper = Some(upper_source);
                    let lower = node.lower.take();
                    let owner = state.nodes.get_mut(&destination.id).unwrap();
                    owner.dependents += 1; owner.children.insert(new_name.to_vec(), entry.ino.id);
                    let mut lowers: Vec<_> = lower.into_iter().collect();
                    if directory {
                        let mut children: Vec<_> = state.nodes[&entry.ino.id].children.values().copied().collect();
                        while let Some(id) = children.pop() {
                            let node = state.nodes.get_mut(&id).unwrap();
                            children.extend(node.children.values().copied());
                            lowers.extend(node.lower.take());
                        }
                    }
                    lowers
                };
                self.keep_copies();
                drop(changing);
                for lower in lower { self.record(self.shared.layers[1].forget(lower, 1)); }
                if let Some((_, replaced)) = &replaced { self.release_origins(replaced.ino.id, true); }
                Ok(())
            }.await;
            drop(copying);
            let cleanup = self.rollback_copies().await;
            match result { Ok(()) => cleanup, Err(reason) => { self.record(cleanup); Err(reason) } }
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
    fn rename_checks_combined_whiteout_budget_before_effects() {
        use std::task::{Context, Poll, Waker};
        macro_rules! done { ($future:expr) => { match $future.as_mut().poll(&mut Context::from_waker(Waker::noop())) { Poll::Ready(result) => result.unwrap(), Poll::Pending => panic!("memory operation suspended") } }; }
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        for layer in [&lower, &upper] {
            let file = done!(layer.create(layer.root(), b"source", &Default::default()));
            layer.release(file.entry.ino, file.fh, &Default::default()).unwrap(); layer.forget(file.entry.ino, 1).unwrap();
        }
        let target = done!(lower.create(lower.root(), b"target", &Default::default())); lower.release(target.entry.ino, target.fh, &Default::default()).unwrap(); lower.forget(target.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let (_, bytes) = fs.prepare_whiteout(fs.root(), b"source", false, &mut Vec::new(), &Default::default()).unwrap().unwrap();
        fs.shared.state.lock().unwrap().whiteout_bytes = removal::MAX_WHITEOUT_BYTES - bytes;
        let options = FuseRenameOptions::default();
        let Poll::Ready(Err(reason)) = fs.rename(fs.root(), b"source", fs.root(), b"target", &options).as_mut().poll(&mut Context::from_waker(Waker::noop())) else { panic!("combined whiteouts must exceed capacity"); };
        assert!(reason.starts_with("ENOSPC:"));
        let source = upper.lookup(upper.root(), b"source", &Default::default()).unwrap(); upper.forget(source.ino, 1).unwrap();
        assert!(upper.lookup(upper.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        { let state = fs.shared.state.lock().unwrap(); assert!(state.whiteouts.is_empty()); assert!(state.removing.is_empty()); }
        done!(fs.destroy());
    }
    #[test]
    fn upper_only_rename_and_unlink_need_no_whiteout_capacity() {
        use std::task::{Context, Poll, Waker};
        macro_rules! done { ($future:expr) => { match $future.as_mut().poll(&mut Context::from_waker(Waker::noop())) { Poll::Ready(result) => result.unwrap(), Poll::Pending => panic!("memory operation suspended") } }; }
        let upper = Arc::new(MemoryVfs::new().fuse());
        let file = done!(upper.create(upper.root(), b"source", &Default::default())); upper.release(file.entry.ino, file.fh, &Default::default()).unwrap(); upper.forget(file.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper).unwrap();
        fs.shared.state.lock().unwrap().whiteout_bytes = removal::MAX_WHITEOUT_BYTES;
        done!(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default()));
        done!(fs.unlink(fs.root(), b"target", &Default::default()));
        assert!(fs.shared.state.lock().unwrap().whiteouts.is_empty()); done!(fs.destroy());
    }

}
