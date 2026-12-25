pub mod alloc;

pub use alloc::AllocationGuard;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(not(target_arch = "wasm32"))]
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellLimits {
    pub max_loop_iterations: usize,
    pub max_commands: usize,
    pub max_background_jobs: usize,
    pub max_output_bytes: usize,
    pub max_filesystem_operations: usize,
    pub max_pipeline_stages: usize,
    pub max_pipeline_bytes: usize,
    pub max_substitution_depth: usize,
    pub max_function_depth: usize,
    pub max_expansion_fields: usize,
    pub max_expansion_bytes: usize,
    /// Maximum recursive glob segments and path candidates per execution.
    pub max_globstar_states: usize,
    /// Maximum directory depth consumed by globstars in one pathname expansion.
    pub max_globstar_depth: usize,
    pub max_globstar_entries: usize,
    pub max_memory_bytes: usize,
    pub max_redirects: usize,
    pub max_pathname_components: usize,
    /// Maximum path-processing bytes and probes per cd lookup.
    pub max_cd_work: usize,
    /// Maximum candidate directory probes per cd invocation.
    pub max_cd_probes: usize,
    /// Maximum UTF-8 bytes in a cd target before directory lookup.
    pub max_cd_path_bytes: usize,
    /// Maximum components in a nonempty CDPATH before directory lookup.
    pub max_cd_path_components: usize,
    /// Maximum UTF-8 bytes in a directory lookup diagnostic, excluding shell framing.
    pub max_directory_diagnostic_bytes: usize,
    /// Maximum UTF-8 path bytes retained in the directory stack, excluding cwd.
    pub max_directory_stack_bytes: usize,
    /// Maximum saved directories, excluding the current working directory.
    pub max_directory_stack_entries: usize,
    /// Maximum UTF-8 bytes per dirs, pushd, or popd display.
    pub max_directory_stack_output_bytes: usize,
    pub max_input_bytes: usize,
    pub max_parse_units: usize,
    /// Maximum nested shell commands admitted by the parser.
    pub max_syntax_depth: usize,
    /// Maximum parser tokens per PDF reader, including nested objects and object streams.
    pub max_pdf_parser_tokens: usize,
    pub max_source_bytes: usize,
}

impl ShellLimits {
    pub fn limit_error(name: &str, maximum: usize) -> String {
        format!("Execution aborted: Shell limit exceeded: {name} ({maximum})")
    }

    pub(crate) fn check_path(&self, path: &str) -> Result<(), String> {
        if path.len() > self.max_pathname_components
            && path
                .split('/')
                .filter(|s| !s.is_empty())
                .nth(self.max_pathname_components)
                .is_some()
        {
            return Err(format!("ENAMETOOLONG: name too long, resolve '{path}'"));
        }
        Ok(())
    }
}

impl Default for ShellLimits {
    fn default() -> Self {
        Self {
            max_loop_iterations: 100_000,
            max_commands: 25_000,
            max_background_jobs: usize::MAX,
            max_output_bytes: 16 * 1024 * 1024,
            max_filesystem_operations: 100_000,
            max_pipeline_stages: 64,
            max_pipeline_bytes: usize::MAX,
            max_substitution_depth: 32,
            max_function_depth: 64,
            max_expansion_fields: 50_000,
            max_expansion_bytes: 8 * 1024 * 1024,
            max_globstar_states: usize::MAX,
            max_globstar_depth: usize::MAX,
            max_globstar_entries: usize::MAX,
            max_memory_bytes: 64 * 1024 * 1024,
            max_redirects: 64,
            max_pathname_components: 256,
            max_cd_work: usize::MAX,
            max_cd_probes: usize::MAX,
            max_cd_path_bytes: usize::MAX,
            max_cd_path_components: usize::MAX,
            max_directory_diagnostic_bytes: usize::MAX,
            max_directory_stack_bytes: usize::MAX,
            max_directory_stack_entries: usize::MAX,
            max_directory_stack_output_bytes: usize::MAX,
            max_input_bytes: 16 * 1024 * 1024,
            max_parse_units: 100_000,
            max_syntax_depth: usize::MAX,
            max_pdf_parser_tokens: 1_000_000,
            max_source_bytes: 16 * 1024 * 1024,
        }
    }
}

