use super::*;
use std::ops::{Deref, DerefMut};
use std::sync::RwLockWriteGuard;

#[derive(Clone)]
enum Condition {
    Revision(FuseRevision),
    Entry {
        name: String,
        expected: Option<FuseRevision>,
    },
    Ancestor {
        name: String,
        identity: EntryIdentity,
    },
}

#[derive(Clone)]
pub(crate) struct MemoryObservation {
    storage: MemoryVfs,
    scope: u64,
    pin: Pin,
    condition: Condition,
}
impl MemoryObservation {
    fn check(&self, storage: &MemoryState) -> Result<(), String> {
        if let Condition::Revision(expected) = &self.condition {
            return if expected.matches(self.scope, &self.pin.stat(&self.storage, storage)?) {
                Ok(())
            } else {
                Err("EAGAIN: observed inode changed".into())
            };
        }
        let Pin::Directory(parent) = &self.pin else {
            return Err("ENOTSUP: atomic observation requires a memory directory".into());
        };
        let location = parent
            .location
            .lock()
            .map_err(|_| "EIO: observed directory poisoned")?;
        let path = location
            .path
            .as_ref()
            .ok_or("EAGAIN: observed directory detached")?;
        let stat = self
            .storage
            .resolved_metadata(storage, path)
            .ok_or("EAGAIN: observed directory missing")?;
        if stat.mode & 0o100 == 0 {
            return Err("EACCES: observed parent search denied".into());
        }
        let name = match &self.condition {
            Condition::Entry { name, .. } | Condition::Ancestor { name, .. } => name,
            Condition::Revision(_) => unreachable!(),
        };
        let child = if path == "/" {
            format!("/{name}")
        } else {
            format!("{path}/{name}")
        };
        let current = self.storage.resolved_metadata(storage, &child);
        let matches = match &self.condition {
            Condition::Entry { expected, .. } => match (expected, current.as_ref()) {
                (None, None) => true,
                (Some(expected), Some(current)) => expected.matches(self.scope, current),
                _ => false,
            },
            Condition::Ancestor { identity, .. } => current
                .as_ref()
                .is_some_and(|stat| stat.identity.as_ref() == Some(identity)),
            Condition::Revision(_) => unreachable!(),
        };
        if matches {
            Ok(())
        } else {
            Err("EAGAIN: observed binding changed".into())
        }
    }
}

pub(super) struct MutationStorage<'a> {
    destination: RwLockWriteGuard<'a, MemoryState>,
    _observed: Vec<RwLockWriteGuard<'a, MemoryState>>,
}
impl Deref for MutationStorage<'_> {
    type Target = MemoryState;
    fn deref(&self) -> &MemoryState {
        &self.destination
    }
}
impl DerefMut for MutationStorage<'_> {
    fn deref_mut(&mut self) -> &mut MemoryState {
        &mut self.destination
    }
}

impl MemoryFuse {
    pub(super) fn observe_memory(
        &self,
        condition: FuseAtomicCondition<'_>,
    ) -> Result<FuseAtomicObservation, String> {
        let session = self.admit()?;
        let (ino, condition) = match condition {
            FuseAtomicCondition::Revision { ino, expected } => {
                (ino, Condition::Revision(expected.clone()))
            }
            FuseAtomicCondition::Entry(binding) => {
                validate_name(&binding.name)?;
                let name = std::str::from_utf8(&binding.name)
                    .map_err(|_| "ENOTSUP: memory names require UTF-8")?
                    .to_owned();
                (
                    binding.parent,
                    Condition::Entry {
                        name,
                        expected: binding.expected.clone(),
                    },
                )
            }
            FuseAtomicCondition::Ancestor(binding) => {
                validate_name(&binding.name)?;
                let name = std::str::from_utf8(&binding.name)
                    .map_err(|_| "ENOTSUP: memory names require UTF-8")?
                    .to_owned();
                (
                    binding.parent,
                    Condition::Ancestor {
                        name,
                        identity: self.inode(&session, binding.ino)?.identity.clone(),
                    },
                )
            }
        };
        let pin = self.inode(&session, ino)?.pin.clone();
        if matches!(pin, Pin::Device { .. }) {
            return Err("ENOTSUP: device atomic observation unavailable".into());
        }
        let memory = MemoryObservation {
            storage: self.storage.clone(),
            scope: self.scope,
            pin,
            condition,
        };
        let storage = self
            .storage
            .state
            .read()
            .map_err(|_| "EIO: storage lock poisoned")?;
        memory.check(&storage)?;
        Ok(FuseAtomicObservation {
            memory,
            cancellation: self.publication_abort.clone(),
        })
    }

}

