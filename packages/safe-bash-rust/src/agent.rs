use crate::fs::{normalize_posix_path, resolve_posix_path};
use crate::shell::{ExecOptions, Shell, ShellOptions};
use crate::vfs::fuse::FuseFileSystem;
use poe_agent_rust::shell_tools::{RetainedOutput, timeout_ms, validate_policy};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellMode {
    Read,
    Edit,
}

impl ShellMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ShellMode::Read => "read",
            ShellMode::Edit => "edit",
        }
    }
}

#[derive(Clone, Default)]
pub struct PoeAgentShellOptions {
    pub cwd: Option<String>,
    pub allowed_paths: Vec<String>,
    pub shell: ShellOptions,
}

#[derive(Clone, Default)]
pub struct AgentRunCommandRequest {
    pub command: String,
    pub cwd: Option<String>,
    pub timeout_seconds: Option<f64>,
    pub run_in_background: bool,
    pub mode: Option<ShellMode>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundStatus {
    pub handle: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub formatted: String,
}

struct BackgroundJob {
    cancel: crate::CancellationToken,
    output: Arc<Mutex<Option<Result<crate::ExecOutput, String>>>>,
    #[cfg(not(target_arch = "wasm32"))]
    task: Option<std::thread::JoinHandle<()>>,
    #[cfg(target_arch = "wasm32")]
    task: crate::background::Task,
}
#[cfg(not(target_arch = "wasm32"))]
impl BackgroundJob {
    fn reap(&mut self) {
        if self
            .task
            .as_ref()
            .is_some_and(std::thread::JoinHandle::is_finished)
            && self.task.take().unwrap().join().is_err()
        {
            *self.output.lock().unwrap() = Some(Err("Background command panicked".into()));
        }
    }
}
impl Drop for BackgroundJob {
    fn drop(&mut self) {
        self.cancel.cancel();
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(task) = self.task.take() {
            let _ = task.join();
        }
        #[cfg(target_arch = "wasm32")]
        self.task.wait();
    }
}

pub struct PoeAgentShellHost {
    shell: Shell,
    default_cwd: String,
    allowed_paths: Vec<String>,
    background_jobs: BTreeMap<String, BackgroundJob>,
    next_handle: usize,
}

impl PoeAgentShellHost {
    pub fn new(fs: Arc<dyn FuseFileSystem>, options: PoeAgentShellOptions) -> Self {
        let default_cwd = options
            .cwd
            .as_deref()
            .or(options.shell.cwd.as_deref())
            .map(normalize_posix_path)
            .unwrap_or_else(|| "/".to_string());
        let allowed_paths = if options.allowed_paths.is_empty() {
            vec![default_cwd.clone()]
        } else {
            options
                .allowed_paths
                .iter()
                .map(|p| resolve_posix_path(&default_cwd, p))
                .collect()
        };
        let mut shell_opts = options.shell;
        shell_opts.cwd = Some(default_cwd.clone());
        let shell = Shell::new(fs, shell_opts);
        Self {
            shell,
            default_cwd,
            allowed_paths,
            background_jobs: BTreeMap::new(),
            next_handle: 0,
        }
    }

    pub fn shell_mut(&mut self) -> &mut Shell {
        &mut self.shell
    }

    fn resolve_allowed_cwd(&self, requested: Option<&str>) -> Result<String, String> {
        let resolved = match requested {
            Some(path) => resolve_posix_path(&self.default_cwd, path),
            None => self.shell.cwd().to_string(),
        };
        let allowed = self.allowed_paths.iter().any(|root| {
            resolved == *root || resolved.starts_with(&format!("{root}/")) || root == "/"
        });
        if !allowed {
            return Err(format!(
                "Working directory \"{resolved}\" is outside allowed paths"
            ));
        }
        Ok(resolved)
    }

