pub mod builtins;
pub mod eval;
mod file;
pub(crate) mod zip_checker;
pub mod expand;
pub mod lexer;
pub mod parser;
mod pattern_locale;

use crate::backend::{BackendMode, HybridBackend, RustCommand};
use crate::budget::{CancellationToken, ShellLimits};
use crate::fs::{MemoryVfs, normalize_posix_path};
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{FuseMkdirPathOptions, mkdir_fuse_path, run_fuse_future};
use std::collections::BTreeMap;
use std::sync::Arc;

/// The environment seen by commands excludes shell storage and non-exported bindings.
pub(crate) fn is_exported_scalar(env: &BTreeMap<String, String>, key: &str) -> bool {
    if key.contains(['\0', '['])
        || matches!(key, "!" | "0")
        || env.contains_key(&format!("\0unexported__{key}"))
        || env.contains_key(&format!("\0keys__{key}"))
        || env.contains_key(&format!("\0assoc__{key}"))
    {
        return false;
    }
    match key {
        "PIPESTATUS" | "BASH_REMATCH" | "DIRSTACK" | "FUNCNAME" | "BASH_SOURCE" | "BASH_LINENO" => {
            false
        }
        "BASH_SUBSHELL" | "BASH_COMMAND" => env
            .get(&format!("\0attr__{key}"))
            .is_some_and(|s| s.contains('x')),
        _ => true,
    }
}

#[derive(Clone, Default)]
pub struct ShellOptions {
    pub cwd: Option<String>,
    pub env: BTreeMap<String, String>,
    pub mode: BackendMode,
}

#[derive(Clone, Default)]
pub struct ExecOptions {
    /// Filesystem for this execution only. Defaults to the shell’s filesystem.
    pub fs: Option<Arc<dyn FuseFileSystem>>,
    pub cwd: Option<String>,
    pub stdin: Option<String>,
    pub timeout_ms: Option<u64>,
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub cwd: String,
    pub used_typescript_bridge: bool,
}

#[derive(Clone)]
pub struct Shell {
    pub(crate) fs: Arc<dyn FuseFileSystem>,
    cwd: String,
    env: BTreeMap<String, String>,
    pub(crate) backend: HybridBackend,
    limits: ShellLimits,
}

impl Shell {
    pub fn new(fs: Arc<dyn FuseFileSystem>, options: ShellOptions) -> Self {
        let cwd = options
            .cwd
            .as_deref()
            .map(normalize_posix_path)
            .unwrap_or_else(|| "/".to_string());
        let _ = run_fuse_future(mkdir_fuse_path(fs.as_ref(), cwd.as_bytes(), &FuseMkdirPathOptions {
            recursive: true, ..Default::default()
        }));
        let mut env = options.env;
        // Internal bindings start with NUL, which cannot occur in an environment name.
        env.retain(|key, _| !key.contains('\0'));
        for value in env.values_mut() {
            if let std::borrow::Cow::Owned(quoted) = crate::vfs::shell_text(value) {
                *value = quoted;
            }
        }
        if !env.contains_key("IFS") {
            env.insert("IFS".into(), " \t\n".into());
            env.insert("\0unexported__IFS".into(), "1".into());
        }
        Self {
            fs,
            cwd,
            env,
            backend: HybridBackend::new(options.mode),
            limits: ShellLimits::default(),
        }
    }

    pub fn with_memory_fs() -> (Self, MemoryVfs) {
        let vfs = MemoryVfs::new();
        let shell = Self::new(Arc::new(vfs.fuse()), ShellOptions::default());
        (shell, vfs)
    }

    /// Preserve the supplied filesystem's device paths when redirecting descriptors.
    pub fn use_provided_devices(&mut self) {
        self.backend.provided_devices = true;
    }

    pub fn set_limits(&mut self, limits: ShellLimits) {
        self.limits = limits;
    }

    pub fn limits(&self) -> &ShellLimits {
        &self.limits
    }

    /// Intercept command dispatch, including shell functions and nested invocations.
    pub fn set_middleware(&mut self, handler: RustCommand) {
        self.backend.middleware = Some(handler);
    }

    pub fn register_command(&mut self, name: impl Into<String>, cmd: RustCommand) {
        self.backend.register_command(name, cmd);
    }

    pub(crate) fn session_snapshot(&self, status: i32) -> String {
        self.backend.snapshot(&self.cwd, &self.env, status)
    }

    pub(crate) fn restore_session(&mut self, snapshot: &[u8]) -> Result<(), String> {
        self.cwd = self
            .backend
            .restore(snapshot, &mut self.env, &self.limits)?;
        Ok(())
    }

