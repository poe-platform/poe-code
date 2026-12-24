use super::*;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::*;
use crate::vfs::{VfsEntryKind, bytes_to_stream_string, stream_string_to_bytes};
use git_rust::fs::{FileStat, FileSystem, FsError, NodeKind};

struct GitFuse {
    fs: std::sync::Arc<dyn FuseFileSystem>,
    budget: ExecutionBudget,
    memory: std::sync::Arc<crate::budget::alloc::AllocationScope>,
    mask: u32,
}

impl std::fmt::Debug for GitFuse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("GitFuse")
    }
}

fn error(message: String) -> FsError {
    let code = message.split(':').next().unwrap_or("EIO");
    if matches!(
        code,
        "EACCES" | "EPERM" | "EROFS" | "ENOSPC" | "EDQUOT" | "ECANCELED"
    ) {
        git_rust::execution::abort(message);
    }
    FsError::new(code, message.clone())
}

impl FileSystem for GitFuse {
    fn stat(&self, path: &str, follow: bool) -> Result<FileStat, FsError> {
        let mut options = self.budget.fuse_path_options(path).map_err(error)?;
        options.follow_final = follow;
        let mut entry =
            resolve_fuse_path(self.fs.as_ref(), &stream_string_to_bytes(path), &options)
                .map_err(error)?;
        let stat = &entry.entry.stat;
        let metadata = &stat.metadata;
        let kind = match metadata.kind {
            VfsEntryKind::File => NodeKind::File,
            VfsEntryKind::Directory => NodeKind::Directory,
            VfsEntryKind::Symlink => NodeKind::Symlink,
            _ => {
                return Err(FsError::new(
                    "ENOTSUP",
                    "Git requires regular files, directories or symlinks",
                ));
            }
        };
        let ns = |value: Option<i128>, ms: f64| value.unwrap_or((ms * 1_000_000.0) as i128);
        let mtime = ns(stat.mtime_ns, metadata.mtime_ms);
        let ctime = ns(
            stat.ctime_ns,
            metadata.ctime_ms.unwrap_or(metadata.mtime_ms),
        );
        let result = FileStat {
            kind,
            mode: metadata.mode,
            size: metadata.size,
            ino: entry.entry.ino.id,
            dev: entry.entry.ino.scope,
            uid: metadata.uid.unwrap_or(0),
            gid: metadata.gid.unwrap_or(0),
            mtime_seconds: mtime.div_euclid(1_000_000_000) as u32,
            mtime_nanoseconds: mtime.rem_euclid(1_000_000_000) as u32,
            ctime_seconds: ctime.div_euclid(1_000_000_000) as u32,
            ctime_nanoseconds: ctime.rem_euclid(1_000_000_000) as u32,
        };
        entry.forget().map_err(error)?;
        Ok(result)
    }

    fn read_file(&self, path: &str) -> Result<Vec<u8>, FsError> {
        let stat = self.stat(path, true)?;
        if stat.kind != NodeKind::File {
            return Err(FsError::eisdir(path));
        }
        if stat.size > self.budget.limits.max_input_bytes as u64 {
            return Err(error(self.budget.record_exceeded(
                crate::ShellLimits::limit_error(
                    "maxInputBytes",
                    self.budget.limits.max_input_bytes,
                ),
            )));
        }
        // Retain admission for Git's input, parsed records and object/index copies.
        self.memory
            .reserve((stat.size as usize).saturating_mul(16).saturating_add(1024))
            .map_err(|message| error(self.budget.record_exceeded(message)))?;
        run_fuse_future(read_fuse_file(
            self.fs.as_ref(),
            &stream_string_to_bytes(path),
            &FuseReadOptions {
                resolution: self.budget.fuse_path_options(path).map_err(error)?,
                max_bytes: Some(stat.size as usize),
                ..Default::default()
            },
        ))
        .map_err(error)
    }

    fn write_file(&self, path: &str, bytes: &[u8], mode: u32) -> Result<(), FsError> {
        let options = OpenFuseOutputOptions {
            resolution: self.budget.fuse_path_options(path).map_err(error)?,
            mode: Some(mode & 0o777 & !self.mask),
            ..Default::default()
        };
        self.budget.add_output_bytes(bytes.len()).map_err(error)?;
        run_fuse_future(write_fuse_file(
            self.fs.as_ref(),
            &stream_string_to_bytes(path),
            bytes,
            &options,
        ))
        .map_err(error)
    }

    fn mkdir(&self, path: &str) -> Result<(), FsError> {
        run_fuse_future(mkdir_fuse_path(
            self.fs.as_ref(),
            &stream_string_to_bytes(path),
            &FuseMkdirPathOptions {
                resolution: self.budget.fuse_path_options(path).map_err(error)?,
                mode: Some(0o777 & !self.mask),
                ..Default::default()
            },
        ))
        .map(|_| ())
        .map_err(error)
    }

