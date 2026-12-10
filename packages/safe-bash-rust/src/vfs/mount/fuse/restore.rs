use super::*;
use std::sync::Weak;

type Registry = Mutex<HashMap<u64, Arc<MountModeRestore>>>;

#[derive(Default)]
struct RestoreState {
    running: bool,
    result: Option<Result<(), String>>,
    cleanup: Option<Arc<dyn FuseTreeCleanup>>,
    done: crate::CancellationToken,
}

pub(super) struct MountModeRestore {
    id: u64,
    backing: Arc<dyn FuseModeRestore>,
    registry: Weak<Registry>,
    state: Mutex<RestoreState>,
}

impl std::fmt::Debug for MountModeRestore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MountModeRestore")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

struct Attempt<'a> {
    lease: &'a MountModeRestore,
    result: Option<Result<(), String>>,
}
impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        let mut state = self.lease.state.lock().unwrap_or_else(|p| p.into_inner());
        state.running = false;
        // A dropped future releases its attempt for the next caller. A panic
        // settles a terminal error so destruction cannot wait forever.
        if let Some(result) = self.result.take() {
            state.result = Some(result);
        } else if std::thread::panicking() {
            // A completed restoration means the panic came from cleanup. Do
            // not retry that callback; retain its failure for destruction.
            if state.result.is_some() {
                state.cleanup = None;
            }
            state.result = Some(Err(error("EIO", "mount restoration interrupted")));
        }
        let done = state.done.clone();
        let settled = state.result.is_some() && state.cleanup.is_none();
        drop(state);
        if settled && !std::thread::panicking() {
            if let Some(registry) = self.lease.registry.upgrade() {
                registry.lock().unwrap().remove(&self.lease.id);
            }
        }
        done.cancel();
    }
}

