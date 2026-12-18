//! Scoped, single-threaded background execution. Jobs share descriptor objects,
//! but never execute Rust code simultaneously.

#[cfg(not(target_arch = "wasm32"))]
mod platform {
    use corosensei::{Coroutine, Yielder};
    use std::cell::{Cell, RefCell};
    use std::rc::{Rc, Weak};

    type Runner = RefCell<Coroutine<(), (), ()>>;
    thread_local! {
        static JOBS: RefCell<Vec<Weak<Runner>>> = const { RefCell::new(Vec::new()) };
        static CURRENT: Cell<*const Yielder<(), ()>> = const { Cell::new(std::ptr::null()) };
    }

    pub struct Task(Rc<Runner>);
    impl Task {
        pub fn new(run: impl FnOnce() + 'static) -> Result<Self, String> {
            let stack = corosensei::stack::DefaultStack::new(super::STACK_BYTES)
                .map_err(|error| error.to_string())?;
            let run = Box::new(run);
            let coroutine = Coroutine::with_stack(stack, move |yielder, ()| {
                CURRENT.set(yielder);
                crate::commands::with_execution_clock(run);
            });
            let task = Rc::new(RefCell::new(coroutine));
            JOBS.with_borrow_mut(|jobs| {
                jobs.retain(|job| job.strong_count() != 0);
                jobs.push(Rc::downgrade(&task));
            });
            Ok(Self(task))
        }
        pub fn done(&self) -> bool {
            self.0.borrow().done()
        }
        pub fn wait(&self) {
            while !self.done() {
                yield_now();
            }
        }
    }
    impl Drop for Task {
        fn drop(&mut self) {
            // Coroutine drop unwinds its own stack, including nested jobs.
            let previous = CURRENT.replace(std::ptr::null());
            if let Ok(mut coroutine) = self.0.try_borrow_mut() {
                coroutine.force_unwind();
            }
            CURRENT.set(previous);
        }
    }

    pub fn yield_now() {
        if std::thread::panicking() {
            return;
        }
        let current = CURRENT.get();
        if !current.is_null() {
            let _clock = crate::commands::suspend_execution_clock();
            unsafe { (&*current).suspend(()) };
            CURRENT.set(current);
        } else {
            let jobs = JOBS.with_borrow(|jobs| jobs.clone());
            for job in jobs.into_iter().filter_map(|job| job.upgrade()) {
                if let Ok(mut coroutine) = job.try_borrow_mut()
                    && !coroutine.done()
                {
                    struct Restore(*const Yielder<(), ()>);
                    impl Drop for Restore {
                        fn drop(&mut self) {
                            CURRENT.set(self.0);
                        }
                    }
                    let _restore = Restore(CURRENT.get());
                    coroutine.resume(());
                }
            }
        }
    }
    pub fn active() -> bool {
        JOBS.with_borrow(|jobs| jobs.iter().any(|job| job.strong_count() != 0))
    }
}

#[cfg(target_arch = "wasm32")]
mod platform {
    use std::cell::{Cell, RefCell};
    use std::task::{Poll, Waker};
    #[link(wasm_import_module = "safe_bash_host")]
    unsafe extern "C" {
        fn start_background(task: u32) -> i32;
        fn yield_background(a: u32, b: u32, c: u32) -> i32;
    }
    thread_local! { static ACTIVE: Cell<usize> = const { Cell::new(0) }; }
    struct Runner {
        run: RefCell<Option<Box<dyn FnOnce()>>>,
        done: Cell<bool>,
        waker: RefCell<Option<Waker>>,
    }
    pub struct Task(Box<Runner>);
    impl Task {
        pub fn new(run: impl FnOnce() + 'static) -> Result<Self, String> {
            let runner = Box::new(Runner {
                run: RefCell::new(Some(Box::new(run))),
                done: Cell::new(false),
                waker: RefCell::new(None),
            });
            if unsafe { start_background(std::ptr::from_ref(runner.as_ref()) as u32) } != 0 {
                return Err("Background execution requires WebAssembly Promise Integration".into());
            }
            ACTIVE.set(ACTIVE.get() + 1);
            Ok(Self(runner))
        }
        pub fn done(&self) -> bool {
            self.0.done.get()
        }
        pub fn wait(&self) {
            crate::vfs::fuse_runtime::run_fuse_future(std::future::poll_fn(|cx| {
                if self.done() {
                    Poll::Ready(())
                } else {
                    *self.0.waker.borrow_mut() = Some(cx.waker().clone());
                    Poll::Pending
                }
            }));
        }
    }
    impl Drop for Task {
        fn drop(&mut self) {
            self.wait();
            ACTIVE.set(ACTIVE.get() - 1);
        }
    }
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn safe_bash_background_run(task: u32) {
        // Only the owning Task frees this box, after this export has completed.
        let runner = unsafe { &*(task as *const Runner) };
        let run = runner.run.borrow_mut().take().unwrap();
        crate::commands::with_execution_clock(run);
        runner.done.set(true);
        if let Some(waker) = runner.waker.borrow_mut().take() {
            waker.wake();
        }
    }
    pub fn yield_now() {
        if active() {
            let _clock = crate::commands::suspend_execution_clock();
            unsafe { yield_background(0, 0, 0) };
        }
    }
    pub fn active() -> bool {
        ACTIVE.get() != 0
    }
}

pub(crate) const STACK_BYTES: usize = 2 * 1024 * 1024;

#[cfg(not(target_arch = "wasm32"))]
pub(crate) use platform::active;
pub(crate) use platform::{Task, yield_now};

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn sleep(ms: u64, token: &crate::CancellationToken) -> bool {
    use std::future::Future;
    use std::sync::Arc;
    use std::task::{Context, Wake, Waker};
    use std::time::{Duration, Instant};
    struct WakeThread(std::thread::Thread);
    impl Wake for WakeThread {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(WakeThread(std::thread::current())));
    let mut cancelled = std::pin::pin!(token.cancelled());
    let deadline = Instant::now() + Duration::from_millis(ms);
    loop {
        if cancelled
            .as_mut()
            .poll(&mut Context::from_waker(&waker))
            .is_ready()
        {
            return false;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return true;
        }
        if active() {
            yield_now();
            std::thread::park_timeout(remaining.min(Duration::from_millis(1)));
        } else {
            std::thread::park_timeout(remaining);
        }
    }
}
