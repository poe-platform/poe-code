use super::*;
use std::future::{Future, poll_fn};
use std::task::{Context, Poll};

pub(super) struct Mutation<'a>(&'a OverlayFuse);
impl Drop for Mutation<'_> {
    fn drop(&mut self) {
        let done = self
            .0
            .shared.state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .mutating
            .take()
            .unwrap();
        done.cancel();
    }
}
pub(super) struct Source<'a> {
    pub(super) fs: &'a OverlayFuse,
    pub(super) ino: FuseInode,
    pub(super) fh: FuseFileHandle,
    pub(super) options: FuseOptions<'a>,
    pub(super) revision: FuseRevision,
    pub(super) size: u64,
    pub(super) limit: Option<u64>,
    pub(super) offset: u64,
    pub(super) closed: bool,
}
impl Drop for Source<'_> {
    fn drop(&mut self) {
        if !self.closed {
            self.closed = true;
            self.fs.record(self.fs.shared.layers[1].release(self.ino, self.fh, &Default::default()));
        }
    }
}
impl FuseByteSource for Source<'_> {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        let next = (|| {
            self.options.check()?;
            let remaining = self.size.saturating_sub(self.offset);
            let maximum = remaining.saturating_add(1)
                .min(self.limit.map_or(u64::MAX, |limit| limit.saturating_sub(self.offset)))
                .min(65_536) as usize;
            // A resize only copies its surviving prefix. Still validate the
            // retained source revision before publishing, including at size zero.
            let bytes = if maximum == 0 { Vec::new() } else {
                self.fs.shared.layers[1].read(self.ino, self.fh, self.offset, maximum, &self.options)?
            };
            if bytes.len() > maximum {
                return Err("EIO: oversized overlay source read".into());
            }
            if bytes.is_empty() {
                self.fs.shared.layers[1].getattr(self.ino, Some(self.fh), &FuseGetattrOptions {
                    operation: self.options.clone(), expected: Some(self.revision.clone()),
                })?;
                if self.offset != self.size.min(self.limit.unwrap_or(self.size)) {
                    return Err("EAGAIN: overlay copy-up source changed".into());
                }
                return Ok(None);
            }
            self.offset = self
                .offset
                .checked_add(bytes.len() as u64)
                .ok_or("EOVERFLOW: overlay source offset")?;
            if self.offset > self.size {
                return Err("EAGAIN: overlay copy-up source grew".into());
            }
            Ok(Some(bytes))
        })();
        Poll::Ready(next.transpose())
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        if self.closed {
            return Poll::Ready(Ok(()));
        }
        self.closed = true;
        Poll::Ready(self.fs.shared.layers[1].release(self.ino, self.fh, &Default::default()))
    }
}

