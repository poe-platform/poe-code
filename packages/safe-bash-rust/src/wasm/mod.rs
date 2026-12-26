mod command;
use crate::vfs::fuse_wire as fuse;
mod host_fs;
mod seed;
mod source;
use crate::backend::BackendMode;
use crate::budget::{CancellationToken, ShellLimits};
use crate::fs::MemoryVfs;
use crate::shell::{ExecOptions, Shell, ShellOptions};
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{FuseMkdirPathOptions, mkdir_fuse_path, run_fuse_future};
use crate::vfs::mount::{FuseMount, MountFuse};
use crate::vfs::overlay::OverlayFuse;
use crate::vfs::stream_string_to_bytes;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

struct WasmSession {
    shell: Shell,
    memory_vfs: MemoryVfs,
    last_output_buf: Vec<u8>,
}

struct SessionSlot {
    shell: Option<WasmSession>,
    seedable: bool,
    current_scope: u64,
    views: BTreeMap<u64, SessionView>,
}

impl SessionSlot {
    fn current(&self) -> &SessionView {
        &self.views[&self.current_scope]
    }
    fn view(&self, scope: u64) -> Result<&SessionView, String> {
        self.views
            .get(&if scope == 0 {
                self.current_scope
            } else {
                scope
            })
            .ok_or_else(|| "EBADF: unknown filesystem view".into())
    }
}

#[derive(Clone)]
struct SessionView {
    owner: Arc<OwnedView>,
    resources: Arc<Mutex<fuse::Resources>>,
    teardown: Arc<Teardown>,
}
impl SessionView {
    fn new(fs: Arc<dyn FuseFileSystem>, parent: Option<Arc<OwnedView>>) -> Self {
        if let Some(parent) = &parent {
            parent.users.fetch_add(1, Ordering::Relaxed);
        }
        Self {
            owner: Arc::new(OwnedView {
                fs,
                users: AtomicUsize::new(1),
                parent,
                owned: true,
            }),
            resources: Default::default(),
            teardown: Default::default(),
        }
    }
    fn closing(&self) -> bool {
        self.teardown.started.load(Ordering::Acquire)
    }
    fn begin_destroy(&self) -> bool {
        !self.teardown.started.swap(true, Ordering::AcqRel)
    }
    async fn finish_destroy(self, leader: bool) -> Result<(), String> {
        if leader {
            let held = std::mem::take(&mut *self.resources.lock().unwrap());
            let status = held.destroy(self.owner.fs.as_ref()).await;
            let status =
                crate::vfs::fuse_runtime::combine_cleanup(status, self.owner.release().await);
            let _ = self.teardown.result.set(status);
            self.teardown.finished.cancel();
        } else {
            self.teardown.finished.cancelled().await;
        }
        self.teardown.result.get().unwrap().clone()
    }
}
// A borrowed fork retains its parent's view even if the parent session is disposed first.
struct OwnedView {
    fs: Arc<dyn FuseFileSystem>,
    users: AtomicUsize,
    parent: Option<Arc<OwnedView>>,
    owned: bool,
}

impl OwnedView {
    async fn release(self: Arc<Self>) -> Result<(), String> {
        let mut view = self;
        let mut status = Ok(());
        loop {
            if view.users.fetch_sub(1, Ordering::AcqRel) != 1 {
                return status;
            }
            if view.owned {
                status = crate::vfs::fuse_runtime::combine_cleanup(status, view.fs.destroy().await);
            }
            match view.parent.clone() {
                Some(parent) => view = parent,
                None => return status,
            }
        }
    }
}

#[derive(Default)]
struct Teardown {
    started: AtomicBool,
    finished: CancellationToken,
    result: OnceLock<Result<(), String>>,
}

#[derive(Clone)]
struct PendingRequest {
    session: u32,
    scope: u64,
    cancel: CancellationToken,
    finished: CancellationToken,
}

