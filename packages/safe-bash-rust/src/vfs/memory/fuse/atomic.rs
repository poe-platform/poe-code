use super::*;
use std::ops::{Deref, DerefMut};
use std::sync::{RwLock, RwLockWriteGuard};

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

    pub(super) fn mutation_storage<'a>(
        &'a self,
        operation: &FuseOptions<'_>,
        observations: impl IntoIterator<Item = &'a FuseAtomicObservation>,
    ) -> Result<MutationStorage<'a>, String> {
        operation.check()?;
        let observations: Vec<_> = observations.into_iter().collect();
        if observations.is_empty() {
            let destination = self
                .storage
                .state
                .write()
                .map_err(|_| "EIO: storage lock poisoned")?;
            operation.check()?;
            return Ok(MutationStorage {
                destination,
                _observed: Vec::new(),
            });
        }
        let mut stores: Vec<&Arc<RwLock<MemoryState>>> = observations
            .iter()
            .map(|observation| &observation.memory.storage.state)
            .collect();
        stores.push(&self.storage.state);
        stores.sort_unstable_by_key(|store| Arc::as_ptr(store));
        stores.dedup_by(|a, b| Arc::ptr_eq(a, b));
        let mut locks: Vec<_> = stores
            .iter()
            .map(|store| {
                store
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
                .position(|store| Arc::ptr_eq(store, &observation.memory.storage.state))
                .unwrap();
            observation.memory.check(&locks[index])?;
        }
        let destination = stores
            .iter()
            .position(|store| Arc::ptr_eq(store, &self.storage.state))
            .unwrap();
        Ok(MutationStorage {
            destination: locks.swap_remove(destination),
            _observed: locks,
        })
    }
}
