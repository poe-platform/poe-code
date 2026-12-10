use super::MemoryVfsLimits;
use std::sync::{Arc, Mutex};

/// One backing store owns this ledger, including buffers detached from its
/// current namespace and private publication input.
#[derive(Debug)]
pub(super) struct MemoryLedger {
    used: Mutex<(usize, usize)>,
    maximum: usize,
    maximum_units: usize,
}

impl MemoryLedger {
    pub(super) fn new(maximum: usize, maximum_units: usize) -> Arc<Self> {
        Arc::new(Self {
            used: Mutex::new((0, 0)),
            maximum,
            maximum_units,
        })
    }

    fn checked_usage(&self, minimum: usize, units: usize) -> Result<std::sync::MutexGuard<'_, (usize, usize)>, String> {
        let used = self.used.lock().map_err(|_| "EIO: memory ledger poisoned")?;
        if minimum > self.maximum - used.0 || units > self.maximum_units - used.1 {
            return Err("ENOSPC: retained memory or metadata limit exceeded".into());
        }
        Ok(used)
    }

    pub(super) fn admit(&self, minimum: usize, units: usize) -> Result<(), String> {
        drop(self.checked_usage(minimum, units)?);
        Ok(())
    }

    pub(super) fn reserve(
        self: &Arc<Self>,
        minimum: usize,
        preferred: usize,
        units: usize,
    ) -> Result<Reservation, String> {
        let mut used = self.checked_usage(minimum, units)?;
        let available = self.maximum - used.0;
        let bytes = preferred.min(available).max(minimum);
        used.0 += bytes;
        used.1 += units;
        Ok(Reservation {
            ledger: self.clone(),
            bytes,
            units,
        })
    }
}

#[derive(Debug)]
pub(super) struct Reservation {
    ledger: Arc<MemoryLedger>,
    bytes: usize,
    units: usize,
}

impl Reservation {
    pub(super) fn resize(&mut self, bytes: usize) -> Result<(), String> {
        if bytes > self.bytes {
            let mut extra = self
                .ledger
                .reserve(bytes - self.bytes, bytes - self.bytes, 0)?;
            extra.bytes = 0;
        } else {
            self.ledger
                .used
                .lock()
                .map_err(|_| "EIO: memory ledger poisoned")?
                .0 -= self.bytes - bytes;
        }
        self.bytes = bytes;
        Ok(())
    }

    pub(super) fn merge(&mut self, mut extra: Self) {
        debug_assert!(Arc::ptr_eq(&self.ledger, &extra.ledger));
        self.bytes += extra.bytes;
        self.units += extra.units;
        extra.units = 0;
        extra.bytes = 0;
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut used = self.ledger.used.lock().unwrap();
        used.0 -= self.bytes;
        used.1 -= self.units;
    }
}

/// Allocation ownership returns its capacity exactly once, independently of
/// inode lifetime. A stream and its inode share the surrounding Arc.
#[derive(Debug)]
pub(super) struct Allocation {
    data: Vec<u8>,
    reservation: Reservation,
}

impl Allocation {
    pub(super) fn empty(ledger: Arc<MemoryLedger>) -> Self {
        Self {
            data: Vec::new(),
            reservation: Reservation {
                ledger,
                bytes: 0,
                units: 0,
            },
        }
    }

    fn allocate(ledger: &Arc<MemoryLedger>, size: usize, preferred: usize) -> Result<Self, String> {
        let reservation = ledger.reserve(size, preferred, 0)?;
        let mut data = Vec::new();
        data.try_reserve_exact(reservation.bytes)
            .map_err(|_| "ENOSPC: insufficient memory")?;
        data.resize(size, 0);
        Ok(Self { data, reservation })
    }

    pub(super) fn copy(
        ledger: &Arc<MemoryLedger>,
        bytes: &[u8],
        size: usize,
    ) -> Result<Self, String> {
        let mut allocation = Self::allocate(ledger, size, size)?;
        let length = bytes.len().min(size);
        allocation.data[..length].copy_from_slice(&bytes[..length]);
        Ok(allocation)
    }

