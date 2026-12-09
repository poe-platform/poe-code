use super::*;
use std::sync::Weak;

pub(super) type RestoreRegistry = Mutex<BTreeMap<u64, Arc<MemoryModeRestore>>>;

pub(super) enum RestoreParent {
    Directory(Arc<Mutex<DirectoryReadState>>),
    // Virtual device directories have fixed provider names rather than movable
    // storage locations. Keep and revalidate their native identity explicitly.
    Device {
        path: String,
        identity: EntryIdentity,
    },
}

pub(super) struct RestoreBinding {
    pub(super) parent: RestoreParent,
    pub(super) name: String,
    pub(super) identity: EntryIdentity,
}

pub(super) struct RestoreAuthority {
    pub(super) directory: Arc<Mutex<DirectoryReadState>>,
    pub(super) ancestors: Vec<RestoreBinding>,
}

struct RestoreState {
    authority: Option<RestoreAuthority>,
    settled: Option<Result<(), String>>,
}

pub(super) struct MemoryModeRestore {
    id: u64,
    storage: MemoryVfs,
    registry: Weak<RestoreRegistry>,
    original: u32,
    mode: u32,
    state: Mutex<RestoreState>,
}

impl std::fmt::Debug for MemoryModeRestore {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("MemoryModeRestore")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

impl MemoryModeRestore {
    pub(super) fn new(
        id: u64,
        storage: MemoryVfs,
        registry: Weak<RestoreRegistry>,
        authority: RestoreAuthority,
        original: u32,
        mode: u32,
    ) -> Self {
        Self {
            id,
            storage,
            registry,
            original,
            mode,
            state: Mutex::new(RestoreState {
                authority: Some(authority),
                settled: None,
            }),
        }
    }

    pub(super) fn retire(&self, destruction: bool) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "EIO: mode restoration state poisoned")?;
        if let Some(result) = &state.settled {
            return if destruction { Ok(()) } else { result.clone() };
        }
        let result = (|| {
            let authority = state.authority.as_ref().unwrap();
            let mut storage = self
                .storage
                .state
                .write()
                .map_err(|_| "EIO: storage lock poisoned")?;
            for binding in &authority.ancestors {
                let parent_path = match &binding.parent {
                    RestoreParent::Directory(parent) => parent
                        .lock()
                        .map_err(|_| "EIO: directory lock poisoned")?
                        .path
                        .clone()
                        .ok_or("EAGAIN: restoration ancestor detached")?,
                    RestoreParent::Device { path, identity } => {
                        if !self
                            .storage
                            .resolved_metadata(&storage, path)
                            .is_some_and(|stat| stat.identity.as_ref() == Some(identity))
                        {
                            return Err("EAGAIN: restoration device ancestor changed".into());
                        }
                        path.clone()
                    }
                };
                let path = if parent_path == "/" {
                    format!("/{}", binding.name)
                } else {
                    format!("{parent_path}/{}", binding.name)
                };
                let entry = self
                    .storage
                    .resolved_metadata(&storage, &path)
                    .ok_or("EAGAIN: restoration ancestor removed")?;
                if entry.identity.as_ref() != Some(&binding.identity) {
                    return Err("EAGAIN: restoration ancestor replaced".into());
                }
                let parent_stat = self
                    .storage
                    .resolved_metadata(&storage, &parent_path)
                    .ok_or("EAGAIN: restoration parent removed")?;
                if parent_stat.mode & 0o100 == 0 {
                    return Err("EACCES: restoration ancestor search denied".into());
                }
            }
            let mut held = authority
                .directory
                .lock()
                .map_err(|_| "EIO: directory lock poisoned")?;
            let now = crate::vfs::now_ms();
            if let Some(path) = &held.path {
                let Some(MemoryNode::Directory {
                    mode,
                    ctime_ms,
                    revision,
                    ..
                }) = storage.nodes.get_mut(path)
                else {
                    return Err("EAGAIN: restoration directory removed".into());
                };
                if *mode != self.original {
                    return Err("EAGAIN: restoration mode changed".into());
                }
                *mode = (*mode & !0o7777) | self.mode;
                *ctime_ms = now;
                *revision += 1;
            } else {
                let stat = &mut held.stat;
                if stat.mode != self.original {
                    return Err("EAGAIN: restoration mode changed".into());
                }
                stat.mode = (stat.mode & !0o7777) | self.mode;
                stat.ctime_ms = Some(now);
                stat.revision = Some(stat.revision.unwrap_or(0) + 1);
            }
            self.storage.bump_generation();
            Ok(())
        })();
        state.authority = None;
        state.settled = Some(result.clone());
        if let Some(registry) = self.registry.upgrade() {
            registry
                .lock()
                .map_err(|_| "EIO: mode restoration registry poisoned")?
                .remove(&self.id);
        }
        result
    }
}

impl FuseModeRestore for MemoryModeRestore {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move { self.retire(false) })
    }
}
