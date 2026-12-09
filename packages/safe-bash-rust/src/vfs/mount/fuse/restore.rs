use super::*;
use std::sync::Weak;

type Registry = Mutex<HashMap<u64, Arc<MountModeRestore>>>;

#[derive(Debug)]
pub(super) struct MountModeRestore {
    id: u64,
    backing: Arc<dyn FuseModeRestore>,
    registry: Weak<Registry>,
    result: Mutex<Option<Result<(), String>>>,
}
impl MountModeRestore {
    pub(super) fn retire(&self, destruction: bool) -> Result<(), String> {
        let mut result = self
            .result
            .lock()
            .map_err(|_| error("EIO", "mount restoration poisoned"))?;
        if let Some(result) = result.as_ref() {
            return if destruction { Ok(()) } else { result.clone() };
        }
        let restored = self.backing.restore();
        *result = Some(restored.clone());
        if let Some(registry) = self.registry.upgrade() {
            registry
                .lock()
                .map_err(|_| error("EIO", "mount restoration registry poisoned"))?
                .remove(&self.id);
        }
        restored
    }
}
impl MountFuse {
    pub(super) fn own_restore(
        &self,
        id: u64,
        backing: Arc<dyn FuseModeRestore>,
    ) -> Arc<dyn FuseModeRestore> {
        let lease = Arc::new(MountModeRestore {
            id,
            backing,
            registry: Arc::downgrade(&self.restores),
            result: Mutex::new(None),
        });
        self.restores.lock().unwrap().insert(id, lease.clone());
        lease
    }
}

impl FuseModeRestore for MountModeRestore {
    fn restore(&self) -> Result<(), String> {
        self.retire(false)
    }
}