    pub(super) fn admit_growth(self: &Arc<Self>, size: usize) -> Result<(), String> {
        if size > self.data.capacity() || Arc::strong_count(self) != 1 || Arc::weak_count(self) != 0 {
            // A replacement must fit while the old allocation remains charged.
            self.reservation.ledger.admit(size, 0)?;
        }
        Ok(())
    }

    pub(super) fn detached(&self, size: usize) -> Result<Self, String> {
        Self::copy(&self.reservation.ledger, &self.data, size)
    }

    pub(super) fn resize(
        &mut self,
        size: usize,
        limits: &MemoryVfsLimits,
        logical_bytes: usize,
    ) -> Result<(), String> {
        if size > self.data.capacity() {
            let available = self.reservation.ledger.maximum
                - self
                    .reservation
                    .ledger
                    .used
                    .lock()
                    .map_err(|_| "EIO: memory ledger poisoned")?
                    .0;
            let first_block = self.data.is_empty() && (8192..=65536).contains(&size);
            let unlimited = limits.max_total_bytes == usize::MAX
                && limits.max_file_bytes == usize::MAX
                && self.reservation.ledger.maximum == usize::MAX;
            let preferred = if first_block && unlimited {
                if size <= 16384 { 16384 } else { 65536 }
            } else if first_block
                && limits.max_file_bytes >= 65536
                && available >= 65536
                && limits.max_total_bytes.saturating_sub(logical_bytes) >= 65536
            {
                65536
            } else {
                size.max(self.data.len().saturating_mul(2)).max(64)
            }
            .min(limits.max_file_bytes);
            // The old allocation remains charged until the replacement is ready.
            let mut replacement = Self::allocate(&self.reservation.ledger, size, preferred)?;
            replacement.data[..self.data.len()].copy_from_slice(&self.data);
            *self = replacement;
        } else {
            self.data.resize(size, 0);
        }
        Ok(())
    }

    pub(super) fn take(&mut self) -> Self {
        let empty = Self::empty(self.reservation.ledger.clone());
        std::mem::replace(self, empty)
    }

    pub(super) fn as_slice(&self) -> &[u8] {
        &self.data
    }
}

impl std::ops::Deref for Allocation {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.data
    }
}
impl std::ops::DerefMut for Allocation {
    fn deref_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_peak_and_failure_keep_the_old_allocation_charged() {
        let ledger = MemoryLedger::new(6, usize::MAX);
        let mut data = Allocation::copy(&ledger, b"abc", 3).unwrap();
        assert!(
            data.resize(
                4,
                &MemoryVfsLimits {
                    max_file_bytes: 4,
                    ..Default::default()
                },
                3
            )
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        assert_eq!(data.as_slice(), b"abc");
        assert_eq!(ledger.used.lock().unwrap().0, 3);
        drop(data);
        let data = Allocation::copy(&ledger, b"abcdef", 6).unwrap();
        assert_eq!(data.len(), 6);
    }

    #[test]
    fn growth_clamps_slack_and_returns_capacity_after_the_last_owner() {
        let ledger = MemoryLedger::new(100, usize::MAX);
        let mut data = Allocation::empty(ledger.clone());
        data.resize(
            1,
            &MemoryVfsLimits {
                max_file_bytes: 100,
                ..Default::default()
            },
            0,
        )
        .unwrap();
        assert_eq!(ledger.used.lock().unwrap().0, 64);
        data.resize(
            64,
            &MemoryVfsLimits {
                max_file_bytes: 100,
                ..Default::default()
            },
            0,
        )
        .unwrap();
        assert_eq!(ledger.used.lock().unwrap().0, 64);
        assert!(
            data.resize(
                65,
                &MemoryVfsLimits {
                    max_file_bytes: 100,
                    ..Default::default()
                },
                0
            )
            .is_err()
        );
        let data = Arc::new(data);
        let held = data.clone();
        drop(data);
        assert_eq!(ledger.used.lock().unwrap().0, 64);
        drop(held);
        assert_eq!(ledger.used.lock().unwrap().0, 0);
    }
}