impl MemoryVfs {
    pub(super) fn mutation_storage<'a>(
        &'a self,
        operation: &FuseOptions<'_>,
        observations: impl IntoIterator<Item = &'a FuseAtomicObservation>,
    ) -> Result<MutationStorage<'a>, String> {
        operation.check()?;
        let observations: Vec<_> = observations.into_iter().collect();
        if observations.is_empty() {
            let destination = self
                .state
                .write()
                .map_err(|_| "EIO: storage lock poisoned")?;
            operation.check()?;
            return Ok(MutationStorage {
                destination,
                _observed: Vec::new(),
            });
        }
        let mut stores: Vec<&MemoryVfs> = observations
            .iter()
            .map(|observation| &observation.memory.storage)
            .collect();
        stores.push(self);
        // Use the storage-wide order also used by overlay_layers and transfer_to.
        stores.sort_unstable_by_key(|store| store.id);
        stores.dedup_by_key(|store| store.id);
        let mut locks: Vec<_> = stores
            .iter()
            .map(|store| {
                store
                    .state
                    .write()
                    .map_err(|_| "EIO: atomic storage lock poisoned".to_owned())
            })
            .collect::<Result<_, _>>()?;
        operation.check()?;
        for observation in observations {
            if observation.cancellation.is_cancelled() {
                return Err("EBADF: observed filesystem destroyed".into());
            }
            let index = stores
                .iter()
                .position(|store| store.id == observation.memory.storage.id)
                .unwrap();
            observation.memory.check(&locks[index])?;
        }
        let destination = stores
            .iter()
            .position(|store| store.id == self.id)
            .unwrap();
        Ok(MutationStorage {
            destination: locks.swap_remove(destination),
            _observed: locks,
        })
    }
}

impl FuseAtomicObservation {
    // Trusted composition can prove emptiness without opening an unreadable
    // directory. Keep this private and retain the observation through commit.
    pub(crate) fn has_children(
        &self, mut visible: impl FnMut(&[u8]) -> bool, options: &FuseOptions<'_>,
    ) -> Result<bool, String> {
        options.check()?;
        if self.cancellation.is_cancelled() { return Err("EBADF: observed filesystem destroyed".into()); }
        let storage = self.memory.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
        self.memory.check(&storage)?;
        let Pin::Directory(directory) = &self.memory.pin else { return Err("ENOTDIR: expected a directory".into()); };
        let location = directory.location.lock().map_err(|_| "EIO: directory lock poisoned")?;
        let Some(path) = &location.path else { return Ok(false); };
        if storage.devices == Devices::Mounted { return Err("ENOTSUP: mounted device inspection unavailable".into()); }
        if path == "/" && matches!(storage.devices, Devices::Null | Devices::Extended) && visible(b"dev") { return Ok(true); }
        let prefix = if path == "/" { "/".to_owned() } else { format!("{path}/") };
        let mut after = None;
        while let Some((name, _)) = next_child(&storage, &prefix, after.as_deref(), options)? {
            if visible(name.as_bytes()) { return Ok(true); }
            after = Some(name);
        }
        Ok(false)
    }

    // Trusted overlay metadata inspection must not acquire directory read
    // permission or follow symlinks while counting names hidden by a whiteout.
    pub(crate) fn count_file_links(
        &self, identity: &EntryIdentity, maximum: usize, options: &FuseOptions<'_>,
    ) -> Result<usize, String> {
        options.check()?;
        if self.cancellation.is_cancelled() { return Err("EBADF: observed filesystem destroyed".into()); }
        let storage = self.memory.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
        self.memory.check(&storage)?;
        let Pin::Directory(directory) = &self.memory.pin else { return Err("ENOTDIR: expected a directory".into()); };
        let location = directory.location.lock().map_err(|_| "EIO: directory lock poisoned")?;
        let Some(path) = &location.path else { return Ok(0); };
        if storage.devices == Devices::Mounted { return Err("ENOTSUP: mounted device inspection unavailable".into()); }
        let EntryIdentity::Memory(device, inode) = identity else { return Err("ENOTSUP: foreign file identity".into()); };
        if *device != self.memory.storage.id { return Ok(0); }
        let prefix = if path == "/" { "/".to_owned() } else { format!("{path}/") };
        let mut count = 0;
        for (name, node) in storage.nodes.range(prefix.clone()..) {
            options.check()?;
            if !name.starts_with(&prefix) || count == maximum { break; }
            if matches!(node, MemoryNode::File { ino } if ino == inode) { count += 1; }
        }
        Ok(count)
    }

