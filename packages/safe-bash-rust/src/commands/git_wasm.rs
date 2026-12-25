use super::*;
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
use crate::vfs::stream_string_to_bytes;

// The full native adapter relies on unwinding to stop Git's infallible APIs.
// WASM instead hashes a bounded SafeFS stream and propagates admission errors.
pub(crate) fn run(
    args: &[String],
    _stdin: &str,
    cwd: &str,
    _env: &BTreeMap<String, String>,
    fs: std::sync::Arc<dyn FuseFileSystem>,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let execute = || -> Result<String, String> {
        let file = match args {
            [command, file] if command == "hash-object" && !file.starts_with('-') => file,
            _ => return Err("WASM Git supports only git hash-object <file>".into()),
        };
        budget.check_cancelled()?;
        let path = crate::vfs::path::absolute_operand(cwd, file);
        let options = FuseReadOptions {
            resolution: budget.fuse_path_options(&path)?,
            chunk_size: Some(64 * 1024),
            ..Default::default()
        };
        let mut stream = run_fuse_future(read_fuse_file_stream(
            fs.as_ref(),
            &stream_string_to_bytes(&path),
            &options,
        ))?;
        stream.limit_to_open_size();
        let size = stream
            .regular_file_size
            .ok_or("hash-object requires a regular file")?;
        if size > budget.limits.max_input_bytes as u64 {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        let memory = budget.alloc_guard.scope();
        memory
            .reserve((size.min(64 * 1024) as usize).saturating_add(4096))
            .map_err(|message| budget.record_exceeded(message))?;
        let mut hash = git_rust::utils::Sha1::new();
        hash.update(format!("blob {size}\0").as_bytes());
        let mut read = 0u64;
        for chunk in stream {
            budget.tick_loop()?;
            let chunk = chunk?;
            read += chunk.len() as u64;
            hash.update(&chunk);
        }
        if read != size {
            return Err("file size changed while hashing".into());
        }
        budget.check_cancelled()?;
        Ok(format!("{}\n", hash.finalize_hex()))
    };
    match execute() {
        Ok(stdout) => BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        },
        Err(message) => BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("git: {message}\n"),
            exit_code: 1,
        },
    }
}
