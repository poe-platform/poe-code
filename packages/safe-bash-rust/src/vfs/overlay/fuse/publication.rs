use super::*;
use super::copy_up::Mutation;
use std::cell::{Cell, RefCell};
mod batch;
use std::task::{Context, Poll};

// The producer and its cleanup may mutate this overlay. Only after EOF and
// successful cleanup do we reserve the namespace through backing commit/adoption.
struct CommitSource<'a, 'b> {
    source: Option<Box<dyn FuseByteSource + 'b>>,
    remaining: &'b Cell<usize>,
    final_source: bool,
    acquire: FuseFuture<'b, Mutation<'a>>,
    held: &'b RefCell<Option<Mutation<'a>>>,
    eof: bool,
    closed: bool,
}
impl FuseByteSource for CommitSource<'_, '_> {
    fn poll_next(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        let next = self.source.as_mut().unwrap().poll_next(cx);
        if matches!(next, Poll::Ready(None)) { self.eof = true; }
        next
    }
    fn poll_close(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), String>> {
        if !self.closed {
            match self.source.as_mut().unwrap().poll_close(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(result) => {
                    self.closed = true;
                    drop(self.source.take());
                    result?;
                    if self.eof {
                        let left = self.remaining.get() - 1;
                        self.remaining.set(left);
                        self.final_source = left == 0;
                    }
                }
            }
        }
        if !self.final_source { return Poll::Ready(Ok(())); }
        match self.acquire.as_mut().poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(result) => {
                *self.held.borrow_mut() = Some(result?);
                Poll::Ready(Ok(()))
            }
        }
    }
}


// Producer callbacks may mutate the view. Keep this publication's copies out
// of the abandoned-copy journal until it fails or its future is dropped.
struct PublicationCopies<'a> {
    fs: &'a OverlayFuse,
    copies: Vec<super::materialize::Copy>,
}
impl PublicationCopies<'_> {
    fn keep(mut self) {
        self.fs.shared.state.lock().unwrap().copies.append(&mut self.copies);
        self.fs.keep_copies();
    }
}
impl Drop for PublicationCopies<'_> {
    fn drop(&mut self) {
        self.fs.shared.state.lock().unwrap_or_else(|p| p.into_inner()).abandoned_copies.append(&mut self.copies);
    }
}

