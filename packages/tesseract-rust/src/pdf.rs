//! Add a searchable text layer while retaining original PDF pages and resources.
#[path = "pdf_image.rs"]
mod image_input;
#[path = "pdf_optimize.rs"]
mod optimization;
#[path = "pdf_redo.rs"]
mod redo;
use crate::pdf_preprocess;
use crate::{Limits, Options, Recognition, recognize, remaining_time, validate_options};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use safe_bash_rust::commands::archive::cmd_pdftoppm;
use safe_bash_rust::vfs::fuse_runtime::{
    FuseReadOptions, read_fuse_file, remove_fuse_path, run_fuse_future, write_fuse_file,
};
use safe_bash_rust::{ExecutionBudget, MemoryVfs, MemoryVfsLimits, ShellLimits};
use std::{collections::BTreeMap, fmt::Write, sync::Arc, time::Instant};

pub struct PdfOptions {
    pub skip_text: bool,
    pub max_pages: usize,
    pub force_ocr: bool,
    pub deskew: bool,
    pub redo_ocr: bool,
    pub pages: Option<String>,
    pub rotate_pages: bool,
    pub rotate_pages_threshold: f32,
    pub clean: bool,
    pub clean_final: bool,
    pub remove_background: bool,
    pub oversample: u32,
    pub image_dpi: Option<u32>,
    pub output_type: String,
    pub optimize: u8,
    pub jpeg_quality: u8,
    pub png_quality: u8,
    pub jbig2_lossy: bool,
    pub jbig2_page_group_size: u16,
    pub jbig2_threshold: f32,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
}
impl Default for PdfOptions {
    fn default() -> Self {
        Self {
            skip_text: false,
            max_pages: 100,
            force_ocr: false,
            deskew: false,
            redo_ocr: false,
            pages: None,
            rotate_pages: false,
            rotate_pages_threshold: 15.,
            clean: false,
            clean_final: false,
            remove_background: false,
            oversample: 0,
            image_dpi: None,
            output_type: "pdfa".into(),
            optimize: 1,
            jpeg_quality: 0,
            png_quality: 0,
            jbig2_lossy: false,
            jbig2_page_group_size: 0,
            jbig2_threshold: 0.85,
            title: None,
            author: None,
            subject: None,
            keywords: None,
        }
    }
}

#[derive(Debug)]
pub struct PdfRecognition {
    pub pdf: Vec<u8>,
    pub text: String,
    pub pages: usize,
}