impl MountModeRestore {
    pub(super) async fn retire(&self) -> Result<(), String> {
        let previous = loop {
            let pending = {
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| error("EIO", "mount restoration poisoned"))?;
                if !state.running && state.cleanup.is_none() {
                    if let Some(result) = &state.result {
                        return result.clone();
                    }
                }
                if state.running {
                    Some(state.done.clone())
                } else {
                    state.running = true;
                    state.done = crate::CancellationToken::new();
                    break state.result.clone();
                }
            };
            if let Some(done) = pending {
                done.cancelled().await;
            }
        };
        let mut attempt = Attempt {
            lease: self,
            result: None,
        };
        let mut result = match previous {
            Some(result) => result,
            None => self.backing.restore().await,
        };
        let cleanup = {
            let mut state = self.state.lock().unwrap();
            state.result = Some(result.clone());
            state.cleanup.clone()
        };
        if let Some(cleanup) = cleanup {
            let removed = cleanup.remove(&Default::default()).await;
            self.state.lock().unwrap().cleanup = None;
            result = result.and(removed);
        }
        attempt.result = Some(result.clone());
        result
    }
}
impl MountFuse {
    pub(super) fn own_restore(
        &self,
        id: u64,
        backing: Arc<dyn FuseModeRestore>,
        cleanup: Option<Arc<dyn FuseTreeCleanup>>,
    ) -> Arc<dyn FuseModeRestore> {
        let lease = Arc::new(MountModeRestore {
            id,
            backing,
            registry: Arc::downgrade(&self.restores),
            state: Mutex::new(RestoreState {
                cleanup,
                ..Default::default()
            }),
        });
        self.restores.lock().unwrap().insert(id, lease.clone());
        lease
    }
}
impl FuseModeRestore for MountModeRestore {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(self.retire())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct ReentrantRestore(Weak<MountFuse>);
    impl std::fmt::Debug for ReentrantRestore {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("ReentrantRestore")
        }
    }
    impl FuseModeRestore for ReentrantRestore {
        fn restore(&self) -> FuseFuture<'_, ()> {
            Box::pin(async move {
                let fs = self.0.upgrade().unwrap();
                let lease = fs.restores.lock().unwrap().get(&1).unwrap().clone();
                // Diagnose the old lock cycle without hanging the test process.
                if lease.state.try_lock().is_err() {
                    return Err("EIO: restoration callback holds its result lock".into());
                }
                let mut destruction = fs.destroy();
                let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
                assert!(destruction.as_mut().poll(&mut cx).is_pending());
                Ok(())
            })
        }
    }
    #[test]
    fn explicit_restoration_can_request_destruction() {
        let fs = Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(crate::MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        );
        let lease = fs.own_restore(1, Arc::new(ReentrantRestore(Arc::downgrade(&fs))), None);
        fuse_async::block_on(lease.restore()).unwrap();
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
    struct PendingRestore {
        ready: crate::CancellationToken,
        attempts: std::sync::atomic::AtomicUsize,
        fail: bool,
    }
    impl std::fmt::Debug for PendingRestore {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("PendingRestore")
        }
    }
    impl FuseModeRestore for PendingRestore {
        fn restore(&self) -> FuseFuture<'_, ()> {
            Box::pin(async move {
                self.attempts.fetch_add(1, Ordering::Relaxed);
                self.ready.cancelled().await;
                if self.fail {
                    Err("EIO: pending restore failed".into())
                } else {
                    Ok(())
                }
            })
        }
    }
    #[derive(Debug)]
    struct OwnedCleanup(std::sync::atomic::AtomicUsize);
    impl FuseTreeCleanup for OwnedCleanup {
        fn remove<'a>(&'a self, _: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
            Box::pin(async move {
                self.0.fetch_add(1, Ordering::Relaxed);
                Ok(())
            })
        }
        fn close(&self) -> FuseFuture<'_, ()> {
            panic!("failed creation must be removed")
        }
    }
    struct PendingCleanup {
        ready: crate::CancellationToken,
        attempts: std::sync::atomic::AtomicUsize,
    }
    impl std::fmt::Debug for PendingCleanup {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("PendingCleanup")
        }
    }
    impl FuseTreeCleanup for PendingCleanup {
        fn remove<'a>(&'a self, _: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
            Box::pin(async move {
                self.attempts.fetch_add(1, Ordering::Relaxed);
                self.ready.cancelled().await;
                Ok(())
            })
        }
        fn close(&self) -> FuseFuture<'_, ()> {
            panic!("failed creation must be removed")
        }
    }
    #[test]
    fn pending_cleanup_survives_dropped_restoration_without_repeating_restore() {
        for fail in [false, true] {
            let fs = MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(crate::MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap();
            let restored = crate::CancellationToken::new();
            restored.cancel();
            let backing = Arc::new(PendingRestore {
                ready: restored,
                attempts: std::sync::atomic::AtomicUsize::new(0),
                fail,
            });
            let cleanup = Arc::new(PendingCleanup {
                ready: crate::CancellationToken::new(),
                attempts: std::sync::atomic::AtomicUsize::new(0),
            });
            let lease = fs.own_restore(1, backing.clone(), Some(cleanup.clone()));
            let mut first = lease.restore();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(first.as_mut().poll(&mut cx).is_pending());
            drop(first);
            let mut destruction = fs.destroy();
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            drop(destruction);
            assert_eq!(backing.attempts.load(Ordering::Relaxed), 1);
            cleanup.ready.cancel();
            let expected = if fail {
                Err("EIO: pending restore failed".into())
            } else {
                Ok(())
            };
            assert_eq!(fuse_async::block_on(fs.destroy()), expected);
            assert_eq!(cleanup.attempts.load(Ordering::Relaxed), 3);
            assert_eq!(backing.attempts.load(Ordering::Relaxed), 1);
        }
    }
    struct WakeCount(std::sync::atomic::AtomicUsize);
    impl std::task::Wake for WakeCount {
        fn wake(self: Arc<Self>) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }
    #[test]
    fn restoration_waiters_resume_a_dropped_attempt_and_share_its_result() {
        for fail in [false, true] {
            let fs = Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: Arc::new(crate::MemoryVfs::new().fuse()),
                    read_only: false,
                }])
                .unwrap(),
            );
            let backing = Arc::new(PendingRestore {
                ready: crate::CancellationToken::new(),
                attempts: std::sync::atomic::AtomicUsize::new(0),
                fail,
            });
            let cleanup = Arc::new(OwnedCleanup(std::sync::atomic::AtomicUsize::new(0)));
            let lease = fs.own_restore(1, backing.clone(), Some(cleanup.clone()));
            let wakes = Arc::new(WakeCount(std::sync::atomic::AtomicUsize::new(0)));
            let waker = std::task::Waker::from(wakes.clone());
            let mut cx = std::task::Context::from_waker(&waker);
            let mut first = lease.restore();
            let mut second = lease.restore();
            assert!(first.as_mut().poll(&mut cx).is_pending());
            assert!(second.as_mut().poll(&mut cx).is_pending());
            let mut destruction = fs.destroy();
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            assert_eq!(backing.attempts.load(Ordering::Relaxed), 1);
            drop(first);
            assert!(wakes.0.load(Ordering::Relaxed) >= 2);
            assert_eq!(cleanup.0.load(Ordering::Relaxed), 0);
            assert!(second.as_mut().poll(&mut cx).is_pending());
            assert_eq!(backing.attempts.load(Ordering::Relaxed), 2);
            backing.ready.cancel();
            let result = if fail {
                Err("EIO: pending restore failed".into())
            } else {
                Ok(())
            };
            assert_eq!(
                second.as_mut().poll(&mut cx),
                std::task::Poll::Ready(result.clone())
            );
            assert_eq!(
                destruction.as_mut().poll(&mut cx),
                std::task::Poll::Ready(result.clone())
            );
            assert_eq!(fuse_async::block_on(fs.destroy()), result);
            assert_eq!(fuse_async::block_on(lease.restore()), result);
            assert_eq!(cleanup.0.load(Ordering::Relaxed), 1);
            assert_eq!(backing.attempts.load(Ordering::Relaxed), 2);
        }
    }
    #[test]
    fn dropped_destruction_preserves_handles_until_restoration_finishes() {
        use crate::vfs::fuse_runtime::{remove_fuse_path, write_fuse_file};
        let storage = crate::MemoryVfs::with_limits(crate::MemoryVfsLimits { max_total_bytes: 4, ..Default::default() }).unwrap();
        let writer = storage.fuse();
        fuse_async::block_on(write_fuse_file(&writer, b"/file", b"data", &Default::default())).unwrap();
        let fs = Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(storage.fuse()),
                read_only: false,
            }])
            .unwrap(),
        );
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let _fh = fuse_async::block_on(fs.open(
            file.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        fs.forget(file.ino, 1).unwrap();
        fuse_async::block_on(remove_fuse_path(&writer, b"/file", &Default::default())).unwrap();
        let backing = Arc::new(PendingRestore {
            ready: crate::CancellationToken::new(),
            attempts: std::sync::atomic::AtomicUsize::new(0),
            fail: false,
        });
        let _lease = fs.own_restore(1, backing.clone(), None);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        let mut first = fs.destroy();
        assert!(first.as_mut().poll(&mut cx).is_pending());
        drop(first);
        assert!(
            fuse_async::block_on(write_fuse_file(&writer, b"/new", b"data", &Default::default()))
                .unwrap_err()
                .starts_with("ENOSPC:")
        );
        backing.ready.cancel();
        fuse_async::block_on(fs.destroy()).unwrap();
        assert_eq!(backing.attempts.load(Ordering::Relaxed), 2);
        fuse_async::block_on(write_fuse_file(&writer, b"/new", b"data", &Default::default())).unwrap();
    }
}