    fn remove(&self, path: &str, directory: bool) -> Result<(), FsError> {
        let options = self.budget.fuse_path_options(path).map_err(error)?;
        if directory {
            run_fuse_future(rmdir_fuse_path(
                self.fs.as_ref(),
                &stream_string_to_bytes(path),
                None,
                &options,
            ))
            .map_err(error)
        } else {
            run_fuse_future(remove_fuse_path(
                self.fs.as_ref(),
                &stream_string_to_bytes(path),
                &FuseRemovePathOptions {
                    resolution: options,
                    ..Default::default()
                },
            ))
            .map_err(error)
        }
    }

    fn readdir(&self, path: &str) -> Result<Vec<String>, FsError> {
        let options = FuseReadDirectoryOptions {
            resolution: self.budget.fuse_path_options(path).map_err(error)?,
            max_entries: Some(self.budget.limits.max_filesystem_operations),
            max_bytes: Some(self.memory.remaining_bytes()),
        };
        let mut names = Vec::new();
        for entry in
            iterate_fuse_directory(self.fs.as_ref(), &stream_string_to_bytes(path), &options)
                .map_err(error)?
        {
            let entry = entry.map_err(error)?;
            self.memory
                .reserve(entry.name.len().saturating_mul(16).saturating_add(1024))
                .map_err(|message| error(self.budget.record_exceeded(message)))?;
            names.push(bytes_to_stream_string(&entry.name));
        }
        names.sort();
        Ok(names)
    }

    fn symlink(&self, target: &str, path: &str) -> Result<(), FsError> {
        run_fuse_future(symlink_fuse_path(
            self.fs.as_ref(),
            &stream_string_to_bytes(target),
            &stream_string_to_bytes(path),
            &self.budget.fuse_path_options(path).map_err(error)?,
        ))
        .map_err(error)
    }

    fn readlink(&self, path: &str) -> Result<Vec<u8>, FsError> {
        let mut options = self.budget.fuse_path_options(path).map_err(error)?;
        options.follow_final = false;
        let mut entry =
            resolve_fuse_path(self.fs.as_ref(), &stream_string_to_bytes(path), &options)
                .map_err(error)?;
        let result = self.fs.readlink(entry.entry.ino, &options.operation);
        let cleanup = entry.forget();
        let bytes = result
            .and_then(|bytes| cleanup.map(|_| bytes))
            .map_err(error)?;
        self.memory
            .reserve(bytes.len())
            .map_err(|message| error(self.budget.record_exceeded(message)))?;
        Ok(bytes)
    }
}

struct Limits {
    budget: ExecutionBudget,
    memory: std::sync::Arc<crate::budget::alloc::AllocationScope>,
}
impl git_rust::execution::ExecutionLimits for Limits {
    fn check(&self) -> Result<(), String> {
        self.budget.tick_loop()
    }
    fn reserve(&self, bytes: usize) -> Result<(), String> {
        self.memory
            .reserve(bytes)
            .map_err(|message| self.budget.record_exceeded(message))
    }
    fn remaining_memory(&self) -> usize {
        self.memory.remaining_bytes()
    }
}

struct NoNetwork;
impl git_rust::HttpClient for NoNetwork {
    fn request(
        &self,
        _: git_rust::GitHttpRequest,
    ) -> Result<git_rust::GitHttpResponse, git_rust::GitError> {
        Err(git_rust::GitError::internal(
            "network Git operations are unavailable in native Safe Bash",
        ))
    }
}

pub(crate) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: std::sync::Arc<dyn FuseFileSystem>,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let execute = || -> Result<BuiltinOutcome, String> {
        budget.check_cancelled()?;
        let memory = budget.alloc_guard.scope();
        memory.reserve(4096usize.saturating_add(stdin.len().saturating_mul(16)))?;
        let limits = std::sync::Arc::new(Limits {
            budget: budget.clone(),
            memory: memory.clone(),
        });
        let backend = std::sync::Arc::new(GitFuse {
            fs,
            budget: budget.clone(),
            memory,
            mask: env
                .get("\0umask")
                .and_then(|value| u32::from_str_radix(value, 8).ok())
                .unwrap_or(0o022),
        });
        let git = git_rust::MemoryFs::with_filesystem(backend);
        let _environment = git_rust::environment::EnvironmentScope::new(env.clone());
        let input = stream_string_to_bytes(stdin);
        let result = git_rust::execution::with_limits(limits, || {
            git_rust::execute_git_cli_with_input(
                &git,
                cwd,
                &args.iter().map(String::as_str).collect::<Vec<_>>(),
                &NoNetwork,
                &input,
            )
        })?;
        budget.check_cancelled()?;
        Ok(BuiltinOutcome {
            exit_code: result.exit_code,
            stdout: result
                .stdout_bytes
                .map(|bytes| bytes_to_stream_string(&bytes))
                .unwrap_or(result.stdout),
            stderr: result.stderr,
        })
    };
    execute().unwrap_or_else(|message| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("git: {message}\n"),
        exit_code: 1,
    })
}