#[derive(Default)]
struct CancellationState {
    cancelled: AtomicBool,
    sources: Vec<Arc<CancellationState>>,
    waiters: Mutex<Vec<std::sync::Weak<Mutex<Option<std::task::Waker>>>>>,
}

#[derive(Clone, Default)]
pub struct CancellationToken {
    state: Arc<CancellationState>,
}

impl CancellationToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// A live view of every source, including cancellation during a provider poll.
    /// Keep the sources flat so nested filesystem views need no recursive checks.
    pub(crate) fn linked<'a>(tokens: impl IntoIterator<Item = &'a Self>) -> Self {
        let mut sources = Vec::new();
        for token in tokens {
            sources.push(token.state.clone());
            sources.extend(token.state.sources.iter().cloned());
        }
        Self {
            state: Arc::new(CancellationState {
                sources,
                ..Default::default()
            }),
        }
    }

    pub fn cancel(&self) {
        self.state.cancelled.store(true, Ordering::SeqCst);
        let waiters = std::mem::take(&mut *self.state.waiters.lock().unwrap());
        for waiter in waiters.into_iter().filter_map(|waiter| waiter.upgrade()) {
            let waker = waiter.lock().unwrap().take();
            if let Some(waker) = waker {
                waker.wake();
            }
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.state.cancelled.load(Ordering::Acquire)
            || self
                .state
                .sources
                .iter()
                .any(|source| source.cancelled.load(Ordering::Acquire))
    }

    /// A pending operation can subscribe without polling or a timer. Dropping
    /// the future retires its waker; cancellation never calls it under a lock.
    pub fn cancelled(&self) -> impl std::future::Future<Output = ()> + Send + use<> {
        let token = self.clone();
        let waiter = Arc::new(Mutex::new(None::<std::task::Waker>));
        for state in std::iter::once(&token.state).chain(&token.state.sources) {
            let mut waiters = state.waiters.lock().unwrap();
            waiters.retain(|waiter| waiter.strong_count() != 0);
            waiters.push(Arc::downgrade(&waiter));
        }
        std::future::poll_fn(move |cx| {
            *waiter.lock().unwrap() = Some(cx.waker().clone());
            if token.is_cancelled() {
                std::task::Poll::Ready(())
            } else {
                std::task::Poll::Pending
            }
        })
    }
}

pub(crate) type SleepWait = Arc<dyn Fn(u64, &CancellationToken) -> bool + Send + Sync>;
pub(crate) type FilesystemAdmission = Arc<dyn Fn(usize) -> Result<(), String> + Send + Sync>;

#[derive(Clone)]
pub struct ExecutionBudget {
    pub(crate) sleep_wait: Option<SleepWait>,
    pub(crate) background_enabled: bool,
    pub limits: ShellLimits,
    pub cancel_token: CancellationToken,
    pub alloc_guard: AllocationGuard,
    loop_iterations: Arc<AtomicUsize>,
    commands: Arc<AtomicUsize>,
    background_jobs: Arc<AtomicUsize>,
    output_bytes: Arc<AtomicUsize>,
    pipeline_bytes: Arc<AtomicUsize>,
    globstar_states: Arc<AtomicUsize>,
    globstar_entries: Arc<AtomicUsize>,
    source_bytes: Arc<AtomicUsize>,
    fs_ops: Arc<AtomicUsize>,
    recursion_depth: Arc<AtomicUsize>,
    substitution_depth: Arc<AtomicUsize>,
    exceeded_error: Arc<Mutex<Option<String>>>,
    #[cfg(not(target_arch = "wasm32"))]
    deadline: Option<Instant>,
}

impl Default for ExecutionBudget {
    fn default() -> Self {
        Self::new(ShellLimits::default(), None)
    }
}