    pub fn run_command(&mut self, req: AgentRunCommandRequest) -> Result<String, String> {
        let timeout_ms_f64 = timeout_ms(req.timeout_seconds).map_err(|e| e.to_string())?;
        let mode = req.mode.unwrap_or(ShellMode::Edit);
        let cmd_utf16: Vec<u16> = req.command.encode_utf16().collect();
        if let Some(rejection) = validate_policy(&cmd_utf16, mode.as_str()) {
            return Err(String::from_utf16_lossy(&rejection));
        }

        let effective_cwd = self.resolve_allowed_cwd(req.cwd.as_deref())?;
        if req.run_in_background {
            if self.shell.backend.mode != crate::BackendMode::NativeOnly {
                return Err("Background execution requires the native backend".into());
            }
            #[cfg(not(target_arch = "wasm32"))]
            for job in self.background_jobs.values_mut() {
                job.reap();
            }
            let active = self
                .background_jobs
                .values()
                .filter(|job| job.output.lock().unwrap().is_none())
                .count();
            if active >= self.shell.limits().max_memory_bytes / crate::background::STACK_BYTES {
                return Err(crate::ShellLimits::limit_error(
                    "maxMemoryBytes",
                    self.shell.limits().max_memory_bytes,
                ));
            }
            let mut shell = self.shell.clone();
            let cancel = crate::CancellationToken::new();
            let token = cancel.clone();
            #[cfg(not(target_arch = "wasm32"))]
            {
                let deadline = std::time::Instant::now()
                    + std::time::Duration::from_millis(timeout_ms_f64 as u64);
                shell.backend.sleep_wait = Some(Arc::new(move |ms, cancel| {
                    let remaining = deadline
                        .saturating_duration_since(std::time::Instant::now())
                        .as_millis() as u64;
                    crate::background::sleep(ms.min(remaining), cancel)
                }));
            }
            let output = Arc::new(Mutex::new(None));
            let completed = output.clone();
            let run = move || {
                let result = shell.exec_cancellable(
                    &req.command,
                    ExecOptions {
                        cwd: Some(effective_cwd),
                        timeout_ms: Some(timeout_ms_f64 as u64),
                        ..Default::default()
                    },
                    token,
                );
                let result = result
                    .map(|mut out| {
                        out.stdout = retain_utf16_output(&out.stdout);
                        out.stderr = retain_utf16_output(&out.stderr);
                        out
                    })
                    .map_err(|error| retain_utf16_output(&error));
                *completed.lock().unwrap() = Some(result);
            };
            #[cfg(not(target_arch = "wasm32"))]
            let task = Some(
                std::thread::Builder::new()
                    .name("safe-bash-background".into())
                    .stack_size(crate::background::STACK_BYTES)
                    .spawn(run)
                    .map_err(|error| error.to_string())?,
            );
            #[cfg(target_arch = "wasm32")]
            let task = crate::background::Task::new(run)?;
            self.next_handle += 1;
            let handle = format!("background-{}", self.next_handle);
            self.background_jobs.insert(
                handle.clone(),
                BackgroundJob {
                    cancel,
                    output,
                    task,
                },
            );
            return Ok(handle);
        }
        let exec_res = self.shell.exec_with_options(
            &req.command,
            ExecOptions {
                cwd: Some(effective_cwd),
                timeout_ms: Some(timeout_ms_f64 as u64),
                ..Default::default()
            },
        )?;

        if self.resolve_allowed_cwd(Some(self.shell.cwd())).is_err() {
            let _ = self.shell.exec_with_options(
                "true",
                ExecOptions {
                    cwd: Some(self.default_cwd.clone()),
                    ..Default::default()
                },
            );
        }

        let formatted_stdout = retain_utf16_output(&exec_res.stdout);
        let formatted_stderr = retain_utf16_output(&exec_res.stderr);
        let combined = combine_streams(&formatted_stdout, &formatted_stderr);

        if exec_res.exit_code != 0 {
            if combined.is_empty() {
                return Err(format!(
                    "Command failed with exit code {}",
                    exec_res.exit_code
                ));
            }
            return Err(format!("Command failed: {combined}"));
        }

        Ok(combined)
    }

    pub fn read_background(&mut self, handle: &str) -> Result<BackgroundStatus, String> {
        let job = self
            .background_jobs
            .get_mut(handle)
            .ok_or_else(|| format!("Unknown background command handle: {handle}"))?;
        #[cfg(not(target_arch = "wasm32"))]
        job.reap();
        crate::background::yield_now();
        let output = job.output.lock().unwrap();
        let (status, exit_code, stdout, stderr) = match output.as_ref() {
            None => ("running", None, String::new(), String::new()),
            Some(Ok(out)) => (
                "exited",
                Some(out.exit_code),
                out.stdout.clone(),
                out.stderr.clone(),
            ),
            Some(Err(error)) => (
                "exited",
                Some(if job.cancel.is_cancelled() { 143 } else { 1 }),
                String::new(),
                error.clone(),
            ),
        };
        let mut formatted = format!("Handle: {handle}\nStatus: {status}");
        if let Some(code) = exit_code {
            formatted.push_str(&format!("\nExit code: {code}"));
        }
        formatted.push_str(&format!(
            "\nStdout:\n{}\nStderr:\n{}",
            if stdout.trim().is_empty() {
                "(empty)"
            } else {
                stdout.trim()
            },
            if stderr.trim().is_empty() {
                "(empty)"
            } else {
                stderr.trim()
            }
        ));
        Ok(BackgroundStatus {
            handle: handle.into(),
            status: status.into(),
            exit_code,
            stdout,
            stderr,
            formatted,
        })
    }

