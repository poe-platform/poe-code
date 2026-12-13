use std::collections::BTreeSet;
use std::sync::Mutex;

// A command can switch databases with .open, save copies, or use path aliases.
// Guard the shared filesystem session from snapshot load through the final save.
// Only active commands occupy the set; contention never waits or retries.
static ACTIVE: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

pub(super) struct Guard(u64);

pub(super) fn acquire(scope: u64) -> Option<Guard> {
    let mut active = ACTIVE.lock().unwrap_or_else(|error| error.into_inner());
    active.insert(scope).then(|| Guard(scope))
}

impl Drop for Guard {
    fn drop(&mut self) {
        ACTIVE
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.0);
    }
}