impl ExecutionBudget {
    pub fn new(limits: ShellLimits, timeout_ms: Option<u64>) -> Self {
        Self::with_token(limits, timeout_ms, CancellationToken::new())
    }

    pub(crate) fn with_token(limits: ShellLimits, timeout_ms: Option<u64>, cancel_token: CancellationToken) -> Self {
        let max_mem = limits.max_memory_bytes;
        #[cfg(not(target_arch = "wasm32"))]
        let deadline = timeout_ms.map(|ms| Instant::now() + Duration::from_millis(ms));
        #[cfg(target_arch = "wasm32")]
        let _ = timeout_ms;
        Self {
            limits,
            sleep_wait: None,
            background_enabled: !cfg!(target_arch = "wasm32"),
            cancel_token,
            alloc_guard: AllocationGuard::new(max_mem),
            loop_iterations: Arc::new(AtomicUsize::new(0)),
            commands: Arc::new(AtomicUsize::new(0)),
            background_jobs: Arc::new(AtomicUsize::new(0)),
            output_bytes: Arc::new(AtomicUsize::new(0)),
            pipeline_bytes: Arc::new(AtomicUsize::new(0)),
            globstar_states: Arc::new(AtomicUsize::new(0)),
            globstar_entries: Arc::new(AtomicUsize::new(0)),
            source_bytes: Arc::new(AtomicUsize::new(0)),
            fs_ops: Arc::new(AtomicUsize::new(0)),
            recursion_depth: Arc::new(AtomicUsize::new(0)),
            substitution_depth: Arc::new(AtomicUsize::new(0)),
            exceeded_error: Arc::new(Mutex::new(None)),
            #[cfg(not(target_arch = "wasm32"))]
            deadline,
        }
    }

    pub fn record_exceeded(&self, msg: String) -> String {
        if let Ok(mut guard) = self.exceeded_error.lock()
            && guard.is_none()
        {
            *guard = Some(msg.clone());
        }
        msg
    }

    pub fn check_exceeded(&self) -> Result<(), String> {
        if let Ok(guard) = self.exceeded_error.lock()
            && let Some(msg) = guard.as_ref()
        {
            return Err(msg.clone());
        }
        Ok(())
    }

    pub fn check_cancelled(&self) -> Result<(), String> {
        self.check_exceeded()?;
        if self.cancel_token.is_cancelled() {
            return Err("Execution aborted: cancelled".to_string());
        }
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(deadline) = self.deadline
            && Instant::now() >= deadline
        {
            return Err("Command timed out".to_string());
        }
        Ok(())
    }

    pub(crate) fn remaining_timeout_ms(&self) -> Option<u64> {
        #[cfg(not(target_arch = "wasm32"))]
        return self.deadline.map(|deadline| {
            deadline
                .saturating_duration_since(Instant::now())
                .as_nanos().div_ceil(1_000_000)
                .clamp(1, u64::MAX as u128) as u64
        });
        #[cfg(target_arch = "wasm32")]
        None
    }

    pub fn tick_loop(&self) -> Result<(), String> {
        if self.background_enabled { crate::background::yield_now(); }
        self.check_cancelled()?;
        let prev = self.loop_iterations.fetch_add(1, Ordering::Relaxed);
        if prev + 1 > self.limits.max_loop_iterations {
            return Err(self.record_exceeded(format!(
                "Execution aborted: Shell limit exceeded: maxLoopIterations ({})",
                self.limits.max_loop_iterations
            )));
        }
        Ok(())
    }

    pub fn tick_iteration(&self) -> Result<(), String> {
        self.tick_loop()
    }

    pub fn enter_recursion(&self) -> Result<(), String> {
        self.check_cancelled()?;
        let prev = self.recursion_depth.fetch_add(1, Ordering::Relaxed);
        if prev + 1 > self.limits.max_function_depth {
            self.recursion_depth.fetch_sub(1, Ordering::Relaxed);
            return Err(self.record_exceeded(format!(
                "Execution aborted: Shell limit exceeded: maxFunctionDepth ({})",
                self.limits.max_function_depth
            )));
        }
        Ok(())
    }