pub fn recognize_pdf(
    bytes: &[u8],
    options: &Options<'_>,
    pdf_options: &PdfOptions,
) -> Result<PdfRecognition, String> {
    let sublanguages = crate::resolved_sublanguages(options)?;
    let options = &Options {
        sublanguages: &sublanguages,
        ..*options
    };
    validate_options(options)?;
    let started = Instant::now();
    if bytes.len() > options.limits.max_input_bytes {
        return Err("PDF input byte limit exceeded".into());
    }
    if pdf_options.max_pages == 0 {
        return Err("PDF page limit must be positive".into());
    }
    crate::cli::validate_optimization(
        pdf_options.optimize,
        pdf_options.jpeg_quality,
        pdf_options.png_quality,
        pdf_options.jbig2_lossy,
        pdf_options.jbig2_page_group_size,
        pdf_options.jbig2_threshold,
    )?;
    if pdf_options.oversample > 5000
        || pdf_options.optimize > 3
        || pdf_options
            .image_dpi
            .is_some_and(|dpi| dpi == 0 || dpi > 5000)
    {
        return Err("Invalid PDF OCR resolution or optimization level".into());
    }
    if [
        pdf_options.skip_text,
        pdf_options.force_ocr,
        pdf_options.redo_ocr,
    ]
    .into_iter()
    .filter(|v| *v)
    .count()
        > 1
    {
        return Err("Choose only one existing-text mode".into());
    }

    if pdf_options.redo_ocr
        && (pdf_options.deskew || pdf_options.clean_final || pdf_options.remove_background)
    {
        return Err(
            "Redo OCR cannot be combined with deskew, final cleaning or background removal".into(),
        );
    }
    if !pdf_options.rotate_pages_threshold.is_finite() || pdf_options.rotate_pages_threshold < 0. {
        return Err("Orientation confidence threshold must be finite and nonnegative".into());
    }
    let selected = pdf_options
        .pages
        .as_deref()
        .map(crate::cli::page_ranges)
        .transpose()?;
    let is_selected = |number| {
        selected.as_ref().is_none_or(|ranges| {
            ranges
                .iter()
                .any(|&(first, last)| (first..=last).contains(&number))
        })
    };
    let archival = match pdf_options.output_type.as_str() {
        "auto" | "pdfa" | "pdfa-2" => Some(2),
        "pdfa-1" => Some(1),
        "pdfa-3" => Some(3),
        "pdf" | "none" => None,
        _ => return Err("Invalid PDF output type".into()),
    };
    let internal_bytes = options
        .limits
        .max_input_bytes
        .max(options.limits.max_pixels.saturating_mul(4));
    let converted;
    let bytes = if matches!(
        image::guess_format(bytes),
        Ok(image::ImageFormat::Png | image::ImageFormat::Jpeg)
    ) {
        let mut image_doc = image_input::document(bytes, options, pdf_options.image_dpi)?;
        let mut output = PdfOutput {
            bytes: Vec::new(),
            remaining: internal_bytes,
        };
        image_doc.save_to(&mut output).map_err(|e| e.to_string())?;
        converted = output.bytes;
        converted.as_slice()
    } else {
        bytes
    };
    remaining_time(options, started)?;
    let mut doc = Document::load_mem(bytes).map_err(|e| format!("Invalid PDF: {e}"))?;
    if doc.is_encrypted() {
        return Err("Encrypted PDFs must be decrypted before OCR".into());
    }
    let pages = doc.get_pages();
    if pages.is_empty() || pages.len() > pdf_options.max_pages {
        return Err("PDF page limit exceeded or document has no pages".into());
    }
    let redo_input;
    let bytes = if pdf_options.redo_ocr {
        let selected_pages: Vec<_> = pages
            .iter()
            .filter(|(number, _)| is_selected(**number))
            .map(|(_, id)| *id)
            .collect();
        for &id in &selected_pages {
            redo::page(&mut doc, id, false, internal_bytes)?;
        }
        redo_input = redo::render_input(&doc, &selected_pages, internal_bytes)?;
        redo_input.as_slice()
    } else {
        bytes
    };
    // The input limit bounds the compressed PDF; page rasters use the pixel budget.
    let fs = Arc::new(
        MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: bytes.len().saturating_add(internal_bytes),
            max_file_bytes: internal_bytes,
            max_entries: 16,
            ..Default::default()
        })?
        .fuse(),
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))?;
    let limits = ShellLimits {
        max_input_bytes: internal_bytes,
        max_output_bytes: internal_bytes,
        // The renderer admits 24 bytes per pixel plus PNG workspace; decoded
        // PDF objects share that allowance with the raster and encoder.
        max_memory_bytes: options
            .limits
            .max_pixels
            .saturating_mul(24)
            .saturating_add(2 << 20)
            .saturating_add(internal_bytes),
        ..Default::default()
    };
    let mut results = Vec::new();
    let mut layout_bytes = 0_usize;
    let mut text = String::new();
    let mut skipped_from = None;
    for (&number, &id) in &pages {
        remaining_time(options, started)?;
        if !is_selected(number) {
            skipped_from.get_or_insert(number);
            continue;
        }
        let existing = doc
            .extract_text(&[number])
            .map_err(|e| format!("Cannot inspect PDF text: {e}"))?;
        if !existing.trim().is_empty() && pdf_options.skip_text {
            skipped_from.get_or_insert(number);
            continue;
        }
        if let Some(first) = skipped_from.take() {
            append_skipped(&mut text, first, number - 1);
        }
        if !existing.trim().is_empty() && !pdf_options.force_ocr && !pdf_options.redo_ocr {
            return Err(format!(
                "Page {number} already contains text; use --skip-text, --force-ocr or --redo-ocr"
            ));
        }
        let mut geometry = geometry(&doc, id)?;
        let unit = user_unit(&doc, id)?;
        // Redo hides retained visible text, so it must not raise the raster DPI.
        let dpi = page_dpi(&doc, id, unit, !pdf_options.redo_ocr)?
            .max(pdf_options.oversample)
            .max(1);
        // The rasterizer uses physical DPI; the retained page uses PDF units.
        let scale = 72. / (f64::from(dpi) * unit);
        let pixel_width = ((geometry[2] - geometry[0]) / scale).ceil();
        let pixel_height = ((geometry[3] - geometry[1]) / scale).ceil();
        if pixel_width * pixel_height > options.limits.max_pixels as f64 {
            return Err("PDF page pixel limit exceeded".into());
        }
        let budget = ExecutionBudget::new(
            limits.clone(),
            Some(u64::from(remaining_time(options, started)?)),
        );
        budget.tick_command()?;
        let rendered = cmd_pdftoppm(
            "pdftoppm",
            &[
                "-f".into(),
                number.to_string(),
                "-l".into(),
                number.to_string(),
                "-singlefile".into(),
                "-r".into(),
                dpi.to_string(),
                "-png".into(),
                "/input.pdf".into(),
                "/page".into(),
            ],
            "",
            "/",
            fs.as_ref(),
            &budget,
        );
        budget.check_exceeded()?;
        budget.record_stdout(rendered.stdout.len())?;
        budget.record_stderr(rendered.stderr.len())?;
        if rendered.exit_code != 0 {
            return Err(format!(
                "PDF page {number} rendering failed: {}",
                rendered.stderr
            ));
        }
        let mut image = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/page.png",
            &FuseReadOptions {
                max_bytes: Some(internal_bytes),
                ..Default::default()
            },
        ))?;
        run_fuse_future(remove_fuse_path(
            fs.as_ref(),
            b"/page.png",
            &Default::default(),
        ))?;
        let mut page_options = Options {
            model: options.model,
            sublanguages: options.sublanguages,
            psm: options.psm,
            oem: options.oem,
            config: options.config,
            user_words: options.user_words,
            user_patterns: options.user_patterns,
            dpi: Some(dpi),
            input_name: options.input_name,
            limits: Limits {
                max_input_bytes: internal_bytes,
                timeout_ms: remaining_time(options, started)?,
                ..options.limits
            },
            cancellation: options.cancellation,
        };
        if pdf_options.rotate_pages {
            let correction = pdf_preprocess::orientation(
                &image,
                &page_options,
                pdf_options.rotate_pages_threshold,
            )?;
            if correction != 0 {
                image = pdf_preprocess::turn(&image, correction)?;
                let rotation = inherited(&doc, id, b"Rotate")?
                    .and_then(|v| v.as_i64().ok())
                    .unwrap_or(0);
                doc.get_dictionary_mut(id)
                    .map_err(|e| e.to_string())?
                    .set("Rotate", (rotation + correction).rem_euclid(360));
            }
            page_options.limits.timeout_ms = remaining_time(options, started)?;
        }
        if pdf_options.remove_background {
            image = pdf_preprocess::cleanup(&image, true, false, &page_options)?;
            page_options.limits.timeout_ms = remaining_time(options, started)?;
        }
        if pdf_options.deskew {
            let angle = crate::deskew_angle(&image, &page_options)?;
            image = rotate_image(&image, angle)?;
        }
        page_options.limits.timeout_ms = remaining_time(options, started)?;
        if pdf_options.clean_final {
            image = pdf_preprocess::cleanup(&image, false, true, &page_options)?;
            page_options.limits.timeout_ms = remaining_time(options, started)?;
        }
        if pdf_options.force_ocr
            || pdf_options.deskew
            || pdf_options.clean_final
            || pdf_options.remove_background
        {
            geometry = replace_page_image(&mut doc, id, &image, geometry)?;
        }
        if pdf_options.clean && !pdf_options.clean_final {
            image = pdf_preprocess::cleanup(&image, false, true, &page_options)?;
            page_options.limits.timeout_ms = remaining_time(options, started)?;
        }
        let mut recognition = recognize(&image, &page_options)?;
        if number > 1 {
            text.push('\x0c');
        }
        text.push_str(
            recognition
                .text
                .strip_suffix('\x0c')
                .unwrap_or(&recognition.text),
        );
        if text.len() > options.limits.max_output_bytes {
            return Err("PDF text output limit exceeded".into());
        }
        // Only TSV is needed to build the overlay. Bound retained layout across
        // the whole document instead of accumulating each page's full OCR output.
        layout_bytes = layout_bytes.saturating_add(recognition.tsv.len());
        if layout_bytes.saturating_add(text.len()) > options.limits.max_output_bytes {
            return Err("PDF layout output limit exceeded".into());
        }
        recognition.text.clear();
        recognition.hocr = String::new();
        results.push((id, geometry, scale, recognition));
    }
    if let Some(first) = skipped_from {
        append_skipped(&mut text, first, *pages.keys().last().unwrap());
    }
    if text.len() > options.limits.max_output_bytes {
        return Err("PDF text output limit exceeded".into());
    }
    if !results.is_empty() {
        let font = PdfFont::new(&mut doc, &text)?;
        for (id, rect, scale, result) in results {
            remaining_time(options, started)?;
            let rotation = inherited(&doc, id, b"Rotate")?
                .map(|value| value.as_i64())
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or(0)
                .rem_euclid(360);
            if ![0, 90, 180, 270].contains(&rotation) {
                return Err("Unsupported PDF page rotation".into());
            }
            let mut resources = inherited(&doc, id, b"Resources")?
                .map(|value| value.as_dict().cloned())
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            let mut fonts = resources
                .get(b"Font")
                .ok()
                .map(|value| {
                    doc.dereference(value)
                        .and_then(|(_, v)| v.as_dict())
                        .cloned()
                })
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            let mut suffix = 0;
            while fonts.has(format!("PoeOCR{suffix}").as_bytes()) {
                suffix += 1;
            }
            let font_name = format!("PoeOCR{suffix}");
            fonts.set(font_name.as_bytes(), font.id);
            resources.set("Font", fonts);
            doc.get_object_mut(id)
                .and_then(Object::as_dict_mut)
                .map_err(|e| e.to_string())?
                .set("Resources", resources);
            // PDF streams share graphics state. Preserve the original streams while
            // restoring the initial page transform and clipping state before the overlay.
            let prefix = doc.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec()));
            let mut content = b"\nQ\n".to_vec();
            content.extend(font.overlay(&font_name, &result, rect, rotation, scale)?);
            let suffix = doc.add_object(Stream::new(Dictionary::new(), content));
            let mut contents = vec![Object::Reference(prefix)];
            contents.extend(doc.get_page_contents(id).into_iter().map(Object::Reference));
            contents.push(Object::Reference(suffix));
            doc.get_object_mut(id)
                .and_then(Object::as_dict_mut)
                .map_err(|e| e.to_string())?
                .set("Contents", contents);
        }
    }
    remaining_time(options, started)?;
    if pdf_options.output_type == "none" {
        return Ok(PdfRecognition {
            pdf: Vec::new(),
            text,
            pages: pages.len(),
        });
    }
    if pdf_options.optimize > 0 {
        optimization::optimize(&mut doc, pdf_options, options, started)?;
    }
    if pdf_options.force_ocr {
        let catalog_id = doc
            .trailer
            .get(b"Root")
            .and_then(Object::as_reference)
            .map_err(|e| e.to_string())?;
        doc.get_dictionary_mut(catalog_id)
            .map_err(|e| e.to_string())?
            .remove(b"AcroForm");
    }
    let metadata = [
        ("Title", &pdf_options.title),
        ("Author", &pdf_options.author),
        ("Subject", &pdf_options.subject),
        ("Keywords", &pdf_options.keywords),
    ];
    if metadata.iter().any(|(_, value)| value.is_some()) {
        let mut info = match doc.trailer.get(b"Info") {
            Ok(Object::Reference(id)) => {
                doc.get_dictionary(*id).map_err(|e| e.to_string())?.clone()
            }
            Ok(Object::Dictionary(info)) => info.clone(),
            Err(_) => Dictionary::new(),
            _ => return Err("Invalid PDF information dictionary".into()),
        };
        let mut metadata_budget = options.limits.max_output_bytes.saturating_sub(text.len());
        for (key, value) in metadata {
            if let Some(value) = value {
                let size = 2 + 2 * value.encode_utf16().count();
                metadata_budget = metadata_budget
                    .checked_sub(size)
                    .ok_or("PDF metadata output byte limit exceeded")?;
                // PDF text strings use UTF-16BE with a byte-order mark.
                let bytes: Vec<u8> = [0xfe, 0xff]
                    .into_iter()
                    .chain(value.encode_utf16().flat_map(u16::to_be_bytes))
                    .collect();
                info.set(key, Object::String(bytes, lopdf::StringFormat::Hexadecimal));
            }
        }
        let info = doc.add_object(info);
        doc.trailer.set("Info", info);
        // Do not leave stale XMP values overriding the newly supplied document info.
        doc.catalog_mut()
            .map_err(|e| e.to_string())?
            .remove(b"Metadata");
    }
    doc.prune_objects();
    if let Some(part) = archival {
        crate::pdfa::finalize(&mut doc, part)?;
    }
    let mut output = PdfOutput {
        bytes: Vec::new(),
        remaining: options.limits.max_output_bytes.saturating_sub(text.len()),
    };
    doc.save_to(&mut output).map_err(|e| e.to_string())?;
    remaining_time(options, started)?;
    Ok(PdfRecognition {
        pdf: output.bytes,
        text,
        pages: pages.len(),
    })
}

