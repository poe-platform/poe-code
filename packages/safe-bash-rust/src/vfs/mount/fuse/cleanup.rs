use super::*;

struct Attempt<'a> {
    fs: &'a MountFuse,
    lease: Arc<dyn FuseTreeCleanup>,
    settled: bool,
}
impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        // Normal cancellation leaves the lease registered for destruction.
        // A panicking callback is terminal and must not be retried forever.
        if self.settled || std::thread::panicking() {
            let mut state = self.fs.state.lock().unwrap_or_else(|p| p.into_inner());
            state
                .failed_cleanups
                .retain(|lease| !Arc::ptr_eq(lease, &self.lease));
            if std::thread::panicking() {
                state
                    .cleanup_failure
                    .get_or_insert_with(|| error("EIO", "mount cleanup interrupted"));
            }
        }
    }
}

impl MountFuse {
    pub(super) fn remove_failed_cleanup(
        &self,
        lease: Arc<dyn FuseTreeCleanup>,
    ) -> impl std::future::Future<Output = ()> + '_ {
        {
            let mut state = self.state.lock().unwrap();
            if !state
                .failed_cleanups
                .iter()
                .any(|owned| Arc::ptr_eq(owned, &lease))
            {
                state.failed_cleanups.push(lease.clone());
            }
        }
        // Register on the call, before the caller releases acquired handles.
        // A panic in those synchronous callbacks must leave cleanup owned.
        async move {
            let mut attempt = Attempt {
                fs: self,
                lease,
                settled: false,
            };
            self.record_cleanup(attempt.lease.remove(&Default::default()).await);
            attempt.settled = true;
        }
    }
}