    pub fn leave_recursion(&self) {
        let _ = self.recursion_depth.fetch_sub(1, Ordering::Relaxed);
    }

    pub fn enter_substitution(&self) -> Result<(), String> {
        self.check_cancelled()?;
        let prev = self.substitution_depth.fetch_add(1, Ordering::Relaxed);
        if prev + 1 > self.limits.max_substitution_depth {
            self.substitution_depth.fetch_sub(1, Ordering::Relaxed);
            return Err(self.record_exceeded(format!(
                "Execution aborted: Shell limit exceeded: maxSubstitutionDepth ({})",
                self.limits.max_substitution_depth
            )));
        }
        Ok(())
    }

    pub fn leave_substitution(&self) {
        let _ = self.substitution_depth.fetch_sub(1, Ordering::Relaxed);
    }

    pub fn record_stdout(&self, bytes: usize) -> Result<(), String> {
        self.add_output_bytes(bytes)
    }

    pub fn record_stderr(&self, bytes: usize) -> Result<(), String> {
        self.add_output_bytes(bytes)
    }

    pub fn tick_command(&self) -> Result<(), String> {
        if self.background_enabled { crate::background::yield_now(); }
        self.check_cancelled()?;
        let prev = self.commands.fetch_add(1, Ordering::Relaxed);
        if prev + 1 > self.limits.max_commands {
            return Err(self.record_exceeded(format!(
                "Execution aborted: Shell limit exceeded: maxCommands ({})",
                self.limits.max_commands
            )));
        }
        Ok(())
    }

