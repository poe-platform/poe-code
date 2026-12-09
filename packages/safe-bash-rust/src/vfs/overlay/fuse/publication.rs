use super::*;
use super::copy_up::Mutation;
use std::cell::RefCell;
use std::task::{Context, Poll};

// The producer and its cleanup may mutate this overlay. Only after EOF and
// successful cleanup do we reserve the namespace through backing commit/adoption.
struct CommitSource<'a, 'b> {
    source: Option<Box<dyn FuseByteSource + 'b>>,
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
                Poll::Ready(result) => { self.closed = true; drop(self.source.take()); result?; }
            }
        }
        if !self.eof { return Poll::Ready(Ok(())); }
        match self.acquire.as_mut().poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(result) => {
                *self.held.borrow_mut() = Some(result?);
                Poll::Ready(Ok(()))
            }
        }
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
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if options.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid publication mode".into());
            }
            if let Content::Symlink(target) = &content {
                if target.is_empty() || target.contains(&0) {
                    return Err("EINVAL: invalid symlink target".into());
                }
                if options.max_bytes.is_some_and(|limit| target.len() > limit) {
                    return Err("EFBIG: symlink target exceeds publication limit".into());
                }
                if options.preserve_identity {
                    return Err("ENOTSUP: symlink identity publication unavailable".into());
                }
            }
            if options.backup.is_some() || !options.remove.is_empty() || options.own_cleanup && matches!(content, Content::Symlink(_)) {
                return Err("ENOTSUP: overlay publication cleanup and companion mutations unavailable".into());
            }
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                for binding in options.mutation.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked(
                [Some(&self.shared.abort), options.mutation.operation.cancel].into_iter().flatten(),
            );
            let controls = FuseOptions {
                cancel: Some(&cancel), removal: options.mutation.operation.removal.clone(),
            };
            let mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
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
                    && (!matches!(&content, Content::Symlink(_)) || entry.stat.metadata.kind != VfsEntryKind::Symlink)
            }) {
                return Err("EINVAL: invalid publication target kind".into());
            }
            let parent_node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            let existing_node = existing.as_ref().map(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].clone());
            let original_upper = existing_node.as_ref().and_then(|node| node.upper);
            if options.preserve_identity {
                let Some((_, entry)) = &existing else { return Err("ENOTSUP: preserve-identity requires an existing file".into()); };
                if original_upper.is_none() && self.lower_visible(parent.id, name) {
                    return Err("ENOTSUP: lower identity publication requires a cleanup lease".into());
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
            let guards = FuseMutationOptions { observations: &observations, ..guards };
            self.observations(&guards)?;
            let (upper, _) = self.copy_up(parent.id, &controls, &guards).await?;
            let observations = self.observations(&guards)?;
            let mapped = FusePublicationOptions {
                mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                expected: original_upper.and(options.expected.clone()),
                max_bytes: options.max_bytes, mode: options.mode,
                atime_ns: options.atime_ns, mtime_ns: options.mtime_ns,
                preserve_identity: options.preserve_identity, own_cleanup: options.own_cleanup,
                ..Default::default()
            };
            let committing = RefCell::new(None);
            let published = match content {
                Content::File(source) => {
                    drop(mutation);
                    let expected_node = existing.as_ref().map(|(_, entry)| entry.ino.id);
                    let source = CommitSource {
                        source: Some(source), held: &committing, eof: false, closed: false,
                        acquire: Box::pin(async {
                            let mutation = self.mutation(&mapped.mutation.operation).await?;
                            if expected_node.is_some() && self.shared.state.lock().unwrap().nodes[&parent.id].children.get(name).copied() != expected_node {
                                return Err("EAGAIN: overlay publication binding changed".into());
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
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                "EBADF: overlay destroyed".into()
            } else { reason }
        })
    }
}
