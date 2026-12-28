//! Native English PNG-to-stdout OCR over the caller's filesystem.
use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
use crate::{CommandResult, RustCommand};
use poe_tesseract::{Model, Options, cli::Action};
use std::sync::Arc;

pub use poe_tesseract::Limits as TesseractLimits;

#[derive(Default)]
pub struct TesseractOptions {
    pub limits: TesseractLimits,
    /// English traineddata bytes; otherwise use the bundled English model.
    pub model: Option<Vec<u8>>,
}

/// Override the native command's bounds or supply an English model in memory.
pub fn create_tesseract_command(options: TesseractOptions) -> RustCommand {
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
            if ctx.args.len() == 1 && matches!(ctx.args[0].as_str(), "--help" | "-h") {
                out.stdout = "Usage: tesseract INPUT.png stdout --psm 7 [-l eng] [--tessdata-dir DIR] [--dpi DPI]\nNative English PNG-to-stdout profile. Models and images use the supplied filesystem.\n".into();
                return Ok(());
            }
            let request = match poe_tesseract::cli::parse_tesseract(ctx.args)? {
                Action::Recognize(request) => request,
                Action::Version => {
                    out.stdout = format!("tesseract {}\n", poe_tesseract::version());
                    return Ok(());
                }
                _ => return Err("unsupported action in the native PNG-to-stdout profile".into()),
            };
            if request.language != "eng"
                || request.psm != 7
                || !matches!(request.output.as_str(), "stdout" | "-")
                || !request.config.is_empty()
                || request.config_files.iter().any(|name| name != "txt")
                || request.user_words.is_some()
                || request.user_patterns.is_some()
                || matches!(request.input.as_str(), "stdin" | "-")
            {
                return Err(
                    "native OCR supports an English PNG file to stdout with --psm 7".into(),
                );
            }
            let memory = budget.alloc_guard.scope();
            // Read windows and retained byte buffers share the caller's allowance.
            // The native decoder/model allocations retain the engine's own bounds.
            let read = |name: &str, maximum: usize, kind: &str| -> Result<Vec<u8>, String> {
                let path = crate::vfs::resolve_posix_path(ctx.cwd, name);
                let maximum = maximum.min(budget.limits.max_input_bytes);
                let chunk_size = maximum.saturating_add(1).min(65536);
                let _window = memory
                    .reserve_temporary(chunk_size)
                    .map_err(|error| budget.record_exceeded(error))?;
                let mut bytes = Vec::new();
                let read_error = |error: String| {
                    if error.starts_with("EFBIG:") {
                        format!("OCR {kind} byte limit exceeded")
                    } else {
                        error
                    }
                };
                let stream = run_fuse_future(read_fuse_file_stream(
                    ctx.fs,
                    &crate::vfs::stream_string_to_bytes(&path),
                    &FuseReadOptions {
                        resolution: budget.fuse_path_options(&path)?,
                        max_bytes: Some(maximum),
                        chunk_size: Some(chunk_size),
                        ..Default::default()
                    },
                ))
                .map_err(read_error)?;
                for chunk in stream {
                    budget.check_cancelled()?;
                    let chunk = chunk.map_err(read_error)?;
                    // Resizing can retain the old buffer while allocating its replacement.
                    memory
                        .reserve(chunk.len().saturating_mul(2))
                        .map_err(|error| budget.record_exceeded(error))?;
                    bytes
                        .try_reserve_exact(chunk.len())
                        .map_err(|_| "cannot allocate OCR input")?;
                    bytes.extend_from_slice(&chunk);
                }
                Ok(bytes)
            };
            let image = read(&request.input, options.limits.max_input_bytes, "input")?;
            // Keep this native capability explicit; other formats and renderers
            // remain the responsibility of the existing full Tesseract command.
            if !image.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err("Invalid OCR image: expected PNG".into());
            }
            let model_file = request
                .tessdata_dir
                .as_ref()
                .or_else(|| {
                    ctx.env
                        .get("TESSDATA_PREFIX")
                        .filter(|path| !path.is_empty())
                })
                .map(|directory| {
                    read(
                        &format!("{directory}/eng.traineddata"),
                        options.limits.max_model_bytes,
                        "model",
                    )
                })
                .transpose()?;
            let model = model_file
                .as_deref()
                .or(options.model.as_deref())
                .unwrap_or_else(|| poe_tesseract::english_model());
            if model_file.is_none() {
                memory
                    .reserve(model.len())
                    .map_err(|error| budget.record_exceeded(error))?;
            }
            let mut limits = options.limits;
            limits.max_input_bytes = limits.max_input_bytes.min(budget.limits.max_input_bytes);
            limits.max_output_bytes = limits.max_output_bytes.min(budget.remaining_output_bytes());
            limits.timeout_ms = limits.timeout_ms.min(
                budget
                    .remaining_timeout_ms()
                    .unwrap_or(u64::MAX)
                    .min(u64::from(u32::MAX)) as u32,
            );
            memory
                .reserve(limits.max_output_bytes)
                .map_err(|error| budget.record_exceeded(error))?;
            let result = poe_tesseract::recognize(
                &image,
                &Options {
                    model: Model {
                        language: "eng",
                        data: model,
                    },
                    psm: request.psm,
                    oem: request.oem,
                    dpi: request.dpi,
                    input_name: Some(&request.input),
                    limits,
                    ..Default::default()
                },
            )?;
            budget.check_cancelled()?;
            out.stdout = result.text;
            out.stderr = result.diagnostics;
            Ok(())
        })();
        budget.check_cancelled()?;
        if let Err(error) = result {
            out.exit_code = 1;
            out.stderr = format!("tesseract: {error}\n");
        }
        Ok(out)
    })
}