    pub(crate) fn reserve_background_job(&self) -> Result<BackgroundJobGuard, String> {
        self.check_cancelled()?;
        self.background_jobs
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < self.limits.max_background_jobs).then(|| count + 1)
            })
            .map_err(|_| self.record_exceeded(ShellLimits::limit_error(
                "maxBackgroundJobs",
                self.limits.max_background_jobs,
            )))?;
        Ok(BackgroundJobGuard(self.background_jobs.clone()))
    }

    pub fn remaining_output_bytes(&self) -> usize {
        self.limits
            .max_output_bytes
            .saturating_sub(self.output_bytes.load(Ordering::Relaxed))
    }

    pub(crate) fn refund_file_output(&self, bytes: usize) {
        self.output_bytes.fetch_sub(bytes, Ordering::Relaxed);
    }

    pub fn add_output_bytes(&self, bytes: usize) -> Result<(), String> {
        if bytes == 0 {
            return Ok(());
        }
        let prev = self.output_bytes.fetch_add(bytes, Ordering::Relaxed);
        if prev.saturating_add(bytes) > self.limits.max_output_bytes {
            return Err(self.record_exceeded(ShellLimits::limit_error(
                "maxOutputBytes",
                self.limits.max_output_bytes,
            )));
        }
        Ok(())
    }

    pub(crate) fn add_pipeline_bytes(&self, bytes: usize) -> Result<(), String> {
        self.check_cancelled()?;
        if bytes == 0 || self.limits.max_pipeline_bytes == usize::MAX {
            return Ok(());
        }
        self.pipeline_bytes
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |previous| {
                previous.checked_add(bytes).filter(|&total| total <= self.limits.max_pipeline_bytes)
            })
            .map(|_| ())
            .map_err(|_| self.record_exceeded(ShellLimits::limit_error(
                "maxPipelineBytes",
                self.limits.max_pipeline_bytes,
            )))
    }

    pub(crate) fn remaining_globstar_entries(&self) -> usize {
        self.limits.max_globstar_entries
            .saturating_sub(self.globstar_entries.load(Ordering::Relaxed))
    }

    pub(crate) fn add_globstar_entries(&self, count: usize) -> Result<(), String> {
        self.globstar_entries
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |previous| {
                previous.checked_add(count).filter(|&total| total <= self.limits.max_globstar_entries)
            })
            .map(|_| ())
            .map_err(|_| self.record_exceeded("EFBIG: directory limit exceeded".into()))
    }

    pub(crate) fn tick_globstar_state(&self) -> Result<(), String> {
        self.check_cancelled()?;
        self.globstar_states
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < self.limits.max_globstar_states).then(|| count + 1)
            })
            .map(|_| ())
            .map_err(|_| self.record_exceeded(ShellLimits::limit_error(
                "maxGlobstarStates",
                self.limits.max_globstar_states,
            )))
    }

    pub fn add_source_bytes(&self, bytes: usize) -> Result<(), String> {
        self.check_cancelled()?;
        let prev = self.source_bytes.fetch_add(bytes, Ordering::Relaxed);
        if prev.saturating_add(bytes) > self.limits.max_source_bytes {
            return Err(self.record_exceeded(format!(
                "Execution aborted: Shell limit exceeded: maxSourceBytes ({})",
                self.limits.max_source_bytes
            )));
        }
        Ok(())
    }

    /// Admit one logical pathname operation and limit expanded symlinks to the
    /// same component budget as the caller's initial spelling.
    pub fn fuse_path_options(&self, path: &str) -> Result<crate::vfs::fuse_runtime::ResolveFusePathOptions<'_>, String> {
        use crate::vfs::fuse::{FuseOptions, FusePathLimits};
        use crate::vfs::fuse_runtime::ResolveFusePathOptions;

        self.check_cancelled()?;
        self.tick_fs_op()?;
        self.limits.check_path(path)?;
        Ok(ResolveFusePathOptions {
            operation: FuseOptions { cancel: Some(&self.cancel_token), ..Default::default() },
            path_limits: Some(FusePathLimits {
                max_path_components: self.limits.max_pathname_components,
                max_path_bytes: usize::MAX,
                max_symlinks: usize::MAX,
            }),
            ..Default::default()
        })
    }

    pub fn tick_fs_op(&self) -> Result<(), String> {
        self.charge_fs_ops(1)
    }

    pub(crate) fn remaining_fs_ops(&self) -> usize {
        self.limits
            .max_filesystem_operations
            .saturating_sub(self.fs_ops.load(Ordering::Relaxed))
    }

    pub(crate) fn charge_fs_ops(&self, count: usize) -> Result<(), String> {
        charge_filesystem_operations(&self.fs_ops, &self.exceeded_error, self.limits.max_filesystem_operations, count)
    }

    pub(crate) fn filesystem_admission(&self) -> FilesystemAdmission {
        let fs_ops = self.fs_ops.clone();
        let exceeded_error = self.exceeded_error.clone();
        let maximum = self.limits.max_filesystem_operations;
        let cancel_token = self.cancel_token.clone();
        #[cfg(not(target_arch = "wasm32"))]
        let deadline = self.deadline;
        Arc::new(move |count| {
            if let Ok(guard) = exceeded_error.lock()
                && let Some(message) = guard.as_ref()
            {
                return Err(message.clone());
            }
            if cancel_token.is_cancelled() {
                return Err("Execution aborted: cancelled".into());
            }
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(deadline) = deadline
                && Instant::now() >= deadline
            {
                return Err("Command timed out".into());
            }
            charge_filesystem_operations(&fs_ops, &exceeded_error, maximum, count)
        })
    }
}

pub(crate) struct BackgroundJobGuard(Arc<AtomicUsize>);

impl Drop for BackgroundJobGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