pub(super) enum Content<'a> {
    File(Box<dyn FuseByteSource + 'a>),
    Symlink(&'a [u8]),
}

impl OverlayFuse {
    pub(super) async fn publish_entry<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        content: Content<'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> Result<FusePublishedEntry, String> {
        let result = async {
            if options.preserve_identity && options.backup.as_ref().is_some_and(|b| b.rename) {
                return Err("EINVAL: backup cannot preserve target identity".into());
            }
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if options.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid publication mode".into());
            }
            if let Content::Symlink(target) = &content {
                if target.is_empty() || target.contains(&0) {
                    return Err("EINVAL: invalid symlink target".into());
                }
                if options.max_bytes.is_some_and(|limit| target.len() as u64 > limit) {
                    return Err("EFBIG: symlink target exceeds publication limit".into());
                }
                if options.preserve_identity {
                    return Err("ENOTSUP: symlink identity publication unavailable".into());
                }
            }
            if options.own_cleanup && matches!(content, Content::Symlink(_)) {
                return Err("ENOTSUP: symlink publication cleanup unavailable".into());
            }
            if options.backup.is_some() && !options.remove.is_empty() {
                return Err("ENOTSUP: backup with companion removal unavailable".into());
            }
            if let Some(backup) = &options.backup {
                if options.preserve_identity || options.expected.is_none() || (!backup.rename && matches!(content, Content::Symlink(_))) {
                    return Err("EINVAL: backup requires regular-file replacement".into());
                }
                if backup.rename && backup.parent != parent { return Err("ENOTSUP: renamed backup must be a sibling".into()); }
                validate_name(&backup.name)?;
                std::str::from_utf8(&backup.name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
                if backup.parent == parent && backup.name == name { return Err("EINVAL: backup must be distinct".into()); }
            }
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                pins.extend(options.backup.iter().map(|backup| backup.parent));
                pins.extend(options.remove.iter().map(|binding| binding.parent));
                for mutation in std::iter::once(&options.mutation).chain(options.backup.iter().map(|backup| &backup.mutation)) {
                    pins.extend(mutation.entries.iter().map(|binding| binding.parent));
                    for binding in mutation.ancestors { pins.extend([binding.parent, binding.ino]); }
                }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked(
                [Some(&self.shared.abort), options.mutation.operation.cancel, options.backup.as_ref().and_then(|backup| backup.mutation.operation.cancel)].into_iter().flatten(),
            );
            let controls = FuseOptions {
                cancel: Some(&cancel), check: options.mutation.operation.check, removal: options.mutation.operation.removal.clone(),
            };
            let mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
            if let Some(backup) = &options.backup { self.observations(&backup.mutation)?; }
            let existing = match self.lookup_pinned(parent, name, &controls) {
                Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                Err(reason) if reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            };
            match &options.expected {
                None if existing.is_some() => return Err("EEXIST: publication requires absence".into()),
                Some(expected) => {
                    let entry = &existing.as_ref().ok_or("EAGAIN: overlay publication target changed")?.1;
                    self.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: controls.clone(), expected: Some(expected.clone()),
                    })?;
                }
                _ => (),
            }
            if existing.as_ref().is_some_and(|(_, entry)| {
                entry.stat.metadata.kind != VfsEntryKind::File
                    && (entry.stat.metadata.kind != VfsEntryKind::Symlink || options.preserve_identity
                        || options.backup.as_ref().is_some_and(|backup| !backup.rename))
            }) {
                return Err("EINVAL: invalid publication target kind".into());
            }
            let backup_existing = if let Some(backup) = &options.backup {
                let entry = match self.lookup_pinned(backup.parent, &backup.name, &controls) {
                    Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                    Err(reason) if reason.starts_with("ENOENT:") => None,
                    Err(reason) => return Err(reason),
                };
                if entry.as_ref().is_some_and(|(_, entry)| entry.stat.metadata.kind == VfsEntryKind::Directory) {
                    return Err("EISDIR: backup is a directory".into());
                }
                match &backup.expected {
                    None if entry.is_some() => return Err("EEXIST: backup exists".into()),
                    Some(expected) => {
                        let entry = &entry.as_ref().ok_or("EAGAIN: backup changed")?.1;
                        self.getattr(entry.ino, None, &FuseGetattrOptions {
                            operation: controls.clone(), expected: Some(expected.clone()),
                        })?;
                    }
                    _ => (),
                }
                entry
            } else { None };
            let backup_upper = backup_existing.as_ref().and_then(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].upper);
            let parent_node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            let existing_node = existing.as_ref().map(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].clone());
            let original_upper = existing_node.as_ref().and_then(|node| node.upper);
            if options.backup.as_ref().is_some_and(|b| b.rename) && original_upper.is_none()
                && existing.as_ref().is_none_or(|(_, entry)| entry.stat.metadata.kind != VfsEntryKind::Symlink)
            {
                return Err("ENOTSUP: lower backup displacement cannot preserve inode identity".into());
            }
            if options.preserve_identity {
                let Some((_, entry)) = &existing else { return Err("ENOTSUP: preserve-identity requires an existing file".into()); };
                if original_upper.is_none()
                    && (entry.stat.metadata.nlink != Some(1) || existing_node.as_ref().unwrap().opens != 0)
                {
                    return Err("ENOTSUP: lower identity publication requires an unshared file without open handles".into());
                }
                self.check_access(entry.ino.id, existing_node.as_ref().unwrap(), 2, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            } else {
                self.check_access(parent.id, &parent_node, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            }
            let mut observations = guards.observations.to_vec();
            let mut companions = Vec::with_capacity(options.remove.len());
            let mut names = std::collections::HashSet::new();
            for binding in options.remove {
                validate_name(&binding.name)?;
                std::str::from_utf8(&binding.name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
                if (binding.parent == parent && binding.name == name)
                    || !names.insert((binding.parent, binding.name.as_slice()))
                {
                    return Err("EINVAL: invalid publication companion".into());
                }
                let owner = self.shared.state.lock().unwrap().nodes[&binding.parent.id].clone();
                self.check_access(binding.parent.id, &owner, 3, &FuseAccessOptions {
                    operation: controls.clone(), ..Default::default()
                })?;
                let entry = match self.lookup_pinned(binding.parent, &binding.name, &controls) {
                    Ok(entry) => entry,
                    Err(reason) if reason.starts_with("ENOENT:") && binding.expected.is_none() => continue,
                    Err(reason) if reason.starts_with("ENOENT:") => return Err("EAGAIN: overlay publication companion changed".into()),
                    Err(reason) => return Err(reason),
                };
                let lookup = Lookup { fs: self, ino: entry.ino };
                let expected = binding.expected.as_ref().ok_or("EAGAIN: overlay publication companion changed")?;
                self.getattr(entry.ino, None, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(expected.clone()),
                })?;
                if entry.stat.metadata.kind == VfsEntryKind::Directory {
                    return Err("EINVAL: invalid publication companion".into());
                }
                let whiteout = self.prepare_whiteout(binding.parent, &binding.name, false, &mut observations, &controls)?;
                companions.push((binding, lookup, whiteout));
            }
            let whiteout_bytes = companions.iter().filter_map(|(_, _, whiteout)| whiteout.as_ref())
                .try_fold(0usize, |total, (_, bytes)| total.checked_add(*bytes))
                .ok_or("ENOSPC: overlay whiteout metadata limit")?;
            let check_capacity = |state: &State| {
                if whiteout_bytes > super::removal::MAX_WHITEOUT_BYTES.saturating_sub(state.whiteout_bytes) {
                    return Err("ENOSPC: overlay whiteout metadata limit".to_string());
                }
                Ok(())
            };
            if whiteout_bytes != 0 {
                check_capacity(&self.shared.state.lock().unwrap())?;
            }
            let mut entries = guards.entries.to_vec();
            entries.extend_from_slice(options.remove);
            let guards = FuseMutationOptions { entries: &entries, ..guards };
            if original_upper.is_none() && self.lower_visible(parent.id, name) {
                if let Some(lower) = parent_node.lower {
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                        parent: lower, name: name.to_vec(), expected: options.expected.clone(),
                    }))?);
                }
            }
            if let Some(backup) = &options.backup {
                let owner = self.shared.state.lock().unwrap().nodes[&backup.parent.id].clone();
                self.check_access(backup.parent.id, &owner, 3, &FuseAccessOptions {
                    operation: controls.clone(), ..Default::default()
                })?;
                if backup_upper.is_none() && self.lower_visible(backup.parent.id, &backup.name) {
                    if let Some(lower) = owner.lower {
                        observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                            parent: lower, name: backup.name.clone(), expected: backup.expected.clone(),
                        }))?);
                    }
                }
            }
            let guards = FuseMutationOptions { observations: &observations, ..guards };
            self.observations(&guards)?;
            let committing = RefCell::new(None);
            let needs_copy = (options.preserve_identity || options.backup.is_some()) && original_upper.is_none();
            self.shared.state.lock().unwrap().copying = true;
            let copying = super::materialize::Copying(self);
            let (upper, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let backup_parent = if let Some(backup) = &options.backup {
                Some(self.copy_up(backup.parent.id, &controls, &backup.mutation, None).await?.0)
            } else { None };
            let copied_revision = if needs_copy {
                self.copy_up(existing.as_ref().unwrap().1.ino.id, &controls, &guards, None).await?.1
            } else { None };
            // Pin an upper parent even for a lower-only source. Its absence in the
            // upper layer must still hold when the backing publication commits.
            for binding in options.remove {
                self.copy_up(binding.parent.id, &controls, &guards, None).await?;
            }
            let mapped_remove: Vec<_> = {
                let state = self.shared.state.lock().unwrap();
                companions.iter().filter_map(|(binding, lookup, _)| {
                    state.nodes[&lookup.ino.id].upper?;
                    Some(FuseEntryBinding {
                        parent: state.nodes[&binding.parent.id].upper.unwrap(),
                        name: binding.name.clone(),
                        expected: binding.expected.clone(),
                    })
                }).collect()
            };
            let copies = PublicationCopies {
                fs: self, copies: std::mem::take(&mut self.shared.state.lock().unwrap().copies),
            };
            drop(copying);
            let observations = self.observations(&guards)?;
            let backup_observations = options.backup.as_ref().map(|backup| self.observations(&backup.mutation)).transpose()?.unwrap_or_default();
            let mapped_backup = options.backup.as_ref().map(|backup| FusePublicationBackup {
                rename: backup.rename,
                mutation: FuseMutationOptions { operation: backup.mutation.operation.clone(), observations: &backup_observations, ..Default::default() },
                parent: backup_parent.unwrap(), name: backup.name.clone(), expected: backup_upper.and(backup.expected.clone()),
            });
            let mapped = FusePublicationOptions {
                mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                expected: if needs_copy { Some(copied_revision.ok_or("ENOTSUP: publication copy requires upper revisions")?) } else { original_upper.and(options.expected.clone()) },
                max_bytes: options.max_bytes, mode: options.mode,
                atime_ns: options.atime_ns, mtime_ns: options.mtime_ns,
                preserve_identity: options.preserve_identity, own_cleanup: options.own_cleanup,
                reserve_copy_up_capacity: options.reserve_copy_up_capacity
                    || matches!(&content, Content::File(_)) && needs_copy,
                backup: mapped_backup,
                remove: &mapped_remove,
            };
            let removing = RefCell::new(None);
            let reserve_companions = || -> Result<(), String> {
                if companions.is_empty() { return Ok(()); }
                for (binding, _, _) in &companions {
                    let owner = self.shared.state.lock().unwrap().nodes[&binding.parent.id].clone();
                    self.check_access(binding.parent.id, &owner, 3, &FuseAccessOptions {
                        operation: mapped.mutation.operation.clone(), ..Default::default()
                    })?;
                }
                let mut state = self.shared.state.lock().unwrap();
                check_capacity(&state)?;
                let mut paths = vec![Self::child_path(&state, parent.id, name)];
                for (binding, lookup, whiteout) in &companions {
                    if state.nodes[&binding.parent.id].children.get(&binding.name) != Some(&lookup.ino.id) {
                        return Err("EAGAIN: overlay publication companion changed".into());
                    }
                    let path = Self::child_path(&state, binding.parent.id, &binding.name);
                    if let Some((original, _)) = whiteout {
                        if original != &path || state.whiteouts.contains_key(original) {
                            return Err("EAGAIN: overlay publication companion changed".into());
                        }
                    }
                    paths.push(path);
                }
                state.removing = paths;
                state.generation = state.generation.wrapping_add(1);
                *removing.borrow_mut() = Some(super::removal::Removing(self));
                Ok(())
            };
            let published = match content {
                Content::File(source) => {
                    drop(mutation);
                    let expected_node = existing.as_ref().map(|(_, entry)| entry.ino.id);
                    let remaining = Cell::new(1);
                    let source = CommitSource {
                        remaining: &remaining, final_source: false,
                        source: Some(source), held: &committing, eof: false, closed: false,
                        acquire: Box::pin(async {
                            let mutation = self.mutation(&mapped.mutation.operation).await?;
                            self.observations(&guards)?;
                            if let Some(backup) = &options.backup { self.observations(&backup.mutation)?; }
                            if expected_node.is_some() && self.shared.state.lock().unwrap().nodes[&parent.id].children.get(name).copied() != expected_node {
                                return Err("EAGAIN: overlay publication binding changed".into());
                            }
                            if let Some((_, entry)) = &backup_existing {
                                let backup = options.backup.as_ref().unwrap();
                                if self.shared.state.lock().unwrap().nodes[&backup.parent.id].children.get(&backup.name).copied() != Some(entry.ino.id) {
                                    return Err("EAGAIN: overlay backup binding changed".into());
                                }
                            }
                            reserve_companions()?;
                            Ok(mutation)
                        }),
                    };
                    self.shared.layers[0].publish(upper, name, Box::new(source), &mapped).await?
                },
                Content::Symlink(target) => {
                    reserve_companions()?;
                    FusePublishedEntry {
                        entry: self.shared.layers[0].publish_symlink(upper, name, target, &mapped).await?,
                        cleanup: None,
                    }
                }
            };
            copies.keep();
            if let Some(backup) = options.backup.as_ref().filter(|b| b.rename) {
                let mut state = self.shared.state.lock().unwrap();
                let id = existing.as_ref().unwrap().1.ino.id;
                state.nodes.get_mut(&parent.id).unwrap().children.remove(name);
                state.nodes.get_mut(&parent.id).unwrap().children.insert(backup.name.clone(), id);
                let node = state.nodes.get_mut(&id).unwrap();
                node.name = backup.name.clone();
                node.lower = None;
            }
            for (binding, lookup, whiteout) in companions {
                self.hide_entry(binding.parent, &binding.name, lookup.ino, whiteout, false);
                self.release_origins(lookup.ino.id, true);
            }
            let backing = published.entry.ino;
            match self.adopt_upper(parent, name, published.entry) {
                Ok(entry) => {
                    let cleanup = published.cleanup.map(|cleanup| self.own_cleanup(_operation.completion.id, parent, name, &entry, cleanup));
                    Ok(FusePublishedEntry { entry, cleanup })
                },
                Err(reason) => {
                    self.record(self.shared.layers[0].forget(backing, 1));
                    if let Some(cleanup) = published.cleanup { self.discard_cleanup(cleanup).await; }
                    Err(reason)
                }
            }
        }.await;
        // Failed attempts return their copies to the journal. Drain it under
        // a fresh mutation slot; dropped futures leave it for the next mutation
        // or destruction, using the same guarded rollback path.
        let needs_cleanup = {
            let state = self.shared.state.lock().unwrap();
            !state.copies.is_empty() || !state.abandoned_copies.is_empty()
        };
        if result.is_err() && needs_cleanup {
            self.record(self.mutation(&Default::default()).await.map(drop));
        }
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                "EBADF: overlay destroyed".into()
            } else { reason }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::FuseBytesSource;
    use crate::shell::fixtures::seed_file;
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse_runtime::{resolve_fuse_publication_target, run_fuse_future, stat_fuse_path};

    #[test]
    fn companion_whiteouts_share_the_existing_metadata_limit() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        for path in ["/a", "/b"] {
            seed_file(&lower, path, b"source").unwrap();
        }
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let a = resolve_fuse_publication_target(&fs, b"/a", &Default::default()).unwrap();
        let b = resolve_fuse_publication_target(&fs, b"/b", &Default::default()).unwrap();
        let one = fs.prepare_whiteout(fs.root(), b"a", false, &mut Vec::new(), &Default::default()).unwrap().unwrap().1;
        fs.shared.state.lock().unwrap().whiteout_bytes = super::super::removal::MAX_WHITEOUT_BYTES - one;
        let remove = [a.entry_binding().unwrap(), b.entry_binding().unwrap()];
        let result = run_fuse_future(fs.publish(fs.root(), b"result",
            Box::new(FuseBytesSource::new(b"new")),
            &FusePublicationOptions { remove: &remove, ..Default::default() },
        ));
        assert!(result.err().unwrap().starts_with("ENOSPC:"));
        assert!(fs.shared.state.lock().unwrap().whiteouts.is_empty());
        for path in [b"/a", b"/b"] { assert!(stat_fuse_path(&fs, path, &Default::default()).is_ok()); }
        assert!(stat_fuse_path(&upper.fuse(), b"/result", &Default::default()).is_err());
    }
}