#[derive(Default)]
struct Sessions {
    last_id: u32,
    slots: BTreeMap<u32, SessionSlot>,
    requests: BTreeMap<usize, PendingRequest>,
}
impl Sessions {
    fn insert(
        &mut self,
        session: WasmSession,
        seedable: bool,
        parent: Option<Arc<OwnedView>>,
    ) -> u32 {
        let Some(id) = self.last_id.checked_add(1) else {
            return 0;
        };
        self.last_id = id;
        let current_scope = session.shell.fs.root().scope;
        let view = SessionView::new(session.shell.fs.clone(), parent);
        self.slots.insert(
            id,
            SessionSlot {
                shell: Some(session),
                seedable,
                current_scope,
                views: BTreeMap::from([(current_scope, view)]),
            },
        );
        id
    }
    fn get(&self, id: &u32) -> Option<&WasmSession> {
        self.slots.get(id)?.shell.as_ref()
    }
    fn get_mut(&mut self, id: &u32) -> Option<&mut WasmSession> {
        self.slots.get_mut(id)?.shell.as_mut()
    }
    fn replace_fs(
        &mut self,
        id: u32,
        fs: Arc<dyn FuseFileSystem>,
        layered: bool,
    ) -> Result<Vec<SessionView>, String> {
        if !layered && self.requests.values().any(|pending| pending.session == id) {
            return Err("EBUSY: outstanding FUSE requests".into());
        }
        let slot = self
            .slots
            .get_mut(&id)
            .ok_or("EBADF: invalid shell session")?;
        if slot.current().closing() {
            return Err("EBADF: session filesystem destroyed".into());
        }
        let parent = layered.then(|| slot.current().owner.clone());
        let session = slot
            .shell
            .as_mut()
            .ok_or("EBUSY: shell session is running")?;
        slot.seedable = false;
        session.shell.fs = fs.clone();
        let previous = if layered {
            Vec::new()
        } else {
            std::mem::take(&mut slot.views).into_values().collect()
        };
        slot.current_scope = fs.root().scope;
        slot.views
            .insert(slot.current_scope, SessionView::new(fs, parent));
        Ok(previous)
    }
}
pub(super) fn valid_span(address: usize, length: usize) -> bool {
    let valid = address != 0
        && length <= isize::MAX as usize
        && address.checked_add(length).is_some();
    #[cfg(target_arch = "wasm32")]
    {
        valid && address as u64 + length as u64
            <= core::arch::wasm32::memory_size(0) as u64 * 65_536
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        valid
    }
}