fn charge_filesystem_operations(
    fs_ops: &AtomicUsize,
    exceeded_error: &Mutex<Option<String>>,
    maximum: usize,
    count: usize,
) -> Result<(), String> {
    let previous = fs_ops.fetch_add(count, Ordering::Relaxed);
    if count > maximum.saturating_sub(previous) {
        let message = ShellLimits::limit_error("maxFileSystemOperations", maximum);
        if let Ok(mut guard) = exceeded_error.lock()
            && guard.is_none()
        {
            *guard = Some(message.clone());
        }
        return Err(message);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn callback_filesystem_admission_shares_native_budget_and_stop_state() {
        let budget = ExecutionBudget::new(ShellLimits {
            max_filesystem_operations: 2,
            ..Default::default()
        }, None);
        let admit = budget.filesystem_admission();
        budget.tick_fs_op().unwrap();
        admit(1).unwrap();
        assert_eq!(budget.remaining_fs_ops(), 0);
        let error = admit(1).unwrap_err();
        assert!(error.contains("maxFileSystemOperations (2)"));
        assert_eq!(budget.check_cancelled().unwrap_err(), error);
        drop(budget);
        assert_eq!(admit(0).unwrap_err(), error);

        let budget = ExecutionBudget::default();
        let admit = budget.filesystem_admission();
        budget.cancel_token.cancel();
        assert_eq!(admit(1).unwrap_err(), "Execution aborted: cancelled");
        assert_eq!(budget.remaining_fs_ops(), budget.limits.max_filesystem_operations);

        let budget = ExecutionBudget::default();
        let admit = budget.filesystem_admission();
        budget.record_exceeded("output stopped".into());
        assert_eq!(admit(1).unwrap_err(), "output stopped");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn callback_filesystem_admission_keeps_the_native_deadline() {
        let budget = ExecutionBudget::new(ShellLimits::default(), Some(0));
        assert_eq!(budget.filesystem_admission()(1).unwrap_err(), "Command timed out");
        assert_eq!(budget.remaining_fs_ops(), budget.limits.max_filesystem_operations);
    }

    #[test]
    fn fuse_path_admission_charges_once_and_keeps_cancellation_live() {
        let budget = ExecutionBudget::new(ShellLimits {
            max_filesystem_operations: 2,
            max_pathname_components: 2,
            ..Default::default()
        }, None);
        assert!(budget.fuse_path_options("/a/b/c").is_err());
        assert_eq!(budget.remaining_fs_ops(), 1);
        let admitted = budget.fuse_path_options("/a/b").unwrap();
        assert_eq!(budget.remaining_fs_ops(), 0);
        assert_eq!(admitted.path_limits.unwrap().max_path_components, 2);
        assert!(admitted.operation.check().is_ok());
        assert!(budget.fuse_path_options("/next").is_err());
        budget.cancel_token.cancel();
        assert!(admitted.operation.check().is_err());
    }

    #[test]
    fn linked_cancellation_reads_live_sources_and_wakes_nested_waiters() {
        use std::future::Future;
        use std::sync::atomic::AtomicUsize;
        use std::task::{Context, Poll, Wake, Waker};
        struct Count(AtomicUsize);
        impl Wake for Count {
            fn wake(self: Arc<Self>) {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
        }
        for source in 0..3 {
            let first = CancellationToken::new();
            let second = CancellationToken::new();
            let linked = CancellationToken::linked([&first, &second]);
            let nested = CancellationToken::linked([&linked]);
            let wakes = Arc::new(Count(AtomicUsize::new(0)));
            let dropped_wakes = Arc::new(Count(AtomicUsize::new(0)));
            let waker = Waker::from(wakes.clone());
            let dropped_waker = Waker::from(dropped_wakes.clone());
            let mut cx = Context::from_waker(&waker);
            let mut waiting = std::pin::pin!(nested.cancelled());
            assert!(waiting.as_mut().poll(&mut cx).is_pending());
            {
                let mut dropped = std::pin::pin!(nested.cancelled());
                assert!(
                    dropped
                        .as_mut()
                        .poll(&mut Context::from_waker(&dropped_waker))
                        .is_pending()
                );
            }
            let token = match source {
                0 => first.clone(),
                1 => second.clone(),
                _ => linked.clone(),
            };
            std::thread::spawn(move || token.cancel()).join().unwrap();
            // No repoll of the joined token is needed to observe cancellation.
            assert!(linked.is_cancelled());
            assert!(nested.is_cancelled());
            assert_eq!(first.is_cancelled(), source == 0);
            assert_eq!(second.is_cancelled(), source == 1);
            assert_eq!(wakes.0.load(Ordering::Relaxed), 1);
            assert_eq!(dropped_wakes.0.load(Ordering::Relaxed), 0);
            assert_eq!(waiting.as_mut().poll(&mut cx), Poll::Ready(()));
        }
    }

    use super::*;

    #[test]
    fn execution_budget_enforces_loop_command_output_recursion_and_cancellation_limits() {
        let mut limits = ShellLimits::default();
        limits.max_loop_iterations = 3;
        limits.max_commands = 2;
        limits.max_output_bytes = 10;
        limits.max_function_depth = 2;
        limits.max_substitution_depth = 2;
        limits.max_filesystem_operations = 2;

        let budget = ExecutionBudget::new(limits.clone(), None);
        budget.tick_loop().unwrap();
        budget.tick_loop().unwrap();
        budget.tick_loop().unwrap();
        let loop_err = budget.tick_loop().unwrap_err();
        assert!(loop_err.contains("maxLoopIterations (3)"));
        assert!(budget.check_exceeded().is_err());

        let budget_cmd = ExecutionBudget::new(limits.clone(), None);
        budget_cmd.tick_command().unwrap();
        budget_cmd.tick_command().unwrap();
        assert!(
            budget_cmd
                .tick_command()
                .unwrap_err()
                .contains("maxCommands (2)")
        );

        let budget_out = ExecutionBudget::new(limits.clone(), None);
        budget_out.record_stdout(6).unwrap();
        budget_out.record_stderr(4).unwrap();
        assert!(
            budget_out
                .record_stdout(1)
                .unwrap_err()
                .contains("maxOutputBytes (10)")
        );

        let budget_rec = ExecutionBudget::new(limits.clone(), None);
        budget_rec.enter_recursion().unwrap();
        budget_rec.enter_recursion().unwrap();
        assert!(
            budget_rec
                .enter_recursion()
                .unwrap_err()
                .contains("maxFunctionDepth (2)")
        );
        budget_rec.leave_recursion();

        let budget_sub = ExecutionBudget::new(limits.clone(), None);
        budget_sub.enter_substitution().unwrap();
        budget_sub.enter_substitution().unwrap();
        assert!(
            budget_sub
                .enter_substitution()
                .unwrap_err()
                .contains("maxSubstitutionDepth (2)")
        );
        budget_sub.leave_substitution();

        let budget_fs = ExecutionBudget::new(limits.clone(), None);
        budget_fs.tick_fs_op().unwrap();
        budget_fs.tick_fs_op().unwrap();
        assert!(
            budget_fs
                .tick_fs_op()
                .unwrap_err()
                .contains("maxFileSystemOperations (2)")
        );

        let budget_cancel = ExecutionBudget::new(limits, None);
        budget_cancel.cancel_token.cancel();
        assert!(budget_cancel.cancel_token.is_cancelled());
        assert!(
            budget_cancel
                .check_cancelled()
                .unwrap_err()
                .contains("cancelled")
        );
    }

    #[test]
    fn execution_budget_default_and_memory_reservation_accounting() {
        let budget = ExecutionBudget::default();
        assert_eq!(budget.limits, ShellLimits::default());
        budget.alloc_guard.try_reserve(4096).unwrap();
        assert_eq!(budget.alloc_guard.current_bytes(), 4096);
        budget.alloc_guard.release(4096);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }

    #[test]
    fn execution_budget_recursion_and_substitution_depth_recovery() {
        let mut limits = ShellLimits::default();
        limits.max_function_depth = 1;
        limits.max_substitution_depth = 1;
        let budget = ExecutionBudget::new(limits, None);
        budget.enter_recursion().unwrap();
        budget.leave_recursion();
        budget.enter_recursion().unwrap();
        budget.leave_recursion();

        budget.enter_substitution().unwrap();
        budget.leave_substitution();
        budget.enter_substitution().unwrap();
        budget.leave_substitution();
    }
}
