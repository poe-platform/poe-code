//! Native `mutool draw` PDF-to-PNG profile, compiled into the Rust shell.
use super::pdf_reader::{self, PageSource, RasterBackend, RasterOptions};
use crate::ExecutionBudget;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::{FuseFileSystem, FuseMutationOptions, FusePublicationOptions};
use crate::vfs::fuse_runtime::{resolve_fuse_publication_target, run_fuse_future};

const HELP: &str = "Usage: mutool draw -N [-q] -F png -o OUTPUT INPUT.pdf [PAGE]\nNative profile: one PDF page at 72 DPI, without ICC color management.\nFor multi-page PDFs, select one page by its positive page number.\n";

pub(super) fn execute(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let result = (|| -> Result<BuiltinOutcome, String> {
        budget.check_cancelled()?;
        if args.len() == 1 && matches!(args[0].as_str(), "-h" | "--help") {
            return Ok(super::ok_out(HELP));
        }
        let mut args = args.iter();
        if args.next().map(String::as_str) != Some("draw") {
            return Err(HELP.trim().into());
        }
        let (mut no_icc, mut quiet, mut png) = (false, false, false);
        let (mut output, mut input, mut page) = (None, None, None);
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "-N" => no_icc = true,
                "-q" => quiet = true,
                "-F" => {
                    if args.next().map(String::as_str) != Some("png") {
                        return Err("Native draw supports only -F png".into());
                    }
                    png = true;
                }
                "-o" => output = Some(args.next().ok_or("Missing output filename")?),
                _ if !arg.starts_with('-') && input.is_none() => input = Some(arg),
                _ if !arg.starts_with('-') && page.is_none() => {
                    page = Some(
                        arg.parse::<usize>()
                            .ok()
                            .filter(|p| *p > 0)
                            .ok_or("Select a single positive page number")?,
                    );
                }
                _ => return Err(format!("Unsupported argument: {arg}")),
            }
        }
        let (true, true, Some(input), Some(output)) = (no_icc, png, input, output) else {
            return Err(HELP.trim().into());
        };
        if output.is_empty() || output == "-" || output.contains('%') {
            return Err("Native draw requires a literal output filename".into());
        }
        let input_path = crate::vfs::path::absolute_operand(cwd, input);
        let output_path = crate::vfs::path::absolute_operand(cwd, output);
        let memory = budget.alloc_guard.scope();
        let bytes = pdf_reader::collect_operand(fs, budget, &memory, &input_path)?;
        if pdf_reader::header_version(&bytes).is_none() {
            return Err("Invalid PDF header".into());
        }
        let mut source = PageSource::open(
            &bytes,
            "",
            false,
            Some(memory.clone()),
            &budget.limits,
            None,
        )?;
        if page.is_none() && source.len() != 1 {
            return Err("Native draw requires a page number for a multi-page PDF".into());
        }
        let page = page.unwrap_or(1);
        if page > source.len() {
            return Err("Page number is outside the document".into());
        }
        budget.check_cancelled()?;
        let rendered = source.raster(
            page,
            &RasterOptions {
                tiff: None,
                jpeg: None,
                backend: RasterBackend::Cairo,
                format: "PNG",
                color: "rgb",
                transparent: false,
                antialias: true,
                text_aa: true,
                overprint: false,
                thin_line_mode: "none",
                hide_text: false,
                dpi: [72., 72.],
                paper: None,
                scale: [0; 3],
                scale_before_rotation: false,
                crop: [0.; 4],
                cropbox: true,
                hide_annotations: false,
                limit: budget.limits.max_input_bytes,
            },
        );
        budget.check_cancelled()?;
        if memory.failed() {
            return Err("PDF working-memory byte limit exceeded".into());
        }
        let rendered =
            rendered.ok_or("PDF raster limit or invalid or unsupported content stream")?;
        let progress = if quiet {
            String::new()
        } else {
            format!("page {input} {page}\n")
        };
        if rendered.len().saturating_add(progress.len()) > budget.remaining_output_bytes() {
            return Err("PDF output byte limit exceeded".into());
        }

        // Publish only a completed render. Quotas, cancellation and conflicts must
        // leave an existing destination intact, including caller-owned SafeFS.
        let mut resolution = budget.fuse_path_options(&output_path)?;
        resolution.follow_final = false;
        let mut target = resolve_fuse_publication_target(
            fs,
            &crate::vfs::stream_string_to_bytes(&output_path),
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
            let published = run_fuse_future(fs.publish(
                target.parent,
                &target.name,
                Box::new(crate::commands::FuseBytesSource::new(rendered)),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions {
                        operation: resolution.operation,
                        ancestors: &target.ancestors,
                        ..Default::default()
                    },
                    expected: target.entry.as_ref().and_then(|e| e.stat.revision.clone()),
                    mode: target.entry.as_ref().map(|e| e.stat.metadata.mode & 0o7777),
                    max_bytes: Some(budget.limits.max_output_bytes as u64),
                    ..Default::default()
                },
            ))?;
            fs.forget(published.entry.ino, 1)
        })();
        let cleanup = target.forget();
        publication.and(cleanup)?;
        Ok(BuiltinOutcome {
            stdout: String::new(),
            stderr: progress,
            exit_code: 0,
        })
    })();
    result.unwrap_or_else(|error| super::err_out(&format!("mutool: {error}\n"), 1))
}
