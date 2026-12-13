use super::*;
use std::sync::Weak;

#[derive(Default)]
struct Settlement {
    running: bool,
    result: Option<(bool, Result<(), String>)>,
    done: CancellationToken,
}

pub(super) struct Cleanup {
    id: u64,
    shared: Weak<Shared>,
    backing: Arc<dyn FuseTreeCleanup>,
    parent: FuseInode,
    name: Vec<u8>,
    pub(super) ino: FuseInode,
    directory: bool,
    settlement: Mutex<Settlement>,
}
impl std::fmt::Debug for Cleanup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OverlayCleanup")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}
struct Attempt<'a>(&'a Cleanup);
impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        let mut state = self.0.settlement.lock().unwrap_or_else(|p| p.into_inner());
        state.running = false;
        let done = state.done.clone();
        drop(state);
        done.cancel();
    }
}
impl Cleanup {
    async fn finish(&self, remove: bool, options: &FuseCleanupOptions<'_>) -> Result<(), String> {
        loop {
            let wait = {
                let mut state = self.settlement.lock().unwrap();
                if let Some((removed, result)) = &state.result {
                    return if remove && !removed {
                        Err("EBADF: overlay cleanup already closed".into())
                    } else {
                        result.clone()
                    };
                }
                if state.running {
                    Some(state.done.clone())
                } else {
                    state.running = true;
                    state.done = CancellationToken::new();
                    None
                }
            };
            if let Some(wait) = wait {
                use std::future::Future;
                let mut done = Box::pin(wait.cancelled());
                let mut cancelled = options.operation.cancel.map(|token| Box::pin(token.cancelled()));
                std::future::poll_fn(|cx| {
                    if cancelled
                        .as_mut()
                        .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
                    {
                        return std::task::Poll::Ready(options.operation.check());
                    }
                    done.as_mut().poll(cx).map(|_| Ok(()))
                })
                .await?;
            } else {
                break;
            }
        }
        let _attempt = Attempt(self);
        let fs = self.shared.upgrade().map(|shared| OverlayFuse { shared });
        // The backing lease owns its binding independently of the borrowed view.
        let mut admission_error = None;
        let _mutation = match &fs {
            Some(fs) => match fs.mutation(&options.operation).await {
                Ok(mutation) => Some(mutation),
                Err(reason) => {
                    admission_error = Some(reason);
                    None
                }
            },
            None => None,
        };
        let active_fs = fs.as_ref().filter(|fs| {
            _mutation.is_some() && !fs.shared.state.lock().unwrap().destroying
        });
        let result = async {
            if let Some(reason) = admission_error {
                self.backing.close().await?;
                return Err(reason);
            }
            if !remove {
                return self.backing.close().await;
            }
            if let Err(reason) = options.operation.check() {
                self.backing.close().await?;
                return Err(reason);
            }
            let mut observations = options.observations.to_vec();
            let whiteout = active_fs.map(|fs| {
                {
                    let state = fs.shared.state.lock().unwrap();
                    let owner = state.nodes.get(&self.parent.id).ok_or("EAGAIN: overlay cleanup parent changed")?;
                    if owner.children.get(&self.name) != Some(&self.ino.id) {
                        return Err("EAGAIN: overlay cleanup binding changed".into());
                    }
                }
                fs.prepare_whiteout(self.parent, &self.name, self.directory, &mut observations, &options.operation)
            }).transpose();
            let whiteout = match whiteout {
                Ok(whiteout) => whiteout.flatten(),
                Err(reason) => {
                    self.backing.close().await?;
                    return Err(reason);
                }
            };
            let _removing = active_fs.map(|fs| {
                let mut state = fs.shared.state.lock().unwrap();
                state.removing = vec![OverlayFuse::child_path(&state, self.parent.id, &self.name)];
                state.generation = state.generation.wrapping_add(1);
                removal::Removing(fs)
            });
            self.backing.remove(&FuseCleanupOptions { operation: options.operation.clone(), observations: &observations }).await?;
            if let Some(fs) = active_fs {
                fs.hide_entry(self.parent, &self.name, self.ino, whiteout, self.directory);
                fs.release_origins(self.ino.id, true);
            }
            Ok(())
        }
        .await;
        self.settlement.lock().unwrap().result = Some((remove, result.clone()));
        if let Some(fs) = &fs {
            let retired = {
                let mut state = fs.shared.state.lock().unwrap();
                let mut retired = Vec::new();
                if state.cleanups.remove(&self.id).is_some() {
                    state.nodes.get_mut(&self.ino.id).unwrap().pending -= 1;
                    fs.collect(&mut state, self.ino.id, &mut retired);
                }
                retired
            };
            fs.record(fs.forget_backing(retired));
        }
        result
    }
}
impl FuseTreeCleanup for Cleanup {
    fn remove<'a>(&'a self, options: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
        Box::pin(self.finish(true, options))
    }
    fn close(&self) -> FuseFuture<'_, ()> {
        Box::pin(async { self.finish(false, &Default::default()).await })
    }
}
impl OverlayFuse {
    pub(super) fn own_cleanup(
        &self,
        id: u64,
        parent: FuseInode,
        name: &[u8],
        entry: &FuseEntry,
        backing: Arc<dyn FuseTreeCleanup>,
    ) -> Arc<dyn FuseTreeCleanup> {
        let mut state = self.shared.state.lock().unwrap();
        let cleanup = Arc::new(Cleanup {
            id,
            shared: Arc::downgrade(&self.shared),
            backing,
            parent,
            name: name.to_vec(),
            ino: entry.ino,
            directory: entry.stat.metadata.kind == VfsEntryKind::Directory,
            settlement: Mutex::new(Settlement::default()),
        });
        state.nodes.get_mut(&entry.ino.id).unwrap().pending += 1;
        state.cleanups.insert(id, cleanup.clone());
        cleanup
    }
}

