//! Invocation-local admission for native embeddings. Refusal unwinds only the
//! current Git call, including operations whose historical API returns Option.
use std::{cell::RefCell, sync::Arc};

pub trait ExecutionLimits: Send + Sync {
    fn check(&self) -> Result<(), String>;
    fn reserve(&self, bytes: usize) -> Result<(), String>;
    fn remaining_memory(&self) -> usize;
}

thread_local! {
    static LIMITS: RefCell<Option<Arc<dyn ExecutionLimits>>> = const { RefCell::new(None) };
}

struct Aborted(String);
struct Scope(Option<Arc<dyn ExecutionLimits>>);
impl Drop for Scope {
    fn drop(&mut self) {
        LIMITS.with(|limits| limits.replace(self.0.take()));
    }
}

pub fn with_limits<T>(
    limits: Arc<dyn ExecutionLimits>,
    run: impl FnOnce() -> T,
) -> Result<T, String> {
    let _scope = Scope(LIMITS.with(|current| current.replace(Some(limits))));
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)) {
        Ok(result) => Ok(result),
        Err(payload) => match payload.downcast::<Aborted>() {
            Ok(aborted) => Err(aborted.0),
            Err(payload) => std::panic::resume_unwind(payload),
        },
    }
}

/// Stop an embedded invocation when an operation cannot safely be retried or
/// ignored by Git's convenience filesystem methods. Caught by `with_limits`.
pub fn abort(message: String) -> ! {
    std::panic::resume_unwind(Box::new(Aborted(message)))
}

pub(crate) fn reserve(bytes: usize) {
    let limits = LIMITS.with(|limits| limits.borrow().clone());
    if let Some(limits) = limits
        && let Err(message) = limits.check().and_then(|()| limits.reserve(bytes))
    {
        // Skip the process panic hook: this is an expected admission refusal.
        abort(message);
    }
}

pub(crate) fn remaining_memory() -> usize {
    LIMITS.with(|limits| {
        limits
            .borrow()
            .as_ref()
            .map_or(usize::MAX, |limits| limits.remaining_memory())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Limit(Mutex<usize>);
    impl ExecutionLimits for Limit {
        fn check(&self) -> Result<(), String> {
            let mut remaining = self.0.lock().unwrap();
            *remaining = remaining.checked_sub(1).ok_or("cancelled")?;
            Ok(())
        }
        fn reserve(&self, bytes: usize) -> Result<(), String> {
            if bytes > 1024 {
                Err("memory".into())
            } else {
                Ok(())
            }
        }
        fn remaining_memory(&self) -> usize {
            1024
        }
    }

    #[test]
    fn native_hashing_checks_cancellation_and_restores_the_invocation() {
        let data = vec![0; 256 * 1024 + 17];
        let result = with_limits(Arc::new(Limit(Mutex::new(1))), || {
            crate::utils::shasum(&data)
        });
        assert_eq!(result.unwrap_err(), "cancelled");
        for format in [crate::ObjectFormat::Sha1, crate::ObjectFormat::Sha256] {
            let result = with_limits(Arc::new(Limit(Mutex::new(1))), || {
                format.hash_object("blob", &data)
            });
            assert_eq!(result.unwrap_err(), "cancelled");
        }
        assert_eq!(
            crate::utils::shasum(b""),
            "da39a3ee5e6b4b0d3255bfef95601890afd80709"
        );
        assert_eq!(remaining_memory(), usize::MAX);
    }

    #[test]
    fn object_allocations_are_admitted_before_copying() {
        let data = vec![0; 2048];
        let result = with_limits(Arc::new(Limit(Mutex::new(10))), || {
            crate::models::GitObject::wrap("blob", &data)
        });
        assert_eq!(result.unwrap_err(), "memory");
        assert_eq!(remaining_memory(), usize::MAX);
    }
}
