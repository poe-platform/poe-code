use super::{CommandInput, absolute_operand, cat_filter, ok_out, stream_file_error};
use crate::commands::CommandWriter;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream};
use crate::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use crate::{ExecutionBudget, ShellLimits};

pub(crate) async fn cmd_cat(
    args: &[String],
    mut stdin: CommandInput<'_>,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter<'_>,
) -> BuiltinOutcome {
    let (files, mut filter) = match cat_filter(args) {
        Ok(parsed) => parsed,
        Err(out) => return out,
    };
    let mut out = ok_out("");
    for file in files {
        let mut writable = true;
        let mut consume = |chunk: &[u8]| {
            writable = filter(chunk, false, &mut |bytes| {
                write(1, &bytes_to_stream_string(bytes), &mut out)
            });
            writable
        };
        let result = if file == "-" {
            stdin.read_stdin(consume)
        } else {
            let path = absolute_operand(cwd, &file);
            read_operand(fs, budget, &path, &mut consume)
                .await
                .map_err(|error| {
                    let reason = if error.contains("; ") {
                        error
                    } else if error.starts_with("EACCES:") {
                        "EACCES: permission denied".into()
                    } else if error.starts_with("ENOTDIR:") {
                        "ENOTDIR: not a directory".into()
                    } else if error.starts_with("EISDIR:") {
                        "EISDIR: illegal operation on a directory".into()
                    } else {
                        error
                    };
                    stream_file_error(reason, "readStream", &path)
                })
        };
        if !writable {
            return out;
        }
        if let Err(error) = result {
            out.exit_code = 1;
            if !write(2, &format!("cat: {error}\n"), &mut out) {
                return out;
            }
        }
    }
    filter(&[], true, &mut |bytes| {
        write(1, &bytes_to_stream_string(bytes), &mut out)
    });
    out
}

async fn read_operand(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    consume: &mut impl FnMut(&[u8]) -> bool,
) -> Result<(), String> {
    let options = FuseReadOptions {
        resolution: budget.fuse_path_options(path)?,
        ..Default::default()
    };
    let mut stream = read_fuse_file_stream(fs, &stream_string_to_bytes(path), &options).await?;
    stream.limit_to_open_size();
    let limit = budget.limits.max_input_bytes;
    let mut available = limit;
    let error = loop {
        if let Err(error) = budget.check_cancelled() {
            break error;
        }
        let Some(chunk) = stream.next() else {
            return Ok(());
        };
        let chunk = chunk?;
        let Some(remaining) = available.checked_sub(chunk.len()) else {
            break budget.record_exceeded(ShellLimits::limit_error("maxInputBytes", limit));
        };
        available = remaining;
        if !consume(&chunk) {
            return stream.close();
        }
    };
    match stream.close() {
        Ok(()) => Err(error),
        Err(cleanup) => Err(format!("{error}; file cleanup failed: {cleanup}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::capture_write;
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse::FuseCreateFlag;
    use crate::vfs::fuse_runtime::{
        OpenFuseOutputOptions, rename_fuse_path, run_fuse_future, write_fuse_file,
    };

    #[test]
    fn cat_reads_the_original_handle_and_size_after_each_output() {
        let fs = MemoryVfs::new().fuse();
        let mut original = vec![b'a'; 65536];
        original.push(0xff);
        run_fuse_future(write_fuse_file(
            &fs,
            b"/input",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let mut first = true;
        let result = run_fuse_future(cmd_cat(
            &["input".into()],
            CommandInput {
                text: &mut String::new(),
                file: None,
            },
            "/",
            &fs,
            &ExecutionBudget::default(),
            &mut |fd, chunk, out| {
                if first && fd == 1 {
                    first = false;
                    run_fuse_future(rename_fuse_path(
                        &fs,
                        b"/input",
                        b"/old",
                        false,
                        &Default::default(),
                    ))
                    .unwrap();
                    run_fuse_future(write_fuse_file(
                        &fs,
                        b"/input",
                        b"replacement",
                        &Default::default(),
                    ))
                    .unwrap();
                    run_fuse_future(write_fuse_file(
                        &fs,
                        b"/old",
                        b"appended",
                        &OpenFuseOutputOptions {
                            flag: FuseCreateFlag::Append,
                            ..Default::default()
                        },
                    ))
                    .unwrap();
                }
                capture_write(fd, chunk, out)
            },
        ));
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(stream_string_to_bytes(&result.stdout), original);
    }

    #[test]
    fn cat_stops_reading_devices_when_the_pipe_closes() {
        let fs = MemoryVfs::new().fuse();
        let mut writes = 0;
        let result = run_fuse_future(cmd_cat(
            &["/dev/zero".into(), "/missing".into()],
            CommandInput {
                text: &mut String::new(),
                file: None,
            },
            "/",
            &fs,
            &ExecutionBudget::default(),
            &mut |fd, chunk, _| {
                assert_eq!(fd, 1);
                assert!(!chunk.is_empty());
                writes += 1;
                false
            },
        ));
        assert_eq!(writes, 1);
        assert!(result.stderr.is_empty());
    }

    #[test]
    fn cat_keeps_output_before_a_later_chunk_exceeds_the_quota() {
        let fs = MemoryVfs::new().fuse();
        let input = vec![b'x'; 65537];
        run_fuse_future(write_fuse_file(&fs, b"/input", &input, &Default::default())).unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: 65536,
                ..Default::default()
            },
            None,
        );
        let result = run_fuse_future(cmd_cat(
            &["/input".into()],
            CommandInput {
                text: &mut String::new(),
                file: None,
            },
            "/",
            &fs,
            &budget,
            &mut capture_write,
        ));
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout.as_bytes(), &input[..65536]);
        assert!(
            budget
                .check_exceeded()
                .unwrap_err()
                .contains("maxInputBytes (65536)")
        );
    }
}
