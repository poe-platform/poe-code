//! Native RGB8 PNG inversion, compiled into the Rust shell.
use crate::ExecutionBudget;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::{FuseFileSystem, FuseMutationOptions, FusePublicationOptions};
use crate::vfs::fuse_runtime::{
    FuseReadOptions, read_fuse_file, resolve_fuse_publication_target, run_fuse_future,
};
use mcp_protocol_rust::cooperate::{block_on, yield_now};
use std::future::{Future, poll_fn};
use std::pin::pin;
use terminal_png_rust::{image_header::Png, png};

const HELP: &str = "Usage: vips invert INPUT OUTPUT.png\nNative profile: 8-bit RGB PNG files without transparency. Other operations, formats and options are unsupported.\n";

pub(super) fn execute(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let result = (|| -> Result<String, String> {
        budget.check_cancelled()?;
        if args.len() == 1 && args[0] == "--help" {
            return Ok(HELP.into());
        }
        let [operation, input, output] = args else {
            return Err(HELP.trim().into());
        };
        if operation != "invert" {
            return Err(format!(
                "Unsupported operation: {operation}; only invert is supported"
            ));
        }
        if [input, output]
            .iter()
            .any(|path| path.is_empty() || path.starts_with('-') || path.contains(['[', ']']))
            || !output
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("png"))
        {
            return Err("Expected literal input and output filenames with a .png output; options are unsupported".into());
        }
        let input = crate::vfs::path::absolute_operand(cwd, input);
        let output = crate::vfs::path::absolute_operand(cwd, output);
        let memory = budget.alloc_guard.scope();
        // Bound collection before allocating, including Vec growth while reading.
        let bytes = run_fuse_future(read_fuse_file(
            fs,
            &crate::vfs::stream_string_to_bytes(&input),
            &FuseReadOptions {
                resolution: budget.fuse_path_options(&input)?,
                max_bytes: Some(
                    budget
                        .limits
                        .max_input_bytes
                        .min(memory.remaining_bytes() / 2),
                ),
                ..Default::default()
            },
        ))?;
        memory.reserve(bytes.capacity())?;
        let transform = async {
            let header = Png::read_async(&bytes, |_| Ok(())).await?;
            let ihdr = header.ihdr.ok_or("Invalid PNG header")?;
            if ihdr[8..10] != [8, 2] || header.transparency.is_some() {
                return Err("Only 8-bit RGB PNG input without transparency is supported".to_owned());
            }
            let width = u32::from_be_bytes(ihdr[..4].try_into().unwrap()) as usize;
            let height = u32::from_be_bytes(ihdr[4..8].try_into().unwrap()) as usize;
            let count = width
                .checked_mul(height)
                .filter(|&n| n > 0)
                .ok_or("Invalid PNG dimensions")?;
            // Covers decoded pixels, inflated scanlines and their allocation growth,
            // RGB output scanlines, compression/framing space and codec workspace.
            memory.reserve(
                count
                    .checked_mul(16)
                    .and_then(|n| n.checked_add(1 << 20))
                    .ok_or("PNG memory limit exceeded")?,
            )?;
            let image = png::decode_async(&bytes, (count * 4).max(bytes.len())).await?;
            let mut raw = Vec::with_capacity((width * 3 + 1) * height);
            for row in image.pixels.chunks(width) {
                raw.push(0);
                for pixel in row {
                    raw.extend([255 - pixel[0], 255 - pixel[1], 255 - pixel[2]]);
                }
                yield_now().await;
            }
            drop(image);
            let compressed = png::deflate_owned_async(raw).await;
            let mut prefix = bytes[..33].to_vec();
            prefix[28] = 0; // Output scanlines are not interlaced.
            let crc = png::crc32(&prefix[12..29]);
            prefix[29..33].copy_from_slice(&crc.to_be_bytes());
            Ok::<_, String>(png::finish_png(prefix, compressed))
        };
        let mut transform = pin!(transform);
        let rendered = block_on(poll_fn(|cx| {
            // Check every cooperative decode, inversion and compression batch.
            if let Err(error) = budget.tick_loop() {
                return std::task::Poll::Ready(Err(error));
            }
            transform.as_mut().poll(cx)
        }))?;
        let mut resolution = budget.fuse_path_options(&output)?;
        resolution.follow_final = false;
        let mut target = resolve_fuse_publication_target(
            fs,
            &crate::vfs::stream_string_to_bytes(&output),
            &resolution,
        )?;
        let publication = (|| {
            if let Some(entry) = &target.entry
                && (entry.stat.metadata.kind != crate::vfs::VfsEntryKind::File
                    || entry.stat.revision.is_none())
            {
                return Err("Output must be a regular file with atomic publication support".into());
            }
            budget.check_cancelled()?;
            budget.add_output_bytes(rendered.len())?;
            let published = run_fuse_future(
                fs.publish(
                    target.parent,
                    &target.name,
                    Box::new(crate::commands::FuseBytesSource::new(rendered)),
                    &FusePublicationOptions {
                        mutation: FuseMutationOptions {
                            operation: resolution.operation,
                            ancestors: &target.ancestors,
                            ..Default::default()
                        },
                        expected: target
                            .entry
                            .as_ref()
                            .and_then(|entry| entry.stat.revision.clone()),
                        mode: target
                            .entry
                            .as_ref()
                            .map(|entry| entry.stat.metadata.mode & 0o7777),
                        max_bytes: Some(budget.limits.max_output_bytes as u64),
                        ..Default::default()
                    },
                ),
            )?;
            fs.forget(published.entry.ino, 1)
        })();
        let cleanup = target.forget();
        publication.and(cleanup)?;
        Ok(String::new())
    })();
    match result {
        Ok(stdout) => BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        },
        Err(error) => BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("vips: {error}\n"),
            exit_code: 1,
        },
    }
}