impl OverlayFuse {
    pub(super) async fn mutation(&self, options: &FuseOptions<'_>) -> Result<Mutation<'_>, String> {
        loop {
            options.check()?;
            let previous = {
                let mut state = self.shared.state.lock().unwrap();
                if let Some(previous) = &state.mutating {
                    Some(previous.clone())
                } else {
                    state.mutating = Some(CancellationToken::new());
                    None
                }
            };
            let Some(previous) = previous else {
                let mutation = Mutation(self);
                {
                    let mut state = self.shared.state.lock().unwrap();
                    let mut abandoned = std::mem::take(&mut state.abandoned_copies);
                    state.copies.append(&mut abandoned);
                }
                self.record(self.rollback_copies().await);
                return Ok(mutation);
            };
            let mut done = Box::pin(previous.cancelled());
            let mut cancel = options.cancel.map(|token| Box::pin(token.cancelled()));
            poll_fn(|cx| {
                if cancel
                    .as_mut()
                    .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
                {
                    return Poll::Ready(options.check());
                }
                done.as_mut().poll(cx).map(|_| Ok(()))
            })
            .await?;
        }
    }
    pub(super) fn copy_up<'a>(
        &'a self,
        id: u64,
        options: &'a FuseOptions<'a>,
        guards: &'a FuseMutationOptions<'a>,
        size: Option<u64>,
    ) -> FuseFuture<'a, (FuseInode, Option<FuseRevision>)> {
        Box::pin(async move {
            options.check()?;
            self.observations(guards)?;
            let node = self.shared.state.lock().unwrap().nodes[&id].clone();
            if let Some(upper) = node.upper {
                return Ok((upper, None));
            }
            let parent = node.parent.ok_or("EBADF: overlay copy-up has no parent")?;
            if self.shared.state.lock().unwrap().nodes[&parent].children.get(&node.name) != Some(&id) {
                return Err("ENOENT: overlay copy-up name detached".into());
            }
            let lower = node.lower.ok_or("EBADF: overlay copy-up has no source")?;
            let before = self.shared.layers[1].getattr(lower, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?;
            let mut origin = if before.metadata.kind == VfsEntryKind::Symlink { Some(self.prepare_origin(id, options)?) } else { None };
            if before.metadata.kind == VfsEntryKind::File
                && before.metadata.nlink.is_some_and(|count| count > 1)
            {
                return Err("ENOTSUP: overlay copy-up cannot split a lower hardlink group".into());
            }
            if !matches!(
                before.metadata.kind,
                VfsEntryKind::File | VfsEntryKind::Directory | VfsEntryKind::Symlink
            ) {
                return Err("ENOTSUP: overlay special-file copy-up unavailable".into());
            }
            let source = if before.metadata.kind == VfsEntryKind::File {
                let revision = before
                    .revision
                    .clone()
                    .ok_or("ENOTSUP: overlay source revisions unavailable")?;
                let fh = self.shared.layers[1]
                    .open(
                        lower,
                        &FuseOpenOptions {
                            access: FuseAccess::Read,
                            synchronization: None,
                            write_operation: None,
                            special: None,
                        },
                        &FuseMutationOptions { operation: options.clone(), ..Default::default() },
                    )
                    .await?;
                let mut source = Source {
                    fs: self, ino: lower, fh, options: options.clone(), revision,
                    size: before.metadata.size, limit: size, offset: 0, closed: false,
                };
                let stat = self.shared.layers[1].getattr(lower, Some(fh), &FuseGetattrOptions {
                    operation: options.clone(), expected: None,
                })?;
                self.shared.layers[1].getattr(lower, None, &FuseGetattrOptions {
                    operation: options.clone(), expected: Some(source.revision.clone()),
                })?;
                source.revision = stat.revision.ok_or("ENOTSUP: overlay source handle revision unavailable")?;
                source.size = stat.metadata.size;
                Some(source)
            } else {
                None
            };
            let parent_node = self.shared.state.lock().unwrap().nodes[&parent].clone();
            self.check_access(
                parent,
                &parent_node,
                3,
                &FuseAccessOptions {
                    operation: options.clone(),
                    ..Default::default()
                },
            )?;
            let (upper_parent, _) = self.copy_up(parent, options, guards, None).await?;
            let observations = self.observations(guards)?;
            let copied = match before.metadata.kind {
                VfsEntryKind::File => {
                    let source = source.unwrap();
                    let size = source.size.min(source.limit.unwrap_or(source.size));
                    self.shared.layers[0]
                        .publish(
                            upper_parent,
                            &node.name,
                            Box::new(source),
                            &FusePublicationOptions {
                                mutation: FuseMutationOptions {
                                    operation: options.clone(),
                                    observations: &observations,
                                    ..Default::default()
                                },
                                max_bytes: Some(size),
                                mode: Some(before.metadata.mode & 0o7777),
                                atime_ns: before.atime_ns,
                                mtime_ns: before.mtime_ns,
                                ..Default::default()
                            },
                        )
                        .await?
                        .entry
                }
                VfsEntryKind::Directory => {
                    self.shared.layers[0]
                        .mkdir(
                            upper_parent,
                            &node.name,
                            Some(before.metadata.mode & 0o7777),
                            &FuseMkdirOptions {
                                mutation: FuseMutationOptions {
                                    operation: options.clone(),
                                    observations: &observations,
                                    ..Default::default()
                                },
                                ..Default::default()
                            },
                        )
                        .await?
                        .entry
                }
                VfsEntryKind::Symlink => {
                    let target = self.shared.layers[1].readlink(lower, options)?;
                    self.shared.layers[0]
                        .symlink(
                            upper_parent,
                            &node.name,
                            &target,
                            &FuseMutationOptions {
                                operation: options.clone(),
                                observations: &observations,
                                ..Default::default()
                            },
                        )
                        .await?
                }
                _ => unreachable!(),
            };
            {
                let mut state = self.shared.state.lock().unwrap();
                state.nodes.get_mut(&id).unwrap().upper = Some(copied.ino);
                if state.copying {
                    state.nodes.get_mut(&id).unwrap().pending += 1;
                    state.copies.push(materialize::Copy {
                        node: id, ino: copied.ino, parent: upper_parent, name: node.name.clone(),
                        revision: copied.stat.revision.clone(), directory: before.metadata.kind == VfsEntryKind::Directory,
                    });
                }
                state.generation = state.generation.wrapping_add(1);
            }
            if let Some(origin) = &mut origin { self.attach_origin(id, origin); }
            let mut revision = copied.stat.revision;
            if before.metadata.kind != VfsEntryKind::File {
                let observations = self.observations(guards)?;
                revision = self.shared.layers[0]
                    .setattr(
                        copied.ino,
                        &FuseAttributes {
                            atime_ns: before.atime_ns,
                            mtime_ns: before.mtime_ns,
                            ..Default::default()
                        },
                        None,
                        &FuseSetattrOptions {
                            mutation: FuseMutationOptions {
                                operation: options.clone(),
                                observations: &observations,
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                    )
                    .await?
                    .revision;
            }
            if let Some(copy) = self.shared.state.lock().unwrap().copies.iter_mut().find(|copy| copy.ino == copied.ino) {
                copy.revision = revision.clone();
            }
            // Creating the child updates its immediate upper parent. Copy-up
            // also changes the visible tree of existing upper ancestors. A
            // recursively copied parent performs this update for its own chain.
            if parent_node.upper.is_some() {
                let ancestors = {
                    let state = self.shared.state.lock().unwrap();
                    let mut current = parent_node.parent;
                    let mut ancestors = Vec::new();
                    while let Some(id) = current {
                        let node = &state.nodes[&id];
                        if let Some(upper) = node.upper { ancestors.push(upper); }
                        current = node.parent;
                    }
                    ancestors
                };
                let mtime_ns = self.shared.layers[0].getattr(upper_parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?.mtime_ns;
                for upper in ancestors {
                    let observations = self.observations(guards)?;
                    self.shared.layers[0].setattr(upper, &FuseAttributes {
                        mtime_ns, ..Default::default()
                    }, None, &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: options.clone(), observations: &observations, ..Default::default()
                        },
                        ..Default::default()
                    }).await?;
                }
            }
            Ok((copied.ino, revision))
        })
    }
}
