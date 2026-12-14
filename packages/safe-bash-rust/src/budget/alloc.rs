use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct AllocationGuard {
    allocated_bytes: Arc<AtomicUsize>,
    max_bytes: usize,
}

impl Default for AllocationGuard {
    fn default() -> Self { Self::new(usize::MAX) }
}

/// Conservatively owns an operation's admissions until all its users finish.
/// Cloned scopes share one owner; separate scopes still share the host guard.
#[derive(Debug)]
pub struct AllocationScope {
    guard: AllocationGuard,
    allocated_bytes: AtomicUsize,
    failed: AtomicBool,
}

/// A temporary admission that leaves the scope's retained allocations charged.
#[must_use]
pub struct AllocationReservation<'a> {
    scope: &'a AllocationScope,
    bytes: usize,
}

impl Drop for AllocationReservation<'_> {
    fn drop(&mut self) {
        self.scope.allocated_bytes.fetch_sub(self.bytes, Ordering::Relaxed);
        self.scope.guard.release(self.bytes);
    }
}

impl AllocationScope {
    pub fn reserve_temporary(&self, bytes: usize) -> Result<AllocationReservation<'_>, String> {
        self.reserve(bytes)?;
        Ok(AllocationReservation { scope: self, bytes })
    }

    pub fn reserve(&self, bytes: usize) -> Result<(), String> {
        if self.failed() { return Err("PDF working-memory byte limit exceeded".into()); }
        if let Err(error) = self.guard.try_reserve(bytes) {
            self.failed.store(true, Ordering::Relaxed);
            return Err(error);
        }
        self.allocated_bytes.fetch_add(bytes, Ordering::Relaxed);
        Ok(())
    }

    pub fn remaining_bytes(&self) -> usize {
        self.guard.max_bytes.saturating_sub(self.guard.current_bytes())
    }

    pub fn failed(&self) -> bool { self.failed.load(Ordering::Relaxed) }
}

impl Drop for AllocationScope {
    fn drop(&mut self) {
        self.guard.release(self.allocated_bytes.load(Ordering::Relaxed));
    }
}

impl AllocationGuard {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            allocated_bytes: Arc::new(AtomicUsize::new(0)),
            max_bytes,
        }
    }

    pub fn try_reserve(&self, bytes: usize) -> Result<(), String> {
        let mut current = self.allocated_bytes.load(Ordering::Relaxed);
        loop {
            if bytes > self.max_bytes.saturating_sub(current) {
                return Err(format!(
                    "Memory budget exceeded: requested {bytes} bytes (limit {} bytes)",
                    self.max_bytes
                ));
            }
            let next = current + bytes;
            match self.allocated_bytes.compare_exchange_weak(
                current,
                next,
                Ordering::SeqCst,
                Ordering::Relaxed,
            ) {
                Ok(_) => return Ok(()),
                Err(actual) => current = actual,
            }
        }
    }

    pub fn release(&self, bytes: usize) {
        let mut current = self.allocated_bytes.load(Ordering::Relaxed);
        loop {
            match self.allocated_bytes.compare_exchange_weak(current,
                current.saturating_sub(bytes), Ordering::SeqCst, Ordering::Relaxed) {
                Ok(_) => return,
                Err(actual) => current = actual,
            }
        }
    }

    pub fn current_bytes(&self) -> usize {
        self.allocated_bytes.load(Ordering::Relaxed)
    }

    pub fn scope(&self) -> Arc<AllocationScope> {
        Arc::new(AllocationScope { guard: self.clone(), allocated_bytes: AtomicUsize::new(0), failed: AtomicBool::new(false) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocation_guard_tracks_reservations_and_enforces_limit() {
        let guard = AllocationGuard::new(1024);
        assert_eq!(guard.current_bytes(), 0);

        guard.try_reserve(400).unwrap();
        assert_eq!(guard.current_bytes(), 400);

        guard.try_reserve(624).unwrap();
        assert_eq!(guard.current_bytes(), 1024);

        let err = guard.try_reserve(1).unwrap_err();
        assert!(err.contains("Memory budget exceeded"));
        assert_eq!(guard.current_bytes(), 1024);

        guard.release(500);
        assert_eq!(guard.current_bytes(), 524);

        guard.try_reserve(500).unwrap();
        assert_eq!(guard.current_bytes(), 1024);

        guard.release(2048);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn allocation_guard_zero_rejects_nonempty_reservations() {
        let guard = AllocationGuard::new(0);
        guard.try_reserve(0).unwrap();
        assert!(guard.try_reserve(1).is_err());
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn allocation_scopes_share_and_release_the_invocation_allowance() {
        let guard = AllocationGuard::new(32);
        let first = guard.scope();
        first.reserve(24).unwrap();
        {
            let second = guard.scope();
            second.reserve(8).unwrap();
            assert!(second.reserve(16).is_err());
            assert_eq!(guard.current_bytes(), 32);
        }
        assert_eq!(guard.current_bytes(), 24);
        drop(first);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn temporary_reservations_share_live_capacity_and_preserve_retained_allocations() {
        let guard = AllocationGuard::new(32);
        let memory = guard.scope();
        memory.reserve(8).unwrap();
        let other = guard.scope();
        other.reserve(4).unwrap();
        let first = memory.reserve_temporary(12).unwrap();
        let second = memory.reserve_temporary(8).unwrap();
        assert_eq!(guard.current_bytes(), 32);
        assert!(other.reserve_temporary(1).is_err());
        assert!(other.failed());
        drop(first);
        assert_eq!(guard.current_bytes(), 20);
        let replacement = memory.reserve_temporary(12).unwrap();
        drop(second);
        assert_eq!(guard.current_bytes(), 24);
        drop(replacement);
        assert_eq!(guard.current_bytes(), 12);
        drop(memory);
        assert_eq!(guard.current_bytes(), 4);
        drop(other);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn temporary_reservations_release_on_error_without_clearing_failure() {
        let guard = AllocationGuard::new(32);
        let memory = guard.scope();
        memory.reserve(8).unwrap();
        let result = (|| -> Result<(), String> {
            let _scratch = memory.reserve_temporary(24)?;
            memory.reserve(1)?;
            Ok(())
        })();
        assert!(result.is_err());
        assert_eq!(guard.current_bytes(), 8);
        assert!(memory.failed());
        assert!(memory.reserve_temporary(1).is_err());
        assert!(memory.reserve(1).is_err());
        drop(memory);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn allocation_guard_exact_boundary_and_saturating_release() {
        let guard = AllocationGuard::new(256);
        assert!(guard.try_reserve(256).is_ok());
        assert!(guard.try_reserve(1).is_err());
        guard.release(512);
        assert_eq!(guard.current_bytes(), 0);
    }
}
