use super::*;
use std::sync::Weak;

pub(super) type CleanupRegistry = Mutex<BTreeMap<u64, Arc<MemoryTreeCleanup>>>;

struct CleanupState {
    parent: Option<Arc<Mutex<DirectoryReadState>>>,
    settled: Option<(bool, Result<(), String>)>,
}

pub(super) struct MemoryTreeCleanup {
    id: u64,
    storage: MemoryVfs,
    registry: Weak<CleanupRegistry>,
    pub(super) identity: EntryIdentity,
    name: String,
    state: Mutex<CleanupState>,
}

impl std::fmt::Debug for MemoryTreeCleanup {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("MemoryTreeCleanup")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

impl MemoryTreeCleanup {
    pub(super) fn new(
        id: u64,
        storage: MemoryVfs,
        registry: Weak<CleanupRegistry>,
        parent: Arc<Mutex<DirectoryReadState>>,
        identity: EntryIdentity,
        name: String,
    ) -> Self {
        Self {
            id,
            storage,
            registry,
            identity,
            name,
            state: Mutex::new(CleanupState {
                parent: Some(parent),
                settled: None,
            }),
        }
    }

    pub(super) fn active(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.settled.is_none())
    }

    pub(super) fn retire(
        &self,
        remove: bool,
        options: &FuseOptions<'_>,
        destruction: bool,
    ) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "EIO: cleanup state poisoned")?;
        if let Some((removing, result)) = &state.settled {
            // Destruction may have snapshotted this lease while caller cleanup
            // was running. Its failure belongs to that caller, so only drain it.
            if destruction {
                return Ok(());
            }
            return if remove && !removing {
                Err("EBADF: cleanup already closed".into())
            } else {
                result.clone()
            };
        }
        let result = (|| {
            if !remove {
                return Ok(());
            }
            options.check()?;
            let mut storage = self
                .storage
                .state
                .write()
                .map_err(|_| "EIO: storage lock poisoned")?;
            let parent = state
                .parent
                .as_ref()
                .unwrap()
                .lock()
                .map_err(|_| "EIO: directory lock poisoned")?;
            let parent_path = parent
                .path
                .as_ref()
                .ok_or("EAGAIN: cleanup parent detached")?;
            let path = if parent_path == "/" {
                format!("/{}", self.name)
            } else {
                format!("{parent_path}/{}", self.name)
            };
            let current = self
                .storage
                .resolved_metadata(&storage, &path)
                .ok_or("EAGAIN: cleanup entry removed")?;
            if current.identity.as_ref() != Some(&self.identity) {
                return Err("EAGAIN: cleanup entry replaced".into());
            }
            let parent_stat = self
                .storage
                .resolved_metadata(&storage, parent_path)
                .ok_or("EAGAIN: cleanup parent removed")?;
            if parent_stat.mode & 0o300 != 0o300 {
                return Err("EACCES: cleanup parent mutation denied".into());
            }
            // The namespace lock keeps the observed parent location valid during
            // commit. Release its location lock before unlink updates it.
            drop(parent);
            MemoryVfs::remove_descendants_locked(&mut storage, &path)?;
            MemoryVfs::unlink_locked(&mut storage, &path);
            self.storage.bump_generation();
            Ok(())
        })();
        state.parent = None;
        state.settled = Some((remove, result.clone()));
        if let Some(registry) = self.registry.upgrade() {
            registry
                .lock()
                .map_err(|_| "EIO: cleanup registry poisoned")?
                .remove(&self.id);
        }
        result
    }
}

impl FuseTreeCleanup for MemoryTreeCleanup {
    fn remove(&self, options: &FuseOptions<'_>) -> Result<(), String> {
        self.retire(true, options, false)
    }
    fn close(&self) -> Result<(), String> {
        self.retire(false, &FuseOptions::default(), false)
    }
}