    pub fn cwd(&self) -> &str {
        &self.cwd
    }

    pub fn set_cwd(&mut self, cwd: &str) {
        let norm = normalize_posix_path(cwd);
        self.cwd = norm.clone();
        self.env.insert(
            "PWD".to_string(),
            crate::vfs::shell_text(&norm).into_owned(),
        );
    }

    pub fn set_env(&mut self, key: &str, val: &str) {
        if key.contains('\0') {
            return;
        }
        self.set_binding(key, val);
    }

    pub(crate) fn set_binding(&mut self, key: &str, val: &str) {
        self.env.remove(&format!("\0unexported__{key}"));
        self.env
            .insert(key.to_string(), crate::vfs::shell_text(val).into_owned());
    }

    pub fn env(&self) -> &BTreeMap<String, String> {
        &self.env
    }

    pub fn fs(&self) -> &Arc<dyn FuseFileSystem> {
        &self.fs
    }

    pub fn exec(&mut self, script: &str) -> Result<ExecOutput, String> {
        self.exec_with_options(script, ExecOptions::default())
    }

    pub fn exec_with_options(
        &mut self,
        script: &str,
        options: ExecOptions,
    ) -> Result<ExecOutput, String> {
        self.exec_input(script, options, None, None)
    }

    /// Run with a native host's cancellation token. Completed effects are preserved.
    pub fn exec_cancellable(
        &mut self,
        script: &str,
        options: ExecOptions,
        token: CancellationToken,
    ) -> Result<ExecOutput, String> {
        if self.backend.mode != BackendMode::NativeOnly {
            return Err("Cancellable execution requires the native backend".into());
        }
        if token.is_cancelled() {
            return Err("Execution aborted: cancelled".into());
        }
        self.exec_input(script, options, None, Some(token))
    }

    /// Execute with a forward-only native stdin. A consumed iterator cannot be replayed in the bridge.
    pub fn exec_with_stream(
        &mut self,
        script: &str,
        mut chunks: impl Iterator<Item = Result<Vec<u8>, String>> + 'static,
    ) -> Result<ExecOutput, String> {
        self.exec_input(
            script,
            ExecOptions::default(),
            Some(eval::FdTarget::input_stream(false, move |_| chunks.next())),
            None,
        )
    }