impl OverlayFuse {
    pub(super) fn discard_cleanup(&self, lease: Arc<dyn FuseTreeCleanup>) -> impl std::future::Future<Output = ()> + '_ {
        {
            let mut state = self.shared.state.lock().unwrap();
            if !state.failed_cleanups.iter().any(|owned| Arc::ptr_eq(owned, &lease)) { state.failed_cleanups.push(lease.clone()); }
        }
        // Registration is synchronous: a caller may need to restore a mode
        // before polling removal, and dropping that future must not lose it.
        async move {
            self.record(lease.remove(&Default::default()).await);
            self.shared.state.lock().unwrap().failed_cleanups.retain(|owned| !Arc::ptr_eq(owned, &lease));
        }
    }

    pub(super) async fn prepare_cleanup(
        &self,
        parent: FuseInode,
        name: &[u8],
        ino: FuseInode,
        options: &FuseMutationOptions<'_>,
    ) -> Result<Arc<dyn FuseTreeCleanup>, String> {
        validate_name(name)?;
        std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
        options.operation.check()?;
        let operation = {
            let mut state = self.live()?;
            let mut pins = vec![parent, ino];
            pins.extend(options.entries.iter().map(|binding| binding.parent));
            for binding in options.ancestors {
                pins.extend([binding.parent, binding.ino]);
            }
            self.operation(&mut state, pins, None)?
        };
        let cancel = CancellationToken::linked(
            [Some(&self.shared.abort), options.operation.cancel]
                .into_iter()
                .flatten(),
        );
        let controls = FuseOptions {
            cancel: Some(&cancel),
            check: options.operation.check,
            removal: options.operation.removal.clone(),
        };
        let _mutation = self.mutation(&controls).await?;
        let guards = FuseMutationOptions {
            operation: controls.clone(),
            ..*options
        };
        self.observations(&guards)?;
        let entry = self.lookup_pinned(parent, name, &controls)?;
        let _lookup = Lookup {
            fs: self,
            ino: entry.ino,
        };
        if entry.ino != ino {
            return Err("EAGAIN: cleanup binding changed".into());
        }
        if entry.stat.metadata.kind != VfsEntryKind::Directory {
            return Err("ENOTDIR: tree cleanup needs a directory".into());
        }
        self.shared.state.lock().unwrap().copying = true;
        let copying = materialize::Copying(self);
        let result = async {
            let mut observed = guards.observations.to_vec();
            let (owner, target) = {
                let state = self.shared.state.lock().unwrap();
                (
                    state.nodes[&parent.id].clone(),
                    state.nodes[&ino.id].clone(),
                )
            };
            if let (Some(parent), Some(ino)) = (owner.lower, target.lower) {
                observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Ancestor(
                    &FuseAncestorBinding {
                        parent,
                        name: name.to_vec(),
                        ino,
                    },
                ))?);
            }
            let guards = FuseMutationOptions {
                observations: &observed,
                ..guards
            };
            // A lease owns the visible tree without copying its contents: the
            // upper removal plus a conservative marker hides the borrowed lower.
            let (upper, _) = self.copy_up(ino.id, &controls, &guards, None).await?;
            let (upper_parent, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let observations = self.observations(&guards)?;
            let ancestors = [FuseAncestorBinding {
                parent: upper_parent,
                name: name.to_vec(),
                ino: upper,
            }];
            let backing = self.shared.layers[0]
                .prepare_tree_cleanup(
                    upper_parent,
                    name,
                    upper,
                    &FuseMutationOptions {
                        operation: controls.clone(),
                        observations: &observations,
                        ancestors: &ancestors,
                        ..Default::default()
                    },
                )
                .await?;
            if let Err(reason) = controls.check() {
                self.discard_cleanup(backing).await;
                return Err(reason);
            }
            let cleanup = self.own_cleanup(operation.completion.id, parent, name, &entry, backing);
            self.keep_copies();
            Ok(cleanup)
        }
        .await;
        drop(copying);
        self.record(self.rollback_copies().await);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::fuse_async::block_on;
    use crate::vfs::fuse_runtime::{read_fuse_file, stat_fuse_path, write_fuse_file};
    use std::task::{Context, Waker};

    struct GatedCleanup {
        backing: Arc<dyn FuseTreeCleanup>,
        gate: CancellationToken,
    }
    impl std::fmt::Debug for GatedCleanup {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("GatedCleanup")
        }
    }
    impl FuseTreeCleanup for GatedCleanup {
        fn remove<'a>(&'a self, options: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
            Box::pin(async move {
                self.gate.cancelled().await;
                self.backing.remove(options).await
            })
        }
        fn close(&self) -> FuseFuture<'_, ()> {
            self.backing.close()
        }
    }

    #[test]
    fn pending_overlay_cleanup_survives_drop_and_destruction() {
        for action in ["drop_view", "drop_pending", "pending_destroy"] {
            let upper = Arc::new(crate::MemoryVfs::new().fuse());
            let backing = block_on(upper.mkdir(
                upper.root(),
                b"dir",
                Some(0o755),
                &FuseMkdirOptions {
                    own_cleanup: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            let fs =
                OverlayFuse::new(Arc::new(crate::MemoryVfs::new().fuse()), upper.clone()).unwrap();
            let entry = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let id = fs.shared.state.lock().unwrap().allocate().unwrap();
            let gate = CancellationToken::new();
            let lease = fs.own_cleanup(
                id,
                fs.root(),
                b"dir",
                &entry,
                Arc::new(GatedCleanup {
                    backing: backing.cleanup.unwrap(),
                    gate: gate.clone(),
                }),
            );
            upper.forget(backing.entry.ino, 1).unwrap();
            fs.forget(entry.ino, 1).unwrap();
            let options = FuseCleanupOptions::default();
            let mut pending = lease.remove(&options);
            assert!(
                pending
                    .as_mut()
                    .poll(&mut Context::from_waker(Waker::noop()))
                    .is_pending()
            );
            let cancel = CancellationToken::new();
            cancel.cancel();
            let cancelled = FuseCleanupOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() };
            let mut waiter = lease.remove(&cancelled);
            assert!(
                matches!(waiter.as_mut().poll(&mut Context::from_waker(Waker::noop())), std::task::Poll::Ready(Err(reason)) if reason.starts_with("ECANCELED:"))
            );
            drop(waiter);
            if action == "drop_view" {
                drop(fs);
                gate.cancel();
                block_on(pending).unwrap();
            } else if action == "drop_pending" {
                drop(pending);
                block_on(fs.destroy()).unwrap();
                let retained = upper.lookup(upper.root(), b"dir", &Default::default()).unwrap();
                upper.forget(retained.ino, 1).unwrap();
                gate.cancel();
            } else {
                let mut destroy = fs.destroy();
                assert!(
                    destroy
                        .as_mut()
                        .poll(&mut Context::from_waker(Waker::noop()))
                        .is_pending()
                );
                // Dropping a destruction attempt also leaves the lease resumable.
                drop(destroy);
                gate.cancel();
                block_on(pending).unwrap();
                block_on(fs.destroy()).unwrap();
            }
            block_on(lease.remove(&Default::default())).unwrap();
            assert!(
                upper
                    .lookup(upper.root(), b"dir", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        }
    }

    #[test]
    fn cleanup_rechecks_lower_absence_after_suspension_without_reserving_markers() {
        for (present, insert) in [(false, false), (false, true), (true, true)] {
            let upper_storage = crate::MemoryVfs::new();
            let upper = Arc::new(upper_storage.fuse());
            let lower_storage = crate::MemoryVfs::new();
            let lower = Arc::new(lower_storage.fuse());
            if present { block_on(write_fuse_file(lower.as_ref(), b"/owned", b"old", &Default::default())).unwrap(); }
            let created = block_on(upper.mkdir(upper.root(), b"owned", Some(0o755), &FuseMkdirOptions { own_cleanup: true, ..Default::default() })).unwrap();
            let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
            let entry = fs.lookup(fs.root(), b"owned", &Default::default()).unwrap();
            let id = fs.shared.state.lock().unwrap().allocate().unwrap();
            let gate = CancellationToken::new();
            let lease = fs.own_cleanup(id, fs.root(), b"owned", &entry, Arc::new(GatedCleanup { backing: created.cleanup.unwrap(), gate: gate.clone() }));
            upper.forget(created.entry.ino, 1).unwrap(); fs.forget(entry.ino, 1).unwrap();
            let options = FuseCleanupOptions::default();
            let mut pending = lease.remove(&options);
            assert!(pending.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending());
            if insert { block_on(write_fuse_file(lower.as_ref(), b"/owned", b"concurrent", &Default::default())).unwrap(); }
            gate.cancel();
            let result = block_on(pending);
            if insert && !present {
                assert!(result.unwrap_err().starts_with("EAGAIN:"));
                assert!(stat_fuse_path(upper.as_ref(), b"/owned", &Default::default()).is_ok());
                assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/owned", &Default::default())).unwrap(), b"concurrent");
            } else {
                result.unwrap(); assert!(stat_fuse_path(upper.as_ref(), b"/owned", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            }
            let state = fs.shared.state.lock().unwrap();
            assert_eq!(state.whiteouts.is_empty(), !present);
            assert_eq!(state.whiteout_bytes == 0, !present);
            drop(state); block_on(fs.destroy()).unwrap();
        }
    }

}