unsafe fn slice_from_raw<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 || ptr.is_null() {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

unsafe fn str_from_raw<'a>(ptr: *const u8, len: usize) -> &'a str {
    unsafe { std::str::from_utf8_unchecked(slice_from_raw(ptr, len)) }
}

fn sessions() -> &'static Mutex<Sessions> {
    static SESSIONS: OnceLock<Mutex<Sessions>> = OnceLock::new();
    SESSIONS.get_or_init(Mutex::default)
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_alloc(size: usize) -> *mut u8 {
    let mut buf = Vec::with_capacity(size);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_dealloc(ptr: *mut u8, size: usize) {
    if !ptr.is_null() && size > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, size);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_create_session(
    max_bytes: f64,
    max_file_bytes: f64,
    max_retained_bytes: f64,
    max_metadata_units: f64,
) -> u32 {
    if [
        max_bytes,
        max_file_bytes,
        max_retained_bytes,
        max_metadata_units,
    ]
    .iter()
    .any(|value| {
        *value != f64::INFINITY
            && (!value.is_finite()
                || *value < 0.
                || value.fract() != 0.
                || *value > 9_007_199_254_740_991.)
    }) {
        return 0;
    }
    let Ok(vfs) = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
        max_total_bytes: max_bytes as usize,
        max_file_bytes: max_file_bytes as usize,
        max_retained_bytes: max_retained_bytes as usize,
        max_metadata_units: max_metadata_units as usize,
        ..Default::default()
    }) else {
        return 0;
    };
    vfs.set_devices(crate::vfs::memory::Devices::Null);
    let fs_arc: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
    for path in ["/workspace", "/tmp", "/home/user"] {
        if run_fuse_future(mkdir_fuse_path(
            fs_arc.as_ref(),
            path.as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .is_err()
        {
            return 0;
        }
    }
    let shell = Shell::new(
        fs_arc,
        ShellOptions {
            cwd: Some("/workspace".into()),
            env: BTreeMap::new(),
            mode: BackendMode::NativeOnly,
        },
    );
    sessions().lock().unwrap().insert(
        WasmSession {
            shell,
            memory_vfs: vfs,
            last_output_buf: Vec::new(),
        },
        true,
        None,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_fork_session(parent_id: u32) -> u32 {
    let mut map = sessions().lock().unwrap();
    let Some(slot) = map.slots.get(&parent_id) else {
        return 0;
    };
    if slot.current().closing() {
        return 0;
    }
    let Some(parent) = slot.shell.as_ref() else {
        return 0;
    };
    let (mut shell, memory_vfs, owner) = (
        parent.shell.clone(),
        parent.memory_vfs.clone(),
        slot.current().owner.clone(),
    );
    let Ok(view) = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: shell.fs.clone(),
        read_only: false,
    }]) else {
        return 0;
    };
    shell.fs = Arc::new(view);
    map.insert(
        WasmSession {
            shell,
            memory_vfs,
            last_output_buf: Vec::new(),
        },
        false,
        Some(owner),
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_session_snapshot(id: u32, status: i32) -> i32 {
    let mut map = sessions().lock().unwrap();
    let Some(session) = map.get_mut(&id) else {
        return -1;
    };
    session.last_output_buf = session.shell.session_snapshot(status).into_bytes();
    session.last_output_buf.len() as i32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_restore_session(id: u32, ptr: *const u8, size: usize) -> i32 {
    let mut map = sessions().lock().unwrap();
    let Some(session) = map.get_mut(&id) else {
        return -1;
    };
    match session
        .shell
        .restore_session(unsafe { slice_from_raw(ptr, size) })
    {
        Ok(()) => 0,
        Err(e) => {
            session.last_output_buf = e.into_bytes();
            session.last_output_buf.len() as i32
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_configure_profile(id: u32, profile: u32) -> i32 {
    let (root, limits) = {
        let map = sessions().lock().unwrap();
        let Some(sess) = map.get(&id) else { return -1 };
        (sess.shell.fs.clone(), sess.memory_vfs.limits())
    };
    let fs: Arc<dyn FuseFileSystem> = match profile {
        1 => {
            let Ok(upper) = MemoryVfs::with_limits(limits) else {
                return -1;
            };
            upper.set_devices(crate::vfs::memory::Devices::None);
            let Ok(overlay) = OverlayFuse::new(root, Arc::new(upper.fuse())) else {
                return -1;
            };
            Arc::new(overlay)
        }
        2 | 3 => {
            let dev = MemoryVfs::new();
            dev.set_devices(crate::vfs::memory::Devices::Mounted);
            let Ok(mount) = MountFuse::new(vec![
                FuseMount {
                    path: "/".into(),
                    core: root,
                    read_only: false,
                },
                FuseMount {
                    path: "/dev".into(),
                    core: Arc::new(dev.fuse()),
                    read_only: false,
                },
            ]) else {
                return -1;
            };
            Arc::new(mount)
        }
        _ => return 0,
    };
    let mut map = sessions().lock().unwrap();
    if map.replace_fs(id, fs, true).is_err() {
        return -1;
    }
    let sess = map.get_mut(&id).unwrap();
    if matches!(profile, 2 | 3) {
        sess.shell.use_provided_devices();
    }
    if profile == 2 {
        sess.shell.set_limits(ShellLimits {
            max_loop_iterations: 50_000,
            max_commands: 10_000,
            max_output_bytes: 4 * 1024 * 1024,
            max_filesystem_operations: 50_000,
            max_pipeline_stages: 16,
            max_substitution_depth: 16,
            max_expansion_fields: 10_000,
            max_expansion_bytes: 1024 * 1024,
            ..ShellLimits::default()
        });
    }
    0
}
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_use_provided_devices(id: u32) {
    if let Some(sess) = sessions().lock().unwrap().get_mut(&id) {
        sess.memory_vfs
            .set_devices(crate::vfs::memory::Devices::None);
        sess.shell.use_provided_devices();
    }
}

// Host commands borrow their evaluator's filesystem. Only transport resources
// belong to this registration; retiring it must not destroy the caller's view.
fn register_command_view(id: u32, fs: Arc<dyn FuseFileSystem>) -> Result<Option<u64>, String> {
    let scope = fs.root().scope;
    let mut map = sessions().lock().unwrap();
    let slot = map.slots.get_mut(&id).ok_or("EBADF: invalid shell session")?;
    if slot.current().closing() { return Err("EBADF: session filesystem destroyed".into()); }
    if let Some(view) = slot.views.get(&scope) {
        if view.closing() { return Err("EBADF: filesystem view retired".into()); }
        return Ok(None);
    }
    slot.views.insert(scope, SessionView {
        owner: Arc::new(OwnedView { fs, users: AtomicUsize::new(1), parent: None, owned: false }),
        resources: Default::default(),
        teardown: Default::default(),
    });
    Ok(Some(scope))
}

fn retire_command_view(id: u32, scope: Option<u64>) -> Result<(), String> {
    let Some(scope) = scope else { return Ok(()); };
    let result = destroy_filesystem(id, scope);
    if let Some(slot) = sessions().lock().unwrap().slots.get_mut(&id) {
        slot.views.remove(&scope);
    }
    result
}

fn destroy_filesystem(id: u32, scope: u64) -> Result<(), String> {
    let (views, pending) = {
        let map = sessions().lock().unwrap();
        let slot = map.slots.get(&id).ok_or("EBADF: invalid shell session")?;
        let all = scope == 0 || scope == slot.current_scope;
        let selected = if all {
            slot.views.values().collect::<Vec<_>>()
        } else {
            vec![slot.view(scope)?]
        };
        let views = selected
            .into_iter()
            .map(|view| (view.clone(), view.begin_destroy()))
            .collect::<Vec<_>>();
        let pending = map
            .requests
            .values()
            .filter(|request| request.session == id && (all || request.scope == scope))
            .cloned()
            .collect::<Vec<_>>();
        (views, pending)
    };
    for request in &pending {
        request.cancel.cancel();
    }
    run_fuse_future(async {
        for request in pending {
            request.finished.cancelled().await;
        }
        let mut status = Ok(());
        for (view, leader) in views {
            status = crate::vfs::fuse_runtime::combine_cleanup(
                status,
                view.finish_destroy(leader).await,
            );
        }
        status
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_destroy_session(id: u32) {
    let _ = destroy_filesystem(id, 0);
    sessions().lock().unwrap().slots.remove(&id);
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_fuse_cancel(response_cell: usize) {
    let token = sessions()
        .lock()
        .unwrap()
        .requests
        .get(&response_cell)
        .map(|pending| pending.cancel.clone());
    if let Some(token) = token {
        token.cancel();
    }
}

/// The caller owns the input, output pointer cell, and the returned exact-size allocation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_fuse_request(
    id: u32,
    input: *const u8,
    len: usize,
    response: *mut *mut u8,
    view_scope: u64,
) -> i32 {
    if !valid_span(response as usize, std::mem::size_of::<*mut u8>()) {
        return -1;
    }
    if sessions()
        .lock()
        .unwrap()
        .requests
        .contains_key(&(response as usize))
    {
        return -1;
    }
    unsafe {
        response.write_unaligned(std::ptr::null_mut());
    }
    let result = (|| {
        if !valid_span(input as usize, len) {
            return Err("EINVAL: malformed FUSE request".into());
        }
        let frame = unsafe { slice_from_raw(input, len) }.to_owned();
        let mut header = fuse::wire::Input(&frame);
        if header.text()? == "destroy" {
            header.end()?;
            destroy_filesystem(id, view_scope)?;
            return Ok(Vec::new());
        }
        let (fs, resources, pending) = {
            let mut map = sessions().lock().unwrap();
            let slot = map
                .slots
                .get_mut(&id)
                .ok_or("EBADF: invalid shell session")?;
            if slot.current().closing() {
                return Err("EBADF: session filesystem destroyed".into());
            }
            let view = slot.view(view_scope)?;
            if view.closing() {
                return Err("EBADF: filesystem view retired".into());
            }
            let fs = view.owner.fs.clone();
            let resources = view.resources.clone();
            let pending = PendingRequest {
                session: id,
                scope: fs.root().scope,
                cancel: CancellationToken::new(),
                finished: CancellationToken::new(),
            };
            if map.requests.contains_key(&(response as usize)) {
                return Err("EBUSY: duplicate response cell".into());
            }
            map.requests.insert(response as usize, pending.clone());
            (fs, resources, pending)
        };
        let result = fuse::dispatch(fs.as_ref(), &resources, &frame, &pending.cancel, |id| {
            Box::new(source::GuestSource(id))
        });
        sessions()
            .lock()
            .unwrap()
            .requests
            .remove(&(response as usize));
        pending.finished.cancel();
        result
    })();
    unsafe { write_reply(response, result) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_seed(
    id: u32,
    input: *const u8,
    len: usize,
    response: *mut *mut u8,
) -> i32 {
    if !valid_span(response as usize, std::mem::size_of::<*mut u8>()) {
        return -1;
    }
    unsafe {
        response.write_unaligned(std::ptr::null_mut());
    }
    let result = (|| {
        if !valid_span(input as usize, len) {
            return Err("EINVAL: malformed seed".into());
        }
        let (memory, provided_devices) = {
            let mut map = sessions().lock().unwrap();
            let slot = map.slots.get_mut(&id).ok_or("EBADF: unknown session")?;
            if slot.current().closing() || !std::mem::take(&mut slot.seedable) {
                return Err("EBUSY: session already initialized".into());
            }
            let session = slot.shell.as_ref().ok_or("EBUSY: shell session is running")?;
            (session.memory_vfs.clone(), session.shell.backend.provided_devices)
        };
        // Constructor files populate the backing namespace before virtual devices
        // hide protected entries. Runtime mutations still use the device view.
        if !provided_devices {
            memory.set_devices(crate::vfs::memory::Devices::None);
        }
        let result = run_fuse_future(seed::initialize(&memory.fuse(), unsafe {
            slice_from_raw(input, len)
        }));
        if !provided_devices {
            memory.set_devices(crate::vfs::memory::Devices::Null);
        }
        result
    })();
    unsafe { write_reply(response, result) }
}

fn host_error_marker(message: &str) -> bool {
    let Some((_, marker)) = message.split_once(":fuse-host:") else {
        return false;
    };
    let Some((cell, seq)) = marker.split_once(':') else {
        return false;
    };
    [cell, seq].iter().all(|part| {
        !part.is_empty() && part.len() <= 16 && part.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

unsafe fn write_reply(response: *mut *mut u8, result: Result<Vec<u8>, String>) -> i32 {
    let (mut output, mut failed) = match result {
        Ok(bytes) => (bytes, false),

        Err(e) => {
            let primary = e
                .split_once("; file cleanup failed: ")
                .map_or(e.as_str(), |(first, _)| first);
            if host_error_marker(primary) {
                (primary.as_bytes().to_vec(), true)
            } else {
                (e.into_bytes(), true)
            }
        }
    };
    if output.len() > i32::MAX as usize {
        output = b"EOVERFLOW: response exceeds ABI".to_vec();
        failed = true;
    }
    let size = output.len() as i32;
    if size != 0 {
        unsafe {
            response.write_unaligned(Box::into_raw(output.into_boxed_slice()).cast::<u8>());
        }
    }
    if failed { -size } else { size }
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_set_env(
    id: u32,
    key_ptr: *const u8,
    key_len: usize,
    val_ptr: *const u8,
    val_len: usize,
) -> i32 {
    let key = unsafe { str_from_raw(key_ptr, key_len) };
    let val = unsafe { str_from_raw(val_ptr, val_len) };
    let Ok(mut map) = sessions().lock() else {
        return -1;
    };
    let Some(sess) = map.get_mut(&id) else {
        return -1;
    };
    if key == "\0cwd" {
        sess.shell.set_cwd(val);
        return 0;
    }
    sess.shell.set_binding(key, val);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_max_input_bytes(id: u32) -> usize {
    let Ok(map) = sessions().lock() else {
        return 0;
    };
    let Some(sess) = map.get(&id) else {
        return 0;
    };
    sess.shell.limits().max_input_bytes
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_set_limit(
    id: u32,
    key_ptr: *const u8,
    key_len: usize,
    val: usize,
) -> i32 {
    let key = unsafe { str_from_raw(key_ptr, key_len) };
    let Ok(mut map) = sessions().lock() else {
        return -1;
    };
    let Some(sess) = map.get_mut(&id) else {
        return -1;
    };
    let mut lim = sess.shell.limits().clone();
    match key {
        "maxLoopIterations" => lim.max_loop_iterations = val,
        "maxCommands" => lim.max_commands = val,
        "maxBackgroundJobs" => lim.max_background_jobs = val,
        "maxOutputBytes" => lim.max_output_bytes = val,
        "maxFileSystemOperations" => {
            lim.max_filesystem_operations = val;
            sess.shell.set_binding("\0has_finite_fs_quota", "1");
        }
        "maxPipelineStages" => lim.max_pipeline_stages = val,
        "maxPipelineBytes" => lim.max_pipeline_bytes = val,
        "maxSubstitutionDepth" => lim.max_substitution_depth = val,
        "maxFunctionDepth" => lim.max_function_depth = val,
        "maxExpansionFields" => lim.max_expansion_fields = val,
        "maxExpansionBytes" => lim.max_expansion_bytes = val,
        "maxEnvSplitBytes" => lim.max_env_split_bytes = val,
        "maxEnvSplitWork" => lim.max_env_split_work = val,
        "maxEnvSplitArguments" => lim.max_env_split_arguments = val,
        "maxEnvSplitExpansions" => lim.max_env_split_expansions = val,
        "maxGlobstarStates" => lim.max_globstar_states = val,
        "maxGlobstarDepth" => lim.max_globstar_depth = val,
        "maxGlobstarEntries" => lim.max_globstar_entries = val,
        "maxMemoryBytes" => lim.max_memory_bytes = val,
        "maxRedirects" => lim.max_redirects = val,
        "maxPathComponents" => lim.max_path_components = val,
        "maxPathnameComponents" => lim.max_pathname_components = val,
        "maxCdWork" => lim.max_cd_work = val,
        "maxCdProbes" => lim.max_cd_probes = val,
        "maxCdPathBytes" => lim.max_cd_path_bytes = val,
        "maxCdPathComponents" => lim.max_cd_path_components = val,
        "maxDirectoryDiagnosticBytes" => lim.max_directory_diagnostic_bytes = val,
        "maxDirectoryStackBytes" => lim.max_directory_stack_bytes = val,
        "maxDirectoryStackEntries" => lim.max_directory_stack_entries = val,
        "maxDirectoryStackOutputBytes" => lim.max_directory_stack_output_bytes = val,
        "maxInputBytes" => {
            lim.max_input_bytes = val;
            sess.shell.set_binding("\0has_finite_input_quota", "1");
        }
        "maxParseUnits" => lim.max_parse_units = val,
        "maxSyntaxDepth" => lim.max_syntax_depth = val,
        "maxPdfParserTokens" => lim.max_pdf_parser_tokens = val,
        "maxSourceBytes" => lim.max_source_bytes = val,
        "maxVfsBytes" | "maxBytes" => {
            sess.memory_vfs.set_max_total_bytes(val);
            return 0;
        }
        "maxFileBytes" => {
            sess.memory_vfs.set_max_file_bytes(val);
            return 0;
        }
        "maxFiles" => {
            sess.memory_vfs.set_max_entries(val);
            return 0;
        }
        _ => return -1,
    }
    sess.shell.set_limits(lim);
    0
}

// Command-state ownership is supplied by the host's logical filesystem record.
// It is private to this shell backend and carries no FUSE authority.
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_set_gh_state_owner(id: u32, owner: u32) -> i32 {
    let mut map = sessions().lock().unwrap();
    let Some(session) = map.get_mut(&id) else {
        return -1;
    };
    session.shell.backend.gh_state_owner = owner;
    0
}

/// Only asynchronous hosts may launch jobs that suspend through JSPI.
#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_enable_background(id: u32) -> i32 {
    let mut map = sessions().lock().unwrap();
    let Some(session) = map.get_mut(&id) else { return -1; };
    session.shell.backend.background_enabled = true;
    0
}

/// Bind a fork's cancellable sleep. Each callback waits up to one host timer interval;
/// a nonzero reply aborts the execution before the next shell command.
#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_set_sleep_wait(
    id: u32,
    wait: extern "C" fn(u32, u32, u32) -> i32,
) -> i32 {
    let Ok(mut map) = sessions().lock() else {
        return -1;
    };
    let Some(sess) = map.get_mut(&id) else {
        return -1;
    };
    sess.shell.backend.sleep_wait = Some(std::sync::Arc::new(move |mut ms, cancel| {
        #[cfg(target_arch = "wasm32")]
        struct SleepWake(u32);
        #[cfg(target_arch = "wasm32")]
        impl std::task::Wake for SleepWake {
            fn wake(self: std::sync::Arc<Self>) {
                #[link(wasm_import_module = "safe_bash_host")]
                unsafe extern "C" { fn wake_sleep(token: u32); }
                unsafe { wake_sleep(self.0); }
            }
        }
        #[cfg(target_arch = "wasm32")]
        let mut cancellation = std::pin::pin!(cancel.cancelled());
        #[cfg(target_arch = "wasm32")]
        let waker = std::task::Waker::from(std::sync::Arc::new(SleepWake(std::ptr::from_ref(cancel) as u32)));
        #[cfg(target_arch = "wasm32")]
        if std::future::Future::poll(cancellation.as_mut(), &mut std::task::Context::from_waker(&waker)).is_ready() { return false; }
        while ms > 0 {
            let chunk = ms.min(i32::MAX as u64);
            let request = [std::ptr::from_ref(cancel) as usize as u32, chunk as u32];
            if wait(id, request.as_ptr() as usize as u32, 0) != 0 || cancel.is_cancelled() {
                return false;
            }
            ms -= chunk;
        }
        true
    }));
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_exec(
    id: u32,
    script_ptr: *const u8,
    script_len: usize,
    stdin_ptr: *const u8,
    stdin_len: usize,
) -> i32 {
    let script = unsafe { str_from_raw(script_ptr, script_len) };
    let bytes = unsafe { slice_from_raw(stdin_ptr, stdin_len) };
    // Scalar stdin is one producer chunk. Use the same lazy, shared admission
    // cursor as streamed stdin, including across reads and descriptor aliases.
    let input = (!stdin_ptr.is_null()).then(|| {
        let mut chunk = Some(bytes.to_vec());
        crate::shell::eval::FdTarget::input_stream(false, move |_| chunk.take().map(Ok))
    });
    exec_session(id, |shell| {
        shell.exec_input(script, ExecOptions::default(), input, None)
    })
}

/// `next` returns 0 for EOF, 1 for a chunk, -1 for a UTF-8 diagnostic, or -2 to cancel.
/// For a nonempty payload it transfers exactly `len` bytes allocated by safe_bash_alloc.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn safe_bash_exec_stream(
    id: u32,
    script_ptr: *const u8,
    script_len: usize,
    next: unsafe extern "C" fn(u32, *mut *mut u8, *mut usize) -> i32,
) -> i32 {
    let script = unsafe { str_from_raw(script_ptr, script_len) };
    let input = crate::shell::eval::FdTarget::input_stream(false, move |budget| {
        let mut ptr = std::ptr::null_mut();
        let mut len = 0;
        let status = unsafe { next(id, &mut ptr, &mut len) };
        if status == 0 {
            return None;
        }
        if status == -2 {
            return Some(Err(
                budget.record_exceeded("Execution aborted: cancelled".into())
            ));
        }
        let bytes = if len == 0 {
            Vec::new()
        } else {
            unsafe { Vec::from_raw_parts(ptr, len, len) }
        };
        Some(if status == 1 {
            Ok(bytes)
        } else {
            Err(String::from_utf8_lossy(&bytes).into_owned())
        })
    });
    exec_session(id, |shell| {
        shell.exec_input(script, ExecOptions::default(), Some(input), None)
    })
}

fn exec_session(
    id: u32,
    run: impl FnOnce(&mut Shell) -> Result<crate::shell::ExecOutput, String>,
) -> i32 {
    let (mut sess, owner) = {
        let Ok(mut map) = sessions().lock() else {
            return -1;
        };
        let Some(slot) = map.slots.get_mut(&id) else {
            return -1;
        };
        if slot.current().closing() {
            return -1;
        }
        let Some(shell) = slot.shell.take() else {
            return -1;
        };
        slot.seedable = false;
        slot.current().owner.users.fetch_add(1, Ordering::Relaxed);
        (shell, slot.current().owner.clone())
    };
    let code = match run(&mut sess.shell) {
        Ok(res) => {
            let mut buf = Vec::new();
            let stdout_bytes = stream_string_to_bytes(&res.stdout);
            let stderr_bytes = stream_string_to_bytes(&res.stderr);
            let cwd_bytes = res.cwd.as_bytes();
            buf.extend_from_slice(&(res.exit_code).to_le_bytes());
            buf.extend_from_slice(&(stdout_bytes.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(stderr_bytes.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(cwd_bytes.len() as u32).to_le_bytes());
            buf.extend_from_slice(&stdout_bytes);
            buf.extend_from_slice(&stderr_bytes);
            buf.extend_from_slice(cwd_bytes);
            sess.last_output_buf = buf;
            res.exit_code
        }
        Err(err_msg) => {
            let mut buf = Vec::new();
            let stderr_bytes = err_msg.as_bytes();
            let cwd_bytes = sess.shell.cwd().as_bytes();
            buf.extend_from_slice(&(-124i32).to_le_bytes());
            buf.extend_from_slice(&0u32.to_le_bytes());
            buf.extend_from_slice(&(stderr_bytes.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(cwd_bytes.len() as u32).to_le_bytes());
            buf.extend_from_slice(stderr_bytes);
            buf.extend_from_slice(cwd_bytes);
            sess.last_output_buf = buf;
            -124
        }
    };
    let retired = run_fuse_future(owner.release());
    let Ok(mut map) = sessions().lock() else {
        return -1;
    };
    let Some(slot) = map.slots.get_mut(&id) else {
        return -1;
    };
    slot.shell = Some(sess);
    if retired.is_err() { -1 } else { code }
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_output_ptr(id: u32) -> *const u8 {
    let Ok(map) = sessions().lock() else {
        return std::ptr::null();
    };
    map.get(&id)
        .map(|s| s.last_output_buf.as_ptr())
        .unwrap_or(std::ptr::null())
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_output_len(id: u32) -> usize {
    let Ok(map) = sessions().lock() else {
        return 0;
    };
    map.get(&id).map(|s| s.last_output_buf.len()).unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_last_elapsed_ms(id: u32) -> u32 {
    let Ok(map) = sessions().lock() else { return 0 };
    map.get(&id).map_or(0, |s| {
        s.shell
            .backend
            .last_elapsed_ms
            .load(std::sync::atomic::Ordering::Relaxed)
    })
}

#[cfg(test)]
mod tests;
