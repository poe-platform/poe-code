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
            if !options.remove.is_empty() || options.own_cleanup && matches!(content, Content::Symlink(_)) {
                return Err("ENOTSUP: overlay publication cleanup and companion mutations unavailable".into());
            }
            if let Some(backup) = &options.backup {
                if options.preserve_identity || options.expected.is_none() || (!backup.rename && matches!(content, Content::Symlink(_))) {
                    return Err("EINVAL: backup requires regular-file replacement".into());
                }
                if backup.parent != parent { return Err("ENOTSUP: backup must be a sibling".into()); }
                validate_name(&backup.name)?;
                std::str::from_utf8(&backup.name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
                if backup.name == name { return Err("EINVAL: backup must be distinct".into()); }
            }
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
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
                cancel: Some(&cancel), removal: options.mutation.operation.removal.clone(),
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
                Some(expected) if existing.as_ref().and_then(|(_, entry)| entry.stat.revision.as_ref()) != Some(expected) => return Err("EAGAIN: overlay publication target changed".into()),
                _ => (),
            }
            if existing.as_ref().is_some_and(|(_, entry)| {
                entry.stat.metadata.kind != VfsEntryKind::File
                    && (!(matches!(&content, Content::Symlink(_)) || options.backup.as_ref().is_some_and(|b| b.rename)) || entry.stat.metadata.kind != VfsEntryKind::Symlink)
            }) {
                return Err("EINVAL: invalid publication target kind".into());
            }
            let backup_existing = if let Some(backup) = &options.backup {
                let entry = match self.lookup_pinned(parent, &backup.name, &controls) {
                    Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                    Err(reason) if reason.starts_with("ENOENT:") => None,
                    Err(reason) => return Err(reason),
                };
                if entry.as_ref().is_some_and(|(_, entry)| entry.stat.metadata.kind == VfsEntryKind::Directory) {
                    return Err("EISDIR: backup is a directory".into());
                }
                match &backup.expected {
                    None if entry.is_some() => return Err("EEXIST: backup exists".into()),
                    Some(expected) if entry.as_ref().and_then(|(_, entry)| entry.stat.revision.as_ref()) != Some(expected) => return Err("EAGAIN: backup changed".into()),
                    _ => (),
                }
                entry
            } else { None };
            let backup_upper = backup_existing.as_ref().and_then(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].upper);
            let parent_node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            let existing_node = existing.as_ref().map(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].clone());
            let original_upper = existing_node.as_ref().and_then(|node| node.upper);
            if options.backup.as_ref().is_some_and(|b| b.rename) && original_upper.is_none() {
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
            if original_upper.is_none() && self.lower_visible(parent.id, name) {
                if let Some(lower) = parent_node.lower {
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                        parent: lower, name: name.to_vec(), expected: options.expected.clone(),
                    }))?);
                }
            }
            if let Some(backup) = &options.backup {
                if backup_upper.is_none() && self.lower_visible(parent.id, &backup.name) {
                    if let Some(lower) = parent_node.lower {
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
            let (upper, _) = self.copy_up(parent.id, &controls, &guards).await?;
            let copied_revision = if needs_copy {
                self.copy_up(existing.as_ref().unwrap().1.ino.id, &controls, &guards).await?.1
            } else { None };
            let copies = PublicationCopies {
                fs: self, copies: std::mem::take(&mut self.shared.state.lock().unwrap().copies),
            };
            drop(copying);
            let observations = self.observations(&guards)?;
            let backup_observations = options.backup.as_ref().map(|backup| self.observations(&backup.mutation)).transpose()?.unwrap_or_default();
            let mapped_backup = options.backup.as_ref().map(|backup| FusePublicationBackup {
                rename: backup.rename,
                mutation: FuseMutationOptions { operation: backup.mutation.operation.clone(), observations: &backup_observations, ..Default::default() },
                parent: upper, name: backup.name.clone(), expected: backup_upper.and(backup.expected.clone()),
            });
            let mapped = FusePublicationOptions {
                mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                expected: if needs_copy { Some(copied_revision.ok_or("ENOTSUP: publication copy requires upper revisions")?) } else { original_upper.and(options.expected.clone()) },
                max_bytes: options.max_bytes, mode: options.mode,
                atime_ns: options.atime_ns, mtime_ns: options.mtime_ns,
                preserve_identity: options.preserve_identity, own_cleanup: options.own_cleanup,
                backup: mapped_backup,
                ..Default::default()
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
                                let name = &options.backup.as_ref().unwrap().name;
                                if self.shared.state.lock().unwrap().nodes[&parent.id].children.get(name).copied() != Some(entry.ino.id) {
                                    return Err("EAGAIN: overlay backup binding changed".into());
                                }
                            }
                            Ok(mutation)
                        }),
                    };
                    self.shared.layers[0].publish(upper, name, Box::new(source), &mapped).await?
                },
                Content::Symlink(target) => FusePublishedEntry {
                    entry: self.shared.layers[0].publish_symlink(upper, name, target, &mapped).await?,
                    cleanup: None,
                },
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