fn append_skipped(text: &mut String, first: u32, last: u32) {
    if first > 1 {
        text.push('\x0c');
    }
    if first == last {
        write!(text, "[OCR skipped on page(s) {first}]").unwrap();
    } else {
        write!(text, "[OCR skipped on page(s) {first}-{last}]").unwrap();
    }
}

fn page_dpi(doc: &Document, id: ObjectId, unit: f64, render_text: bool) -> Result<u32, String> {
    fn scan(
        doc: &Document,
        data: &[u8],
        resources: &Dictionary,
        mut matrix: [f64; 6],
        depth: usize,
        render_text: bool,
    ) -> Result<f64, String> {
        if depth > 64 {
            return Err("PDF resource depth limit exceeded".into());
        }
        let content = lopdf::content::Content::decode(data).map_err(|e| e.to_string())?;
        let mut stack = Vec::new();
        let mut maximum = 0_f64;
        let mut mode = 0;
        for op in content.operations {
            match op.operator.as_str() {
                "q" => stack.push((matrix, mode)),
                "Q" => {
                    if let Some(saved) = stack.pop() {
                        (matrix, mode) = saved;
                    }
                }
                "Tr" => {
                    mode = op
                        .operands
                        .first()
                        .and_then(|v| v.as_i64().ok())
                        .unwrap_or(0)
                }
                "cm" if op.operands.len() == 6 => {
                    let mut next = [0.; 6];
                    for (i, value) in op.operands.iter().enumerate() {
                        next[i] = f64::from(value.as_float().map_err(|e| e.to_string())?);
                    }
                    matrix = multiply(matrix, next);
                }
                "Do" => {
                    let Some(name) = op.operands.first().and_then(|v| v.as_name().ok()) else {
                        continue;
                    };
                    let Ok(objects) = resources
                        .get(b"XObject")
                        .and_then(|v| doc.dereference(v))
                        .and_then(|(_, v)| v.as_dict())
                    else {
                        continue;
                    };
                    let Ok(object) = objects
                        .get(name)
                        .and_then(|v| doc.dereference(v))
                        .and_then(|(_, v)| v.as_stream())
                    else {
                        continue;
                    };
                    match object
                        .dict
                        .get(b"Subtype")
                        .and_then(Object::as_name)
                        .unwrap_or_default()
                    {
                        b"Image" => {
                            let width = object
                                .dict
                                .get(b"Width")
                                .and_then(Object::as_i64)
                                .unwrap_or(0) as f64;
                            let height = object
                                .dict
                                .get(b"Height")
                                .and_then(Object::as_i64)
                                .unwrap_or(0) as f64;
                            let (x, y) = (matrix[0].hypot(matrix[1]), matrix[2].hypot(matrix[3]));
                            if x > 0. && y > 0. {
                                maximum = maximum.max(width * 72. / x).max(height * 72. / y);
                            }
                        }
                        b"Form" => {
                            let local = object
                                .dict
                                .get(b"Resources")
                                .ok()
                                .and_then(|v| doc.dereference(v).ok())
                                .and_then(|(_, v)| v.as_dict().ok())
                                .unwrap_or(resources);
                            let mut transform = [1., 0., 0., 1., 0., 0.];
                            if let Ok(values) =
                                object.dict.get(b"Matrix").and_then(Object::as_array)
                                && values.len() == 6
                            {
                                for (i, value) in values.iter().enumerate() {
                                    transform[i] =
                                        f64::from(value.as_float().map_err(|e| e.to_string())?);
                                }
                            }
                            maximum = maximum.max(scan(
                                doc,
                                &object.get_plain_content().map_err(|e| e.to_string())?,
                                local,
                                multiply(matrix, transform),
                                depth + 1,
                                render_text,
                            )?);
                        }
                        _ => {}
                    }
                }
                "Tj" | "TJ" | "'" | "\"" if mode != 3 && render_text => maximum = maximum.max(400.),
                "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                    maximum = maximum.max(400.)
                }
                _ => {}
            }
        }
        Ok(maximum)
    }
    let resources = inherited(doc, id, b"Resources")?
        .map(|v| v.as_dict().cloned())
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    let dpi = scan(
        doc,
        &doc.get_page_content(id).map_err(|e| e.to_string())?,
        &resources,
        [unit, 0., 0., unit, 0., 0.],
        0,
        render_text,
    )?;
    Ok(if dpi > 0. { dpi.ceil() as u32 } else { 400 })
}