    pub(crate) fn exec_input(
        &mut self,
        script: &str,
        options: ExecOptions,
        stream: Option<eval::FdTarget>,
        cancel: Option<CancellationToken>,
    ) -> Result<ExecOutput, String> {
        if stream.is_some() && self.backend.mode == BackendMode::TypeScriptOnly {
            return Err("Streamed stdin requires the native backend".into());
        }
        if let Some(override_cwd) = options.cwd.as_deref() {
            self.cwd = normalize_posix_path(override_cwd);
        }
        for (k, v) in options.env {
            self.set_env(&k, &v);
        }
        let stdin = options.stdin.as_deref();
        let fs = options.fs.as_ref().unwrap_or(&self.fs);

        if self.backend.mode != BackendMode::TypeScriptOnly
            && let Some(native_res) = self.backend.execute_native_input(
                script,
                &mut self.cwd,
                &mut self.env,
                stdin,
                stream,
                options.timeout_ms,
                &self.limits,
                fs.clone(),
                cancel,
            )
        {
            let mut res = native_res?;
            // A character may span writes. Decode the captured bytes together while
            // preserving the shell representation for arbitrary bytes and private-use text.
            for stream in [&mut res.stdout, &mut res.stderr] {
                if let Ok(std::borrow::Cow::Owned(text)) = crate::vfs::stream_utf8(stream) {
                    *stream = match crate::vfs::shell_text(&text) {
                        std::borrow::Cow::Owned(quoted) => quoted,
                        std::borrow::Cow::Borrowed(_) => text,
                    };
                }
            }
            return Ok(ExecOutput {
                stdout: res.stdout,
                stderr: res.stderr,
                exit_code: res.exit_code,
                cwd: self.cwd.clone(),
                used_typescript_bridge: self
                    .backend
                    .used_typescript_bridge
                    .load(std::sync::atomic::Ordering::Relaxed),
            });
        }

        if self.backend.mode == BackendMode::NativeOnly {
            return Err(
                "Command requires TypeScript safe-bash bridge, but BackendMode::NativeOnly is set"
                    .into(),
            );
        }

        let res = self.backend.execute_typescript_bridge(
            script,
            &mut self.cwd,
            &mut self.env,
            stdin.unwrap_or(""),
            options.timeout_ms,
            fs.as_ref(),
            &crate::CancellationToken::new(),
        )?;
        Ok(ExecOutput {
            stdout: res.stdout,
            stderr: res.stderr,
            exit_code: res.exit_code,
            cwd: self.cwd.clone(),
            used_typescript_bridge: true,
        })
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse_runtime::{
        FuseMkdirPathOptions, mkdir_fuse_path, read_fuse_file, run_fuse_future, write_fuse_file,
    };

    pub(crate) fn seed_directory(storage: &MemoryVfs, path: &str) -> Result<(), String> {
        run_fuse_future(mkdir_fuse_path(&storage.fuse(), path.as_bytes(), &FuseMkdirPathOptions {
            recursive: true, ..Default::default()
        })).map(|_| ())
    }

    pub(crate) fn seed_file(storage: &MemoryVfs, path: &str, contents: &[u8]) -> Result<(), String> {
        seed_directory(storage, &crate::vfs::dirname_posix_path(path))?;
        run_fuse_future(write_fuse_file(&storage.fuse(), path.as_bytes(), contents, &Default::default()))
    }

    pub(crate) fn contents(storage: &MemoryVfs, path: &str) -> Result<Vec<u8>, String> {
        run_fuse_future(read_fuse_file(&storage.fuse(), path.as_bytes(), &Default::default()))
    }
}

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use crate::vfs::fuse::FuseAttributes;
    use crate::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path, stat_fuse_path};
    use super::*;

    #[test]
    fn integration_state_survives_execution_filesystem_views() {
        use crate::vfs::{FuseMount, MountFuse};

        let (shell, _) = Shell::with_memory_fs();
        let run = |script: &str| {
            let mut fork = shell.clone();
            fork.fs = Arc::new(MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: shell.fs.clone(),
                read_only: false,
            }]).unwrap());
            fork.exec(script).unwrap()
        };
        for script in [
            "op vault create Demo",
            "op item create --vault Demo --category login --title Item password=fixture",
            "gh alias set retained 'repo view'",
        ] {
            let result = run(script);
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
        }
        let secret = run("op read op://Demo/Item/password");
        assert_eq!(secret.exit_code, 0, "{}", secret.stderr);
        assert_eq!(secret.stdout, "fixture\n");
        assert!(run("gh alias list").stdout.contains("retained"));
    }

    #[test]
    fn integration_state_is_private_to_independent_shells_on_the_same_filesystem() {
        let (mut first, _) = Shell::with_memory_fs();
        let mut second = Shell::new(first.fs.clone(), ShellOptions::default());
        for script in [
            "op vault create Private",
            "gh alias set private 'repo view'",
        ] {
            let result = first.exec(script).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
        }
        let vaults = second.exec("op vault list --format=json").unwrap();
        assert_eq!(vaults.exit_code, 0, "{}", vaults.stderr);
        assert_eq!(vaults.stdout, "[]\n");
        assert!(!second.exec("gh alias list").unwrap().stdout.contains("private"));
        assert!(first.exec("op vault list --format=json").unwrap().stdout.contains("Private"));
        assert!(first.exec("gh alias list").unwrap().stdout.contains("private"));
    }

    #[test]
    fn host_cancellation_preserves_preceding_effects_and_stops_later_commands() {
        let (mut shell, fs) = Shell::with_memory_fs();
        let token = CancellationToken::new();
        let stop = token.clone();
        shell.register_command("stop", Arc::new(move |ctx| {
            let wait = ctx.budget().cancel_token.cancelled();
            stop.cancel();
            assert!(ctx.budget().cancel_token.is_cancelled());
            run_fuse_future(wait);
            Ok(crate::CommandResult {
                stdout: String::new(), stderr: String::new(), exit_code: 0,
                cwd: ctx.cwd.clone(), env: Default::default(),
            })
        }));
        for _ in 0..2 {
            let error = shell.exec_cancellable(
                "echo once >> /before; stop; echo later > /after",
                ExecOptions::default(), token.clone(),
            ).unwrap_err();
            assert_eq!(error, "Execution aborted: cancelled");
        }
        assert_eq!(contents(&fs, "/before").unwrap(), b"once\n");
        assert!(contents(&fs, "/after").unwrap_err().starts_with("ENOENT:"));
        assert_eq!(shell.exec("echo fresh").unwrap().stdout, "fresh\n");
        for mode in [BackendMode::Hybrid, BackendMode::TypeScriptOnly] {
            shell.backend.mode = mode;
            assert_eq!(
                shell.exec_cancellable("echo bad >> /before", ExecOptions::default(), CancellationToken::new()).unwrap_err(),
                "Cancellable execution requires the native backend"
            );
        }
        assert_eq!(contents(&fs, "/before").unwrap(), b"once\n");
    }

    #[test]
    fn streamed_execution_uses_session_bindings_limits_and_the_live_filesystem() {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("f() { head -c1; }; set -- saved").unwrap();
        let observed = fs.clone();
        let mut reads = 0;
        let chunks = std::iter::from_fn(move || {
            reads += 1;
            assert_eq!(reads, 1, "an early consumer pulled another chunk");
            assert_eq!(contents(&observed, "/events").unwrap(), b"once\n");
            Some(Ok(b"abc".to_vec()))
        });
        let result = shell
            .exec_with_stream(
                "echo once >> /events; f; keep=$1; sleep 2; echo $SECONDS",
                chunks,
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.used_typescript_bridge
            ),
            (0, "a2\n", false)
        );
        assert_eq!(shell.exec("echo $keep").unwrap().stdout, "saved\n");
        assert_eq!(contents(&fs, "/events").unwrap(), b"once\n");
        shell.set_limits(ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        });
        let err = shell
            .exec_with_stream("f", std::iter::once(Ok(vec![0, 1])))
            .unwrap_err();
        assert!(err.contains("maxInputBytes"), "{err}");
    }

    #[test]
    fn captured_output_reassembles_text_split_across_writes_without_losing_raw_bytes() {
        let (mut shell, _) = Shell::with_memory_fs();
        for cmd in ["tee", "tee >&2"] {
            for bytes in ["界".as_bytes(), "\u{e080}".as_bytes(), &[0xff, 0x80]] {
                let pieces: Vec<_> = bytes.iter().map(|&b| Ok(vec![b])).collect();
                let r = shell.exec_with_stream(cmd, pieces.into_iter()).unwrap();
                let output = if cmd == "tee" { r.stdout } else { r.stderr };
                assert_eq!(output, crate::vfs::bytes_to_stream_string(bytes));
            }
        }
    }

    #[test]
    fn streamed_execution_never_replays_the_script_or_input_in_the_bridge() {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::Hybrid,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_stream(
                "cat >> /events; no-such-command",
                std::iter::once(Ok(vec![b'x'])),
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.used_typescript_bridge),
            (127, false)
        );
        assert_eq!(contents(&fs, "/events").unwrap(), b"x");
        let mut bridge = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::TypeScriptOnly,
                ..Default::default()
            },
        );
        assert!(
            bridge
                .exec_with_stream(
                    "echo bad >> /events",
                    std::iter::from_fn(|| panic!("unexpected pull"))
                )
                .is_err()
        );
        assert_eq!(contents(&fs, "/events").unwrap(), b"x");
    }

    #[test]
    fn per_call_filesystem_owns_reads_writes_and_failures() {
        let (mut shell, default_fs) = Shell::with_memory_fs();
        let external = Arc::new(MemoryVfs::new());
        seed_file(&default_fs, "/input", b"default").unwrap();
        seed_file(&external, "/input", b"external").unwrap();
        let out = shell
            .exec_with_options(
                "cat /input | tee /copy; cat /missing",
                ExecOptions {
                    fs: Some(Arc::new(external.fuse())),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                out.exit_code,
                out.stdout.as_str(),
                out.used_typescript_bridge
            ),
            (1, "external", false)
        );
        assert_eq!(contents(&external, "/copy").unwrap(), b"external");
        assert!(!stat_fuse_path(&default_fs.fuse(), b"/copy", &Default::default()).is_ok());
        assert_eq!(shell.exec("cat /input").unwrap().stdout, "default");
    }

    #[test]
    fn noexec_prevents_writes_on_later_shell_turns() {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("set -n").unwrap();
        let result = shell.exec("echo data > /should-not-exist").unwrap();
        assert_eq!(result.exit_code, 0);
        assert!(!stat_fuse_path(&fs.fuse(), b"/should-not-exist", &Default::default()).is_ok());
    }

    #[test]
    fn positional_arguments_and_exported_functions_survive_shell_turns() {
        let (mut shell, _) = Shell::with_memory_fs();
        shell
            .exec("set -- alpha 'two words'; f() { echo child; }; export -f f")
            .unwrap();
        let second = shell.exec("echo \"$#:$2\"; bash -c f").unwrap();
        assert_eq!(
            (second.exit_code, second.stdout.as_str()),
            (0, "2:two words\nchild\n")
        );
        shell.exec("shift; export -n -f f").unwrap();
        let fourth = shell.exec("echo \"$#:$1\"; bash -c 'type -t f'").unwrap();
        assert_eq!(
            (fourth.exit_code, fourth.stdout.as_str()),
            (1, "1:two words\n")
        );
    }

    #[test]
    fn unit_shell_with_memory_fs_exec_options_and_limits() {
        let (mut shell, vfs) = Shell::with_memory_fs();
        seed_directory(&vfs, "/app").unwrap();
        let mut custom_limits = ShellLimits::default();
        custom_limits.max_loop_iterations = 250;
        shell.set_limits(custom_limits);
        assert_eq!(shell.limits().max_loop_iterations, 250);

        let mut env = BTreeMap::new();
        env.insert("GREETING".into(), "hello".into());
        let res = shell
            .exec_with_options(
                "read line; echo \"$GREETING:$line:$(pwd)\"",
                ExecOptions {
                    cwd: Some("/app".into()),
                    stdin: Some("world\n".into()),
                    timeout_ms: Some(1000),
                    env,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "hello:world:/app\n");
        assert_eq!(shell.cwd(), "/app");
        assert_eq!(
            shell.env().get("GREETING").map(|s| s.as_str()),
            Some("hello")
        );
    }

    #[test]
    fn unit_shell_traps_namerefs_arrays_and_subshell_isolation() {
        let (mut shell, _vfs) = Shell::with_memory_fs();
        let res = shell
            .exec(
                r#"
                declare -A map=([k1]="v1" [k2]="v2")
                declare -n ref=map
                (ref[k1]="subshell_only")
                echo "${ref[k1]}:${ref[k2]}:${#map[@]}"
                "#,
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "v1:v2:2\n");
    }

    #[test]
    fn unit_shell_pipefail_pipestatus_and_getopts() {
        let (mut shell, _vfs) = Shell::with_memory_fs();
        let res = shell
            .exec(
                r#"
                set -o pipefail
                sh -c 'exit 2' | sh -c 'exit 0' | sh -c 'exit 5'
                echo "rc=$? pipe=${PIPESTATUS[*]}"
                "#,
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "rc=5 pipe=2 0 5\n");
    }

    #[test]
    fn unit_shell_persists_cwd_and_env_across_exec_calls() {
        let (mut shell, vfs) = Shell::with_memory_fs();
        seed_directory(&vfs, "/workspace/proj").unwrap();
        shell
            .exec("cd /workspace/proj && export BUILD_ID=42")
            .unwrap();
        let res = shell
            .exec("printf '%s:%s' \"$(pwd)\" \"$BUILD_ID\"")
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "/workspace/proj:42");
    }

    #[test]
    fn unit_native_ls_preserves_long_listing_metadata() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/work").unwrap();
        seed_file(&vfs, "/work/file.txt", b"twelve bytes").unwrap();
        run_fuse_future(setattr_fuse_path(&vfs.fuse(), b"/work/file.txt", &FuseAttributes { mode: Some(0o640), ..Default::default() }, &Default::default())).unwrap();
        run_fuse_future(setattr_fuse_path(&vfs.fuse(), b"/work/file.txt", &FuseAttributes { mtime_ns: Some(0), ..Default::default() }, &Default::default())).unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                cwd: Some("/work".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for flags in ["-l", "-la", "-ld", "-lh"] {
            let result = shell.exec(&format!("ls {flags} file.txt")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                result.stdout, "-rw-r----- 1 0 0 12 Jan  1  1970 file.txt\n",
                "{flags}"
            );
            assert!(result.stderr.is_empty());
        }
        for (flag, columns) in [('g', "1 0"), ('o', "1 0"), ('n', "1 0 0")] {
            let result = shell.exec(&format!("ls -{flag} file.txt")).unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, format!("-rw-r----- {columns} 12 Jan  1  1970 file.txt\n"));
            assert!(result.stderr.is_empty());
        }
        let result = shell.exec("ls -j file.txt").unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stdout.is_empty());
        assert_eq!(result.stderr, "ls: invalid option -- 'j'\n");
    }

    #[test]
    fn unit_native_ls_keeps_plain_listings_and_option_terminators() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/work").unwrap();
        seed_file(&vfs, "/work/-l", b"literal filename").unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                cwd: Some("/work".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("ls -- -l").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "-l\n");
        let result = shell.exec("ls -a").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "-l\n.\n..\n");
    }
}
