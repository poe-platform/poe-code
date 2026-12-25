//! Native single-PNG searchable PDF, with atomic publication to the caller's filesystem.
use crate::vfs::fuse::{FuseMutationOptions, FusePublicationOptions};
use crate::vfs::fuse_runtime::{
    FuseReadOptions, read_fuse_file, resolve_fuse_publication_target, run_fuse_future,
};
use crate::{CommandResult, RustCommand};
use poe_tesseract::{Options, cli::PdfAction};
use std::sync::Arc;

pub use poe_tesseract::Limits as OcrmypdfLimits;

#[derive(Default)]
pub struct OcrmypdfOptions {
    pub limits: OcrmypdfLimits,
}

pub fn create_ocrmypdf_command(options: OcrmypdfOptions) -> RustCommand {
    Arc::new(move |ctx| {
        let mut out = CommandResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
            cwd: ctx.cwd.clone(),
            env: ctx.env.clone(),
        };
        let budget = ctx.budget();
        budget.check_cancelled()?;
        let result = (|| -> Result<(), String> {
            // Restrict the native profile before using the shared OCRmyPDF parser.
            let mut args = ctx.args.iter();
            while let Some(arg) = args.next() {
                let (flag, inline) = arg
                    .split_once('=')
                    .map_or((arg.as_str(), false), |(flag, _)| (flag, true));
                match flag {
                    "--quiet" | "-q" | "--help" | "-h" | "--version" | "--" => {}
                    "--output-type"
                    | "--optimize"
                    | "-O"
                    | "--image-dpi"
                    | "--tesseract-pagesegmode"
                    | "--language"
                    | "-l" => {
                        if !inline {
                            args.next();
                        }
                    }
                    _ if arg.starts_with('-') => {
                        return Err(format!("unsupported native OCRmyPDF option: {arg}"));
                    }
                    _ => {}
                }
                if flag == "--" {
                    break;
                }
            }
            let request = match poe_tesseract::cli::parse_ocrmypdf(ctx.args).map_err(|error| {
                out.exit_code = i32::from(error.exit_code);
                error.message
            })? {
                PdfAction::Help => {
                    out.stdout = "Usage: ocrmypdf --output-type pdf --optimize 0 --image-dpi DPI --tesseract-pagesegmode MODE [--quiet] [-l eng] INPUT.png OUTPUT.pdf\nNative English PNG-to-searchable-PDF profile; files use the supplied filesystem.\n".into();
                    return Ok(());
                }
                PdfAction::Version => {
                    out.stdout = "ocrmypdf 16.10.4 (Safe Bash native PNG profile)\n".into();
                    return Ok(());
                }
                PdfAction::Recognize(request) => request,
            };
            if request.language != "eng"
                || request.output_type != "pdf"
                || request.optimize != 0
                || request.image_dpi.is_none()
                || request.input == "-"
                || request.output == "-"
            {
                return Err("native OCRmyPDF requires an English PNG, --image-dpi, --output-type pdf and --optimize 0".into());
            }
            let mut limits = options.limits;
            limits.max_input_bytes = limits.max_input_bytes.min(budget.limits.max_input_bytes);
            limits.max_output_bytes = limits.max_output_bytes.min(budget.remaining_output_bytes());
            let memory = budget.alloc_guard.scope();
            memory
                .reserve(limits.max_input_bytes)
                .map_err(|error| budget.record_exceeded(error))?;
            let input = crate::vfs::resolve_posix_path(ctx.cwd, &request.input);
            let image = run_fuse_future(read_fuse_file(
                ctx.fs,
                &crate::vfs::stream_string_to_bytes(&input),
                &FuseReadOptions {
                    resolution: budget.fuse_path_options(&input)?,
                    max_bytes: Some(limits.max_input_bytes),
                    ..Default::default()
                },
            ))?;
            memory
                .reserve(
                    limits
                        .max_output_bytes
                        .saturating_add(poe_tesseract::ENGLISH.len()),
                )
                .map_err(|error| budget.record_exceeded(error))?;
            let output = crate::vfs::resolve_posix_path(ctx.cwd, &request.output);
            let mut resolution = budget.fuse_path_options(&output)?;
            resolution.follow_final = false;
            let mut target = resolve_fuse_publication_target(
                ctx.fs,
                &crate::vfs::stream_string_to_bytes(&output),
                &resolution,
            )?;
            let result = (|| {
                if let Some(entry) = &target.entry
                    && (entry.stat.metadata.kind != crate::vfs::VfsEntryKind::File
                        || entry.stat.revision.is_none())
                {
                    return Err(
                        "Output must be a regular file with atomic publication support".into(),
                    );
                }
                limits.timeout_ms = limits.timeout_ms.min(
                    budget
                        .remaining_timeout_ms()
                        .unwrap_or(u64::MAX)
                        .min(u64::from(u32::MAX)) as u32,
                );
                let cancelled = || budget.cancel_token.is_cancelled();
                // Bound decoder/PDF pixel storage within the remaining shell allowance.
                limits.max_pixels = limits.max_pixels.min(memory.remaining_bytes() / 16);
                let pdf = {
                    let _pixels = memory
                        .reserve_temporary(limits.max_pixels.saturating_mul(16))
                        .map_err(|error| budget.record_exceeded(error))?;
                    poe_tesseract::image_pdf::recognize_png(
                        &image,
                        &Options {
                            psm: request.psm,
                            dpi: request.image_dpi,
                            limits,
                            cancellation_check: Some(&cancelled),
                            ..Default::default()
                        },
                    )?
                };
                budget.check_cancelled()?;
                budget.add_output_bytes(pdf.len())?;
                let published = run_fuse_future(
                    ctx.fs.publish(
                        target.parent,
                        &target.name,
                        Box::new(super::FuseBytesSource::new(pdf)),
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
                            max_bytes: Some(limits.max_output_bytes as u64),
                            ..Default::default()
                        },
                    ),
                )?;
                ctx.fs.forget(published.entry.ino, 1)
            })();
            let cleanup = target.forget();
            result.and(cleanup)
        })();
        budget.check_cancelled()?;
        if let Err(error) = result {
            if out.exit_code == 0 {
                out.exit_code = 1;
            }
            out.stderr = format!("ocrmypdf: {error}\n");
        }
        Ok(out)
    })
}