    // Overlay-only namespace effects must commit under the same backing locks
    // as their retained conditions. The callback must not call a provider.
    pub(crate) fn commit<T>(
        observations: &[Self],
        options: &FuseOptions<'_>,
        commit: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        options.check()?;
        let mut stores: Vec<_> = observations.iter().map(|observation| &observation.memory.storage).collect();
        stores.sort_unstable_by_key(|store| store.id);
        stores.dedup_by_key(|store| store.id);
        let locks = stores.iter().map(|store| store.state.write().map_err(|_| "EIO: atomic storage lock poisoned".to_owned())).collect::<Result<Vec<_>, _>>()?;
        options.check()?;
        for observation in observations {
            if observation.cancellation.is_cancelled() { return Err("EBADF: observed filesystem destroyed".into()); }
            let index = stores.iter().position(|store| store.id == observation.memory.storage.id).unwrap();
            observation.memory.check(&locks[index])?;
        }
        commit()
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn namespace_commit_holds_every_backing_lock_and_refuses_stale_observations() {
        let lower = MemoryVfs::new(); let upper = MemoryVfs::new();
        let low = lower.fuse(); let high = upper.fuse();
        let observations = [&low, &high].into_iter().map(|fs| fs.observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
            parent: fs.root(), name: b"entry".to_vec(), expected: None,
        })).unwrap()).collect::<Vec<_>>();
        FuseAtomicObservation::commit(&observations, &Default::default(), || {
            assert!(matches!(lower.state.try_write(), Err(std::sync::TryLockError::WouldBlock)));
            assert!(matches!(upper.state.try_write(), Err(std::sync::TryLockError::WouldBlock)));
            Ok(())
        }).unwrap();
        use crate::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
        run_fuse_future(write_fuse_file(&low, b"/entry", b"concurrent", &Default::default())).unwrap();
        let result: Result<(), String> = FuseAtomicObservation::commit(&observations, &Default::default(), || panic!("stale namespace commit ran"));
        assert!(result.unwrap_err().starts_with("EAGAIN:"));
        assert!(lower.state.try_write().is_ok()); assert!(upper.state.try_write().is_ok());
    }

    #[test]
    fn observation_locks_follow_existing_storage_id_order() {
        let mut lower = MemoryVfs::new();
        let mut upper = MemoryVfs::new();
        // Both stores are still empty and unobserved. Arrange the valid case
        // where allocator address order disagrees with creation/storage-id order.
        if Arc::as_ptr(&lower.state) < Arc::as_ptr(&upper.state) {
            std::mem::swap(&mut lower.state, &mut upper.state);
        }
        assert!(lower.id < upper.id);
        assert!(Arc::as_ptr(&lower.state) > Arc::as_ptr(&upper.state));
        let source = lower.fuse();
        let destination = upper.fuse();
        let observations = [source
            .observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                parent: source.root(),
                name: b"missing".to_vec(),
                expected: None,
            }))
            .unwrap()];
        let held = upper.state.write().unwrap();
        let worker = std::thread::spawn(move || {
            destination
                .check_entries(&FuseMutationOptions {
                    observations: &observations,
                    ..Default::default()
                })
                .unwrap();
        });
        // The higher-id destination is blocked. The lower-id observation must
        // already be locked, as in overlay_layers and transfer_to. No callbacks
        // or test hooks are injected into the storage critical sections.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let ordered = loop {
            if matches!(
                lower.state.try_read(),
                Err(std::sync::TryLockError::WouldBlock)
            ) {
                break true;
            }
            if std::time::Instant::now() >= deadline {
                break false;
            }
            std::thread::yield_now();
        };
        drop(held);
        worker.join().unwrap();
        assert!(
            ordered,
            "observation lock did not precede higher-id destination lock"
        );
    }
}
