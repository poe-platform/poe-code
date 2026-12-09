use super::*;
use std::future::{Future, poll_fn};
use std::pin::pin;

struct Publication<'a> {
    fs: &'a MountFuse,
    id: u64,
    pins: Vec<u64>,
}
impl Drop for Publication<'_> {
    fn drop(&mut self) {
        let done = {
            let mut state = self.fs.state.lock().unwrap();
            for id in &self.pins {
                state.nodes.get_mut(id).unwrap().pending -= 1;
                if let Err(reason) = self.fs.collect(&mut state, *id) {
                    state.cleanup_failure.get_or_insert(reason);
                }
            }
            state.publications.remove(&self.id).unwrap()
        };
        done.cancel();
    }
}
impl MountFuse {
    pub(super) async fn publish_file<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> Result<FusePublishedEntry, String> {
        let (node, entries, ancestors, remove, backup, _publication) = {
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
                },
            )?;
            let backup = if let Some(backup) = &options.backup {
                let destination = self.mutation_parent(&state, backup.parent, &backup.name)?;
                if node.mount != destination.mount {
                    return Err(error("EXDEV", "publication backup spans mounts"));
                }
                let (entries, ancestors) = self.guards(&state, node.mount, &backup.mutation)?;
                Some((destination.backing.unwrap(), entries, ancestors))
            } else {
                None
            };
            let mut pins = vec![parent];
            for binding in options.mutation.entries.iter().chain(options.remove) {
                pins.push(binding.parent);
            }
            for binding in options.mutation.ancestors {
                pins.extend([binding.parent, binding.ino]);
            }
            if let Some(backup) = &options.backup {
                pins.push(backup.parent);
                for binding in backup.mutation.entries {
                    pins.push(binding.parent);
                }
                for binding in backup.mutation.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
            }
            pins.sort_unstable_by_key(|ino| ino.id);
            pins.dedup();
            for ino in &pins {
                self.node(&state, *ino)?;
            }
            let id = state.allocate()?;
            for ino in &pins {
                state.nodes.get_mut(&ino.id).unwrap().pending += 1;
            }
            state
                .publications
                .insert(id, crate::CancellationToken::new());
            let publication = Publication {
                fs: self,
                id,
                pins: pins.into_iter().map(|ino| ino.id).collect(),
            };
            (node, entries, ancestors, remove, backup, publication)
        };
        let combined = crate::CancellationToken::new();
        let mut abort = pin!(self.publication_abort.cancelled());
        let mut cancel = options
            .mutation
            .operation
            .cancel
            .map(|token| Box::pin(token.cancelled()));
        let mapped = FusePublicationOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&combined),
                    removal: options.mutation.operation.removal.clone(),
                },
                entries: &entries,
                ancestors: &ancestors,
            },
            expected: options.expected.clone(),
            max_bytes: options.max_bytes,
            mode: options.mode,
            atime_ns: options.atime_ns,
            mtime_ns: options.mtime_ns,
            own_cleanup: options.own_cleanup,
            preserve_identity: options.preserve_identity,
            remove: &remove,
            backup: options.backup.as_ref().zip(backup.as_ref()).map(
                |(original, (parent, entries, ancestors))| FusePublicationBackup {
                    mutation: FuseMutationOptions {
                        operation: original.mutation.operation.clone(),
                        entries,
                        ancestors,
                    },
                    parent: *parent,
                    name: original.name.clone(),
                    expected: original.expected.clone(),
                },
            ),
        };
        let core = &self.mounts[node.mount].core;
        let mut publication = core.publish(node.backing.unwrap(), name, source, &mapped);
        let result = poll_fn(|cx| {
            if abort.as_mut().poll(cx).is_ready()
                || cancel
                    .as_mut()
                    .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
            {
                combined.cancel();
            }
            publication.as_mut().poll(cx)
        })
        .await;
        let published = result.map_err(|reason| {
            if self.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                error("EBADF", "mount view destroyed")
            } else {
                reason
            }
        })?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| error("EIO", "mount state poisoned"))?;
        let backing = published.entry.ino;
        match self.acquired(&mut state, &node, published.entry) {
            Ok(entry) => Ok(FusePublishedEntry {
                entry,
                cleanup: published.cleanup,
            }),
            Err(reason) => {
                if let Some(lease) = published.cleanup {
                    if let Err(cleanup) = lease.remove(&Default::default()) {
                        state.cleanup_failure.get_or_insert(cleanup);
                    }
                }
                if let Err(cleanup) = core.forget(backing, 1) {
                    state.cleanup_failure.get_or_insert(cleanup);
                }
                Err(reason)
            }
        }
    }
}
