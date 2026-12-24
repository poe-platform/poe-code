use std::future::Future;
use std::pin::pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};

#[cfg(not(target_arch = "wasm32"))]
struct Waiter(std::thread::Thread);

#[cfg(not(target_arch = "wasm32"))]
impl Waiter {
    fn new() -> Self {
        Self(std::thread::current())
    }

    fn wait(&self) {
        if crate::background::active() {
            crate::background::yield_now();
            std::thread::yield_now();
        } else {
            std::thread::park();
        }
    }

    fn notify(&self) {
        self.0.unpark();
    }
}

#[cfg(target_arch = "wasm32")]
struct Waiter(std::sync::atomic::AtomicBool);

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "safe_bash_host")]
unsafe extern "C" {
    fn wait_fuse(waiter: u32, reserved: u32, context: u32) -> i32;
    fn wake_fuse(waiter: u32);
}

#[cfg(target_arch = "wasm32")]
impl Waiter {
    fn new() -> Self {
        Self(std::sync::atomic::AtomicBool::new(false))
    }

    fn wait(&self) {
        // A synchronous wake during poll does not require a JS suspension.
        if !self.0.swap(false, std::sync::atomic::Ordering::AcqRel) {
            // JS registers this waiter before suspending the single-threaded
            // Wasm stack. It removes the registration before resuming it.
            unsafe { wait_fuse(std::ptr::from_ref(self) as u32, 0, 0) };
            self.0.store(false, std::sync::atomic::Ordering::Release);
        }
    }

    fn notify(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
        // The import just signals an existing waiter. A late wake after the
        // future completed cannot leave an orphan registration in the host.
        unsafe { wake_fuse(std::ptr::from_ref(self) as u32) };
    }
}

impl Wake for Waiter {
    fn wake(self: Arc<Self>) {
        self.notify();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.notify();
    }
}

/// Drive provider futures at the synchronous shell and Wasm export boundaries.
pub fn run_fuse_future<F: Future>(future: F) -> F::Output {
    let waiter = Arc::new(Waiter::new());
    let waker = Waker::from(waiter.clone());
    let mut cx = Context::from_waker(&waker);
    let mut future = pin!(future);
    loop {
        match future.as_mut().poll(&mut cx) {
            Poll::Ready(value) => return value,
            Poll::Pending => waiter.wait(),
        }
    }
}

/// Drive a host future with a native wall-clock deadline, even if it never wakes.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn run_fuse_future_until<F: Future>(
    future: F,
    deadline: std::time::Instant,
) -> Option<F::Output> {
    let waiter = Arc::new(Waiter::new());
    let waker = Waker::from(waiter.clone());
    let mut cx = Context::from_waker(&waker);
    let mut future = pin!(future);
    loop {
        if std::time::Instant::now() >= deadline { return None; }
        if let Poll::Ready(value) = future.as_mut().poll(&mut cx) {
            return (std::time::Instant::now() < deadline).then_some(value);
        }
        if crate::background::active() {
            crate::background::yield_now();
            std::thread::yield_now();
        } else {
            std::thread::park_timeout(deadline.saturating_duration_since(std::time::Instant::now()));
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn wake_during_poll_and_wake_from_another_thread_both_resume_the_operation() {
        let mut polls = 0;
        let result = run_fuse_future(std::future::poll_fn(|cx| {
            polls += 1;
            match polls {
                1 => cx.waker().wake_by_ref(),
                2 => {
                    let waker = cx.waker().clone();
                    std::thread::spawn(move || waker.wake());
                }
                3 => return Poll::Ready("complete"),
                _ => unreachable!(),
            }
            Poll::Pending
        }));
        assert_eq!(result, "complete");
    }
}