    pub fn kill_background(&mut self, handle: &str) -> Result<String, String> {
        let job = self
            .background_jobs
            .get_mut(handle)
            .ok_or_else(|| format!("Unknown background command handle: {handle}"))?;
        if job.output.lock().unwrap().is_some() {
            return Ok(format!("Background command {handle} has already exited."));
        }
        job.cancel.cancel();
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(task) = job.task.take() {
            task.join().map_err(|_| "Background command panicked")?;
        }
        #[cfg(target_arch = "wasm32")]
        job.task.wait();
        Ok(format!("Background command {handle} terminated."))
    }
}

fn retain_utf16_output(text: &str) -> String {
    let mut retained = RetainedOutput::default();
    let units: Vec<u16> = text.encode_utf16().collect();
    retained.append(&units);
    String::from_utf16_lossy(&retained.format())
}

fn combine_streams(stdout: &str, stderr: &str) -> String {
    let out_trimmed = stdout.trim();
    let err_trimmed = stderr.trim();
    match (out_trimmed.is_empty(), err_trimmed.is_empty()) {
        (true, true) => String::new(),
        (false, true) => out_trimmed.to_string(),
        (true, false) => err_trimmed.to_string(),
        (false, false) => format!("{out_trimmed}\n{err_trimmed}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::BackendMode;
    use crate::fs::MemoryVfs;
    use crate::shell::fixtures::{seed_directory, seed_file};

    fn completed(host: &mut PoeAgentShellHost, handle: &str) -> BackgroundStatus {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
        loop {
            let status = host.read_background(handle).unwrap();
            if status.exit_code.is_some() {
                return status;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "background job did not finish"
            );
            std::thread::yield_now();
        }
    }

    #[test]
    fn unit_poe_agent_shell_host_confinement_modes_and_background_jobs() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/workspace/sub").unwrap();
        let mut host = PoeAgentShellHost::new(
            Arc::new(vfs.fuse()),
            PoeAgentShellOptions {
                cwd: Some("/workspace".into()),
                allowed_paths: vec!["/workspace".into()],
                shell: ShellOptions {
                    cwd: Some("/workspace".into()),
                    env: BTreeMap::new(),
                    mode: BackendMode::NativeOnly,
                },
            },
        );
        assert_eq!(ShellMode::Read.as_str(), "read");
        assert_eq!(ShellMode::Edit.as_str(), "edit");

        let out = host
            .run_command(AgentRunCommandRequest {
                command: "echo agent-ok".into(),
                cwd: Some("/workspace/sub".into()),
                timeout_seconds: Some(5.0),
                run_in_background: false,
                mode: Some(ShellMode::Edit),
            })
            .unwrap();
        assert_eq!(out, "agent-ok");

        let escaped = host.run_command(AgentRunCommandRequest {
            command: "pwd".into(),
            cwd: Some("/etc".into()),
            timeout_seconds: Some(5.0),
            run_in_background: false,
            mode: Some(ShellMode::Read),
        });
        assert!(escaped.is_err());

        let handle = host
            .run_command(AgentRunCommandRequest {
                command: "echo bg-task".into(),
                cwd: None,
                timeout_seconds: Some(5.0),
                run_in_background: true,
                mode: Some(ShellMode::Edit),
            })
            .unwrap();
        assert_eq!(handle, "background-1");

        let bg = completed(&mut host, &handle);
        assert_eq!(bg.exit_code, Some(0));
        assert!(bg.stdout.contains("bg-task"));
        assert!(
            host.kill_background(&handle)
                .unwrap()
                .contains("already exited")
        );
        assert!(host.read_background("background-999").is_err());
    }

    #[test]
    fn unit_poe_agent_shell_host_read_mode_and_multiple_background_handles() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/workspace/proj").unwrap();
        seed_file(&vfs, "/workspace/proj/readme.md", b"agent-doc\n").unwrap();
        let mut host = PoeAgentShellHost::new(
            Arc::new(vfs.fuse()),
            PoeAgentShellOptions {
                cwd: Some("/workspace/proj".into()),
                allowed_paths: vec!["/workspace".into()],
                shell: ShellOptions::default(),
            },
        );
        let h1 = host
            .run_command(AgentRunCommandRequest {
                command: "cat readme.md".into(),
                cwd: None,
                timeout_seconds: Some(2.0),
                run_in_background: true,
                mode: Some(ShellMode::Edit),
            })
            .unwrap();
        let h2 = host
            .run_command(AgentRunCommandRequest {
                command: "echo second-bg".into(),
                cwd: None,
                timeout_seconds: Some(2.0),
                run_in_background: true,
                mode: Some(ShellMode::Edit),
            })
            .unwrap();
        assert_eq!(h1, "background-1");
        assert_eq!(h2, "background-2");
        assert!(completed(&mut host, &h1).stdout.contains("agent-doc"));
        assert!(completed(&mut host, &h2).stdout.contains("second-bg"));
    }

    #[test]
    fn unit_poe_agent_shell_host_rejects_unknown_background_handle() {
        let vfs = MemoryVfs::new();
        let mut host =
            PoeAgentShellHost::new(Arc::new(vfs.fuse()), PoeAgentShellOptions::default());
        assert!(host.read_background("background-999").is_err());
        assert!(host.kill_background("background-999").is_err());
    }
}
