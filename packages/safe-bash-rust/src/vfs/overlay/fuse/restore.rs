use super::*;
use std::sync::Weak;

pub(super) struct Restore {
    id: u64,
    shared: Weak<Shared>,
    backing: Arc<dyn FuseModeRestore>,
}
impl std::fmt::Debug for Restore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OverlayModeRestore")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}
impl FuseModeRestore for Restore {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move {
            let fs = self.shared.upgrade().map(|shared| OverlayFuse { shared });
            let _mutation = match &fs {
                Some(fs) => Some(fs.mutation(&Default::default()).await?),
                None => None,
            };
            // The backing lease owns its authority and serializes settlement.
            // Dropping this await keeps the wrapper registered for destruction.
            let result = self.backing.restore().await;
            if let Some(fs) = fs.as_ref() {
                let mut state = fs.shared.state.lock().unwrap();
                if state.restores.remove(&self.id).is_some() {
                    state.generation = state.generation.wrapping_add(1);
                }
            }
            result
        })
    }
}
impl OverlayFuse {
    pub(super) fn own_restore(
        &self,
        id: u64,
        backing: Arc<dyn FuseModeRestore>,
    ) -> Arc<dyn FuseModeRestore> {
        let restore = Arc::new(Restore {
            id,
            shared: Arc::downgrade(&self.shared),
            backing,
        });
        self.shared
            .state
            .lock()
            .unwrap()
            .restores
            .insert(id, restore.clone());
        restore
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::fuse_async::block_on;
    use std::task::{Context, Waker};

    struct GatedRestore {
        backing: Arc<dyn FuseModeRestore>,
        gate: CancellationToken,
    }
    impl std::fmt::Debug for GatedRestore {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("GatedRestore")
        }
    }
    impl FuseModeRestore for GatedRestore {
        fn restore(&self) -> FuseFuture<'_, ()> {
            Box::pin(async move {
                self.gate.cancelled().await;
                self.backing.restore().await
            })
        }
    }

    #[test]
    fn pending_restoration_survives_view_drop_and_interrupted_destruction() {
        for drop_view in [false, true] {
            let upper = Arc::new(crate::MemoryVfs::new().fuse());
            let backing = block_on(upper.mkdir(
                upper.root(),
                b"dir",
                Some(0o700),
                &FuseMkdirOptions {
                    restore_mode: Some(0o555),
                    ..Default::default()
                },
            ))
            .unwrap();
            let fs =
                OverlayFuse::new(Arc::new(crate::MemoryVfs::new().fuse()), upper.clone()).unwrap();
            let gate = CancellationToken::new();
            let id = fs.shared.state.lock().unwrap().allocate().unwrap();
            let restore = fs.own_restore(
                id,
                Arc::new(GatedRestore {
                    backing: backing.mode_restore.unwrap(),
                    gate: gate.clone(),
                }),
            );
            let mut pending = restore.restore();
            assert!(
                pending
                    .as_mut()
                    .poll(&mut Context::from_waker(Waker::noop()))
                    .is_pending()
            );
            if drop_view {
                drop(fs);
                gate.cancel();
                block_on(pending).unwrap();
            } else {
                drop(pending);
                let mut destroy = fs.destroy();
                assert!(
                    destroy
                        .as_mut()
                        .poll(&mut Context::from_waker(Waker::noop()))
                        .is_pending()
                );
                drop(destroy);
                gate.cancel();
                block_on(fs.destroy()).unwrap();
                assert!(fs.shared.state.lock().unwrap().restores.is_empty());
            }
            block_on(restore.restore()).unwrap();
            assert_eq!(
                upper
                    .getattr(backing.entry.ino, None, &Default::default())
                    .unwrap()
                    .metadata
                    .mode
                    & 0o7777,
                0o555
            );
            upper.forget(backing.entry.ino, 1).unwrap();
        }
    }
}