fn multiply(a: [f64; 6], b: [f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

fn rotate_image(bytes: &[u8], angle: f32) -> Result<Vec<u8>, String> {
    if angle.abs() < 0.0001 {
        return Ok(bytes.to_vec());
    }
    let source = image::load_from_memory(bytes)
        .map_err(|e| e.to_string())?
        .to_rgb8();
    let (width, height) = source.dimensions();
    let mut output = image::RgbImage::from_pixel(width, height, image::Rgb([255; 3]));
    let (sin, cos) = f64::from(angle).sin_cos();
    let (cx, cy) = ((f64::from(width) - 1.) / 2., (f64::from(height) - 1.) / 2.);
    for (x, y, pixel) in output.enumerate_pixels_mut() {
        let (dx, dy) = (f64::from(x) - cx, f64::from(y) - cy);
        let (sx, sy) = (cos * dx - sin * dy + cx, sin * dx + cos * dy + cy);
        let (left, top) = (sx.floor() as i64, sy.floor() as i64);
        let (fx, fy) = (sx - sx.floor(), sy - sy.floor());
        let mut channels = [0.; 3];
        for (ox, oy, weight) in [
            (0, 0, (1. - fx) * (1. - fy)),
            (1, 0, fx * (1. - fy)),
            (0, 1, (1. - fx) * fy),
            (1, 1, fx * fy),
        ] {
            let (px, py) = (left + ox, top + oy);
            let sample = if px >= 0 && py >= 0 && px < i64::from(width) && py < i64::from(height) {
                source.get_pixel(px as u32, py as u32).0
            } else {
                [255; 3]
            };
            for c in 0..3 {
                channels[c] += f64::from(sample[c]) * weight;
            }
        }
        pixel.0 = channels.map(|v| v.round() as u8);
    }
    let mut encoded = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(output)
        .write_to(&mut encoded, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(encoded.into_inner())
}

fn replace_page_image(
    doc: &mut Document,
    id: ObjectId,
    bytes: &[u8],
    mut rect: [f64; 4],
) -> Result<[f64; 4], String> {
    let mut rgba = image::load_from_memory(bytes)
        .map_err(|e| e.to_string())?
        .to_rgba8();
    for pixel in rgba.pixels_mut() {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel.0[..3] {
            *channel = ((u32::from(*channel) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
        }
        pixel[3] = 255;
    }
    let image = image::DynamicImage::ImageRgba8(rgba).into_rgb8();
    let rotation = inherited(doc, id, b"Rotate")?
        .and_then(|v| v.as_i64().ok())
        .unwrap_or(0)
        .rem_euclid(360);
    if rotation == 90 || rotation == 270 {
        rect = [
            rect[0],
            rect[1],
            rect[0] + rect[3] - rect[1],
            rect[1] + rect[2] - rect[0],
        ];
    }
    let object = doc.add_object(Stream::new(dictionary! {"Type"=>"XObject", "Subtype"=>"Image", "Width"=>image.width() as i64, "Height"=>image.height() as i64, "ColorSpace"=>"DeviceRGB", "BitsPerComponent"=>8}, image.into_raw()));
    let content = doc.add_object(Stream::new(
        Dictionary::new(),
        format!(
            "q {} 0 0 {} {} {} cm /OCRPage Do Q\n",
            rect[2] - rect[0],
            rect[3] - rect[1],
            rect[0],
            rect[1]
        )
        .into_bytes(),
    ));
    let page = doc.get_dictionary_mut(id).map_err(|e| e.to_string())?;
    page.set(
        "MediaBox",
        rect.iter()
            .map(|v| Object::Real(*v as f32))
            .collect::<Vec<_>>(),
    );
    page.set(
        "CropBox",
        rect.iter()
            .map(|v| Object::Real(*v as f32))
            .collect::<Vec<_>>(),
    );
    page.set("Rotate", 0);
    page.remove(b"Annots");
    page.remove(b"AA");
    page.set(
        "Resources",
        dictionary! {"XObject"=>dictionary! {"OCRPage"=>object}},
    );
    page.set("Contents", content);
    Ok(rect)
}

struct PdfOutput {
    bytes: Vec<u8>,
    remaining: usize,
}

impl std::io::Write for PdfOutput {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > self.remaining {
            return Err(std::io::Error::other("PDF output byte limit exceeded"));
        }
        self.bytes.extend_from_slice(bytes);
        self.remaining -= bytes.len();
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn inherited<'a>(
    doc: &'a Document,
    mut id: ObjectId,
    key: &[u8],
) -> Result<Option<&'a Object>, String> {
    for _ in 0..128 {
        let page = doc.get_dictionary(id).map_err(|e| e.to_string())?;
        if let Ok(value) = page.get(key) {
            return doc
                .dereference(value)
                .map(|(_, v)| Some(v))
                .map_err(|e| e.to_string());
        }
        match page.get(b"Parent") {
            Ok(parent) => id = parent.as_reference().map_err(|e| e.to_string())?,
            Err(_) => return Ok(None),
        }
    }
    Err("PDF page tree exceeds depth limit".into())
}

fn geometry(doc: &Document, id: ObjectId) -> Result<[f64; 4], String> {
    let value = inherited(doc, id, b"MediaBox")?.ok_or("PDF page has no MediaBox")?;
    let values = value.as_array().map_err(|e| e.to_string())?;
    if values.len() != 4 {
        return Err("Invalid PDF MediaBox".into());
    }
    let mut rect = [0.; 4];
    for (i, v) in values.iter().enumerate() {
        rect[i] = f64::from(v.as_float().map_err(|e| e.to_string())?);
    }
    if !rect.iter().all(|v| v.is_finite()) || rect[2] <= rect[0] || rect[3] <= rect[1] {
        return Err("Invalid PDF page dimensions".into());
    }
    Ok(rect)
}

fn user_unit(doc: &Document, id: ObjectId) -> Result<f64, String> {
    // UserUnit belongs to the page itself, unlike MediaBox and Rotate.
    let page = doc.get_dictionary(id).map_err(|e| e.to_string())?;
    let Ok(value) = page.get(b"UserUnit") else {
        return Ok(1.);
    };
    let unit = doc
        .dereference(value)
        .and_then(|(_, value)| value.as_float())
        .map_err(|_| "Invalid PDF UserUnit")?;
    if !unit.is_finite() || unit <= 0. {
        return Err("Invalid PDF UserUnit".into());
    }
    Ok(f64::from(unit))
}

fn numeric_fallback(c: char) -> Option<char> {
    let zero = match c {
        '٠'..='٩' => '٠',
        '\u{10d30}'..='\u{10d39}' => '\u{10d30}',
        '\u{10d40}'..='\u{10d49}' => '\u{10d40}',
        '٫' => return Some('.'),
        '٬' => return Some(','),
        _ => return None,
    };
    char::from_u32(u32::from(c) - u32::from(zero) + u32::from('0'))
}

struct PdfFont {
    id: ObjectId,
    characters: BTreeMap<char, (u16, f64)>,
}
impl PdfFont {
    fn new(doc: &mut Document, text: &str) -> Result<Self, String> {
        let data = include_bytes!("../../pdf-ast-rust/src/fonts/DejaVuSans.ttf");
        let face = ttf_parser::Face::parse(data, 0).map_err(|e| e.to_string())?;
        let mut characters = BTreeMap::new();
        for c in text
            .chars()
            .chain(std::iter::once(' '))
            .chain(text.chars().filter_map(numeric_fallback))
        {
            characters.entry(c).or_insert((0, 0.));
        }
        if characters.len() >= u16::MAX as usize {
            return Err("PDF OCR character limit exceeded".into());
        }
        let mut gids = vec![0_u8, 0];
        let mut widths = Vec::<Object>::new();
        let mut mappings = Vec::new();
        for (i, (c, value)) in characters.iter_mut().enumerate() {
            let cid = (i + 1) as u16;
            let glyph = face.glyph_index(*c).unwrap_or(ttf_parser::GlyphId(0));
            let width = f64::from(face.glyph_hor_advance(glyph).unwrap_or(face.units_per_em()))
                * 1000.
                / f64::from(face.units_per_em());
            *value = (cid, width);
            gids.extend_from_slice(&glyph.0.to_be_bytes());
            widths.push((width as i64).into());
            let mut utf16 = [0; 2];
            let unicode = c
                .encode_utf16(&mut utf16)
                .iter()
                .map(|v| format!("{v:04X}"))
                .collect::<String>();
            mappings.push(format!("<{cid:04X}> <{unicode}>\n"));
        }
        let mut cmap = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PoeOCR def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
        );
        for chunk in mappings.chunks(100) {
            writeln!(cmap, "{} beginbfchar", chunk.len()).unwrap();
            for row in chunk {
                cmap.push_str(row);
            }
            cmap.push_str("endbfchar\n");
        }
        cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
        let font_file = doc.add_object(Stream::new(
            dictionary! { "Length1" => data.len() as i64 },
            data.to_vec(),
        ));
        let unicode = doc.add_object(Stream::new(Dictionary::new(), cmap.into_bytes()));
        let gid_map = doc.add_object(Stream::new(Dictionary::new(), gids));
        let descriptor = doc.add_object(dictionary! { "Type" => "FontDescriptor", "FontName" => "DejaVuSans", "Flags" => 32, "FontBBox" => vec![(-1021).into(),(-463).into(),1793.into(),1232.into()], "ItalicAngle" => 0, "Ascent" => 928, "Descent" => -236, "CapHeight" => 729, "StemV" => 80, "FontFile2" => font_file });
        let cid_font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "DejaVuSans", "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 }, "FontDescriptor" => descriptor, "CIDToGIDMap" => gid_map, "W" => vec![1.into(),Object::Array(widths)] });
        let id = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "DejaVuSans", "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(cid_font)], "ToUnicode" => unicode });
        Ok(Self { id, characters })
    }

    fn overlay(
        &self,
        name: &str,
        result: &Recognition,
        rect: [f64; 4],
        rotation: i64,
        scale: f64,
    ) -> Result<Vec<u8>, String> {
        struct Word<'a> {
            line: [&'a str; 4],
            bounds: [f64; 4],
            text: &'a str,
        }
        let mut words = Vec::new();
        for row in result.tsv.lines().skip(1) {
            let fields: Vec<_> = row.splitn(12, '\t').collect();
            if fields.len() != 12 || fields[0] != "5" || fields[11].trim().is_empty() {
                continue;
            }
            let number = |i: usize| {
                fields[i]
                    .parse::<f64>()
                    .map_err(|_| "Invalid OCR word coordinates")
            };
            words.push(Word {
                line: [fields[1], fields[2], fields[3], fields[4]],
                bounds: [number(6)?, number(7)?, number(8)?, number(9)?],
                text: fields[11],
            });
        }
        let mut content = String::from("q\nBT\n3 Tr\n");
        for (index, line) in words.chunk_by_mut(|a, b| a.line == b.line).enumerate() {
            if index > 0 {
                content.push_str("ET\nBT\n");
            }
            // PDF text runs describe visual positions. Emitting logical RTL
            // word order makes readers split the line; emitting logical RTL
            // characters makes their bidi pass reverse the copied text.
            line.sort_by(|a, b| a.bounds[0].total_cmp(&b.bounds[0]));
            for word in line {
                let [left, top, width, height] = word.bounds;
                let size = height * scale;
                if size <= 0. || width <= 0. {
                    continue;
                }
                let mut advance = 0.;
                let bidi = unicode_bidi::ParagraphBidiInfo::new(word.text, None);
                let visual = bidi.reorder_line(0..word.text.len());
                for c in visual.chars() {
                    let (_, width) = self
                        .characters
                        .get(&c)
                        .ok_or("OCR text and layout disagree")?;
                    advance += width;
                }
                let dx = left * scale;
                let dy = (f64::from(result.height) - top - height) * scale;
                let (a, b, c, d, x, y) = match rotation {
                    90 => (0., 1., -1., 0., rect[2] - dy, rect[1] + dx),
                    180 => (-1., 0., 0., -1., rect[2] - dx, rect[3] - dy),
                    270 => (0., -1., 1., 0., rect[0] + dy, rect[3] - dx),
                    _ => (1., 0., 0., 1., rect[0] + dx, rect[1] + dy),
                };
                let stretch = width * scale * 100_000. / (advance * size);
                writeln!(
                    content,
                    "/{name} {size:.5} Tf\n{stretch:.5} Tz\n{a} {b} {c} {d} {x:.5} {y:.5} Tm"
                )
                .unwrap();
                // Absolute word positions preserve layout; a real space keeps simple
                // PDF text extractors from concatenating adjacent words.
                let mut encoded = String::new();
                for c in visual.chars().chain(std::iter::once(' ')) {
                    let (cid, width) = self.characters[&c];
                    if let Some(fallback) = numeric_fallback(c) {
                        if !encoded.is_empty() {
                            writeln!(content, "<{encoded}> Tj").unwrap();
                            encoded.clear();
                        }
                        // MuPDF versions through 1.28 infer RTL for Arabic
                        // numbers. ActualText on an LTR glyph preserves
                        // the number and its original advance in those readers.
                        // Readers without ActualText still recover the value
                        // using Western digits instead of placeholder zeroes.
                        let (fallback, fallback_width) = self.characters[&fallback];
                        let mut utf16 = [0; 2];
                        let actual = c
                            .encode_utf16(&mut utf16)
                            .iter()
                            .map(|v| format!("{v:04X}"))
                            .collect::<String>();
                        // Match the integer advances stored in the PDF font's W array.
                        let numeric_stretch = stretch * width.trunc() / fallback_width.trunc();
                        writeln!(content, "/Span << /ActualText <FEFF{actual}> >> BDC\n{numeric_stretch:.5} Tz\n<{fallback:04X}> Tj\nEMC\n{stretch:.5} Tz").unwrap();
                    } else {
                        write!(encoded, "{cid:04X}").unwrap();
                    }
                }
                if !encoded.is_empty() {
                    writeln!(content, "<{encoded}> Tj").unwrap();
                }
            }
        }
        content.push_str("ET\nQ\n");
        Ok(content.into_bytes())
    }
}

/// Tesseract's image renderer shares the OCR pass, font encoding and output budget.
pub(crate) struct ImagePdf {
    doc: Document,
    pages: ObjectId,
    kids: Vec<Object>,
    text_only: bool,
}
impl ImagePdf {
    pub(crate) fn new(text_only: bool) -> Self {
        let mut doc = Document::with_version("1.5");
        let pages = doc.add_object(
            dictionary! { "Type" => "Pages", "Count" => 0, "Kids" => Vec::<Object>::new() },
        );
        Self {
            doc,
            pages,
            kids: Vec::new(),
            text_only,
        }
    }
    pub(crate) fn page(
        &mut self,
        image: &[u8],
        text: &str,
        tsv: &str,
        dpi: u32,
    ) -> Result<(), String> {
        let (width, height) = image::ImageReader::new(std::io::Cursor::new(image))
            .with_guessed_format()
            .map_err(|e| e.to_string())?
            .into_dimensions()
            .map_err(|e| e.to_string())?;
        let rect = [
            0.,
            0.,
            f64::from(width) * 72. / f64::from(dpi),
            f64::from(height) * 72. / f64::from(dpi),
        ];
        let id = self.doc.add_object(dictionary! {"Type" => "Page", "Parent" => self.pages, "MediaBox" => rect.iter().map(|v| Object::Real(*v as f32)).collect::<Vec<_>>()});
        if !self.text_only {
            replace_page_image(&mut self.doc, id, image, rect)?;
        }
        let font = PdfFont::new(&mut self.doc, text)?;
        let result = Recognition {
            text: text.into(),
            tsv: format!("header\n{tsv}"),
            hocr: String::new(),
            width,
            height,
            confidence: 0,
            artifacts: Vec::new(),
            diagnostics: String::new(),
        };
        let overlay = font.overlay("OCR", &result, rect, 0, 72. / f64::from(dpi))?;
        let stream = self.doc.add_object(Stream::new(Dictionary::new(), overlay));
        let mut contents: Vec<_> = self
            .doc
            .get_page_contents(id)
            .into_iter()
            .map(Object::Reference)
            .collect();
        contents.push(Object::Reference(stream));
        let page = self.doc.get_dictionary_mut(id).map_err(|e| e.to_string())?;
        if !page.has(b"Resources") {
            page.set("Resources", Dictionary::new());
        }
        page.get_mut(b"Resources")
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?
            .set("Font", dictionary! { "OCR" => font.id });
        page.set("Contents", contents);
        self.kids.push(Object::Reference(id));
        Ok(())
    }
    pub(crate) fn finish(mut self, remaining: usize) -> Result<Vec<u8>, String> {
        self.doc.objects.insert(self.pages, dictionary! { "Type" => "Pages", "Count" => self.kids.len() as i64, "Kids" => self.kids }.into());
        let catalog = self
            .doc
            .add_object(dictionary! { "Type" => "Catalog", "Pages" => self.pages });
        self.doc.trailer.set("Root", catalog);
        self.doc.compress();
        let mut output = PdfOutput {
            bytes: Vec::new(),
            remaining,
        };
        self.doc.save_to(&mut output).map_err(|e| e.to_string())?;
        Ok(output.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_unit_is_page_local_and_must_be_positive_and_finite() {
        let mut doc = Document::new();
        let parent = doc.add_object(dictionary! { "UserUnit" => 2 });
        let page = doc.add_object(dictionary! { "Parent" => parent });
        assert_eq!(user_unit(&doc, page).unwrap(), 1.);
        for value in [
            Object::Integer(0),
            Object::Integer(-1),
            Object::Real(f32::INFINITY),
            Object::Real(f32::NAN),
            Object::string_literal("1.5"),
        ] {
            doc.get_dictionary_mut(page).unwrap().set("UserUnit", value);
            assert_eq!(user_unit(&doc, page).unwrap_err(), "Invalid PDF UserUnit");
        }
        let unit = doc.add_object(Object::Real(1.5));
        doc.get_dictionary_mut(page).unwrap().set("UserUnit", unit);
        assert_eq!(user_unit(&doc, page).unwrap(), 1.5);
    }

    #[test]
    fn arabic_overlay_uses_visual_order_without_reversing_latin_or_numbers() {
        // TSV words arrive in reading order. PDF readers recover that order
        // from glyphs laid out left to right, including across word boundaries.
        let words = [
            (1, 300, "فاتورة"),
            (1, 180, "تجريبية"),
            (2, 300, "شركة"),
            (2, 180, "النور"),
            (3, 300, "فاتورةAB-0007"),
            (3, 180, "٢٠٢٦/١٢/١٦"),
            (3, 60, "٣٥٫٠٠"),
            (4, 60, "ZX-0011"),
            (4, 180, "٠٠٧٣١"),
            (5, 300, "فاتورة٣٥٫٠٠"),
            (5, 180, "AB-٠٠٧٣١"),
        ];
        let expected = [
            (1, 180., "ةيبيرجت "),
            (1, 300., "ةروتاف "),
            (2, 180., "رونلا "),
            (2, 300., "ةكرش "),
            (3, 60., "٣٥٫٠٠ "),
            (3, 180., "٢٠٢٦/١٢/١٦ "),
            (3, 300., "AB-0007ةروتاف "),
            (4, 60., "ZX-0011 "),
            (4, 180., "٠٠٧٣١ "),
            (5, 180., "AB-٠٠٧٣١ "),
            (5, 300., "٣٥٫٠٠ةروتاف "),
        ];
        let result = Recognition {
            text: words
                .iter()
                .map(|(_, _, text)| *text)
                .collect::<Vec<_>>()
                .join(" "),
            tsv: format!(
                "header\n{}",
                words
                    .iter()
                    .enumerate()
                    .map(|(i, (line, left, text))| {
                        format!(
                            "5\t1\t1\t1\t{line}\t{i}\t{left}\t{}\t100\t20\t95\t{text}\n",
                            line * 40
                        )
                    })
                    .collect::<String>()
            ),
            hocr: String::new(),
            width: 600,
            height: 600,
            confidence: 95,
            artifacts: Vec::new(),
            diagnostics: String::new(),
        };
        let mut doc = Document::new();
        let font = PdfFont::new(&mut doc, &result.text).unwrap();
        for rotation in [0, 90, 180, 270] {
            let overlay = font
                .overlay("OCR", &result, [0., 0., 600., 600.], rotation, 1.)
                .unwrap();
            let operations = lopdf::content::Content::decode(&overlay)
                .unwrap()
                .operations;
            let mut text = Vec::<String>::new();
            let mut actual = None;
            let mut numbers = String::new();
            let mut fallback_numbers = String::new();
            for op in &operations {
                match op.operator.as_str() {
                    "Tm" => text.push(String::new()),
                    "BDC" => {
                        let bytes = op.operands[1]
                            .as_dict()
                            .unwrap()
                            .get(b"ActualText")
                            .unwrap()
                            .as_str()
                            .unwrap();
                        assert_eq!(&bytes[..2], &[0xfe, 0xff]);
                        let units: Vec<_> = bytes[2..]
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|b| u16::from_be_bytes(*b))
                            .collect();
                        let value = String::from_utf16(&units).unwrap();
                        numbers.push_str(&value);
                        actual = Some(value);
                    }
                    "EMC" => actual = None,
                    "Tj" => {
                        let decoded = op.operands[0]
                            .as_str()
                            .unwrap()
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|bytes| {
                                let cid = u16::from_be_bytes([bytes[0], bytes[1]]);
                                *font
                                    .characters
                                    .iter()
                                    .find(|(_, (id, _))| *id == cid)
                                    .unwrap()
                                    .0
                            })
                            .collect::<String>();
                        if actual.is_some() {
                            fallback_numbers.push_str(&decoded);
                        }
                        text.last_mut()
                            .unwrap()
                            .push_str(actual.as_deref().unwrap_or(&decoded));
                    }
                    _ => {}
                }
            }
            // Current MuPDF treats AN glyphs as RTL. Numeric replacements must
            // retain their logical text independently of that glyph heuristic.
            assert_eq!(numbers, "٣٥٫٠٠٢٠٢٦١٢١٦٠٠٧٣١٠٠٧٣١٣٥٫٠٠");
            assert_eq!(fallback_numbers, "35.0020261216007310073135.00");
            assert_eq!(
                text,
                expected.map(|(_, _, text)| text),
                "rotation {rotation}"
            );
            let positions: Vec<_> = operations
                .iter()
                .filter(|op| op.operator == "Tm")
                .map(|op| {
                    let x = f64::from(op.operands[4].as_float().unwrap());
                    let y = f64::from(op.operands[5].as_float().unwrap());
                    match rotation {
                        90 => (y, x),
                        180 => (600. - x, y),
                        270 => (600. - y, 600. - x),
                        _ => (x, 600. - y),
                    }
                })
                .collect();
            assert_eq!(
                positions,
                expected.map(|(line, left, _)| (left, f64::from(line * 40 + 20)))
            );
            assert!(
                operations
                    .iter()
                    .filter(|op| op.operator == "Tr")
                    .all(|op| op.operands[0].as_i64().unwrap() == 3)
            );
        }
    }

    #[test]
    fn deskew_corrects_the_tesseract_orientation_in_memory() {
        let line = image::load_from_memory(include_bytes!("../tests/fixtures/english.png"))
            .unwrap()
            .to_rgb8();
        let line = image::imageops::resize(
            &image::imageops::crop_imm(&line, 180, 70, 840, 80).to_image(),
            420,
            40,
            image::imageops::FilterType::Triangle,
        );
        let mut page =
            image::RgbImage::from_pixel(line.width() * 2 + 150, 9 * 70 + 100, image::Rgb([255; 3]));
        for index in 0..9 {
            for column in 0..2 {
                image::imageops::overlay(
                    &mut page,
                    &line,
                    i64::from(column * (line.width() + 30) + 50),
                    i64::from(index * 70 + 50),
                );
            }
        }
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(page)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let skewed = rotate_image(&bytes.into_inner(), 4_f32.to_radians()).unwrap();
        let options = Options::default();
        let angle = crate::deskew_angle(&skewed, &options).unwrap();
        assert!(angle.abs() > 0.05, "{angle}");
        let corrected = rotate_image(&skewed, angle).unwrap();
        let residual = crate::deskew_angle(&corrected, &options).unwrap();
        assert!(residual.abs() < 0.005, "{residual}");
        assert!(
            recognize(&corrected, &options)
                .unwrap()
                .text
                .contains("HELLO WORLD")
        );
    }

    #[test]
    fn unicode_text_and_rotated_word_positions_survive_pdf_encoding() {
        for rotation in [0, 90, 180, 270] {
            let mut doc = Document::with_version("1.7");
            let font = PdfFont::new(&mut doc, "中文 한국어").unwrap();
            let result = Recognition {
                text: "中文 한국어".into(),
                tsv: "header\n5\t1\t1\t1\t1\t1\t10\t20\t50\t10\t95\t中文\n5\t1\t1\t1\t1\t2\t70\t20\t50\t10\t95\t한국어\n".into(),
                hocr: String::new(),
                width: if rotation == 90 || rotation == 270 {110} else {600},
                height: if rotation == 90 || rotation == 270 {600} else {110},
                confidence: 95,
                artifacts: Vec::new(),
                diagnostics: String::new(),
            };
            let overlay = font
                .overlay("OCR", &result, [0., 0., 600., 110.], rotation, 1.)
                .unwrap();
            let operations = lopdf::content::Content::decode(&overlay).unwrap();
            let position = operations
                .operations
                .iter()
                .find(|op| op.operator == "Tm")
                .unwrap();
            let x = f64::from(position.operands[4].as_float().unwrap());
            let y = f64::from(position.operands[5].as_float().unwrap());
            // Invert each PDF page rotation to check the rendered word baseline.
            let device = match rotation {
                90 => [y, x],
                180 => [600. - x, y],
                270 => [110. - y, 600. - x],
                _ => [x, 110. - y],
            };
            assert_eq!(device, [10., 30.]);
            let pages = doc.new_object_id();
            let contents = doc.add_object(Stream::new(Dictionary::new(), overlay));
            let page = doc.add_object(dictionary! {"Type" => "Page", "Parent" => pages, "MediaBox" => vec![0.into(), 0.into(), 600.into(), 110.into()], "Contents" => contents, "Resources" => dictionary! {"Font" => dictionary! {"OCR" => font.id}}});
            doc.objects.insert(pages, dictionary! {"Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)]}.into());
            let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => pages});
            doc.trailer.set("Root", catalog);
            assert!(doc.extract_text(&[1]).unwrap().contains("中文 한국어"));
        }
    }
}
