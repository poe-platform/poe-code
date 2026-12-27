//! Optional Rust OCR engine. Models and images enter as bytes; no host file or network access.
use image::{ImageFormat, ImageReader};
use kreuzberg_tesseract::{TessPageSegMode, TesseractAPI};
use std::{
    borrow::Cow,
    ffi::{CString, c_void},
    io::Cursor,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};

pub mod cli;
mod diagnostics;
mod framed;
mod image_density;
#[cfg(feature = "image-pdf")]
pub mod image_pdf;
#[cfg(test)]
mod image_tests;
#[cfg(feature = "pdf")]
pub mod pdf;
#[cfg(feature = "image-pdf")]
mod pdf_image;
#[cfg(feature = "pdf")]
mod pdf_preprocess;
#[cfg(feature = "image-pdf")]
mod pdf_render;
#[cfg(feature = "pdf")]
mod pdfa;
mod renderers;
pub use renderers::Artifact;

pub const OSD: &[u8] = include_bytes!("../assets/osd.traineddata");

pub const ENGLISH: &[u8] = include_bytes!("../assets/eng.traineddata");

#[derive(Clone, Copy)]
pub struct Model<'a> {
    pub language: &'a str,
    pub data: &'a [u8],
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub max_input_bytes: usize,
    pub max_model_bytes: usize,
    pub max_pixels: usize,
    pub max_output_bytes: usize,
    pub timeout_ms: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_input_bytes: 64 << 20,
            max_model_bytes: 64 << 20,
            max_pixels: 40_000_000,
            max_output_bytes: 16 << 20,
            timeout_ms: 30_000,
        }
    }
}

pub struct Options<'a> {
    pub model: Model<'a>,
    pub sublanguages: &'a [Model<'a>],
    pub psm: u32,
    pub oem: u32,
    pub config: &'a [String],
    pub user_words: Option<&'a str>,
    pub user_patterns: Option<&'a str>,
    pub dpi: Option<u32>,
    pub input_name: Option<&'a str>,
    pub input_names: &'a [String],
    pub limits: Limits,
    pub cancellation: Option<&'a AtomicBool>,
    /// Live cancellation from a caller whose token is not an AtomicBool.
    pub cancellation_check: Option<&'a (dyn Fn() -> bool + Sync)>,
}

impl Default for Options<'_> {
    fn default() -> Self {
        Self {
            model: Model {
                language: "eng",
                data: ENGLISH,
            },
            sublanguages: &[],
            psm: 3,
            oem: 1,
            config: &[],
            user_words: None,
            user_patterns: None,
            dpi: None,
            input_name: None,
            input_names: &[],
            limits: Limits::default(),
            cancellation: None,
            cancellation_check: None,
        }
    }
}

#[derive(Debug)]
pub struct Recognition {
    pub text: String,
    pub tsv: String,
    pub hocr: String,
    pub width: u32,
    pub height: u32,
    pub confidence: i32,
    pub artifacts: Vec<Artifact>,
    pub diagnostics: String,
}

pub fn version() -> String {
    TesseractAPI::version()
}

fn prepare(
    bytes: &[u8],
    options: &Options<'_>,
) -> Result<(TesseractAPI, u32, u32, Instant), String> {
    validate_options(options)?;
    let started = Instant::now();
    if bytes.len() > options.limits.max_input_bytes {
        return Err("OCR input byte limit exceeded".into());
    }
    let engine = TesseractAPI::new().map_err(|e| e.to_string())?;
    let language = options.model.language;
    let variables = recognition_config(options.config)?;
    let variable_names: Vec<_> = variables.iter().map(|(name, _)| name.as_ptr()).collect();
    let variable_values: Vec<_> = variables.iter().map(|(_, value)| value.as_ptr()).collect();
    let language_name = CString::new(language).map_err(|e| e.to_string())?;
    let handle = engine
        .handle
        .lock()
        .map_err(|_| "OCR engine lock poisoned")?;
    let names: Vec<_> = options
        .sublanguages
        .iter()
        .map(|model| CString::new(model.language).unwrap())
        .collect();
    let models: Vec<_> = options
        .sublanguages
        .iter()
        .zip(&names)
        .filter(|(model, _)| {
            !(matches!(options.psm, 1 | 12)
                && model.language == "osd"
                && !language.split('+').any(|name| name == "osd"))
        })
        .map(|(model, name)| NativeModel {
            language: name.as_ptr(),
            data: model.data.as_ptr(),
            size: model.data.len() as i32,
        })
        .collect();
    // The upstream C++ FileReader serves only validated caller-owned bytes.
    let status = unsafe {
        PoeTesseractInit(
            *handle,
            options.model.data.as_ptr(),
            options.model.data.len() as i32,
            language_name.as_ptr(),
            models.as_ptr(),
            models.len(),
            options.oem as i32,
            variable_names.as_ptr(),
            variable_values.as_ptr(),
            variables.len(),
            options
                .user_words
                .map_or(std::ptr::null(), |text| text.as_ptr()),
            options.user_words.map_or(0, str::len),
            options
                .user_patterns
                .map_or(std::ptr::null(), |text| text.as_ptr()),
            options.user_patterns.map_or(0, str::len),
        )
    };
    drop(handle);
    if status != 0 {
        return Err(format!("Could not initialize OCR model '{language}'"));
    }
    if let Some(name) = options.input_name {
        if name.len() > options.limits.max_output_bytes {
            return Err("OCR output byte limit exceeded".into());
        }
        engine.set_input_name(name).map_err(|e| e.to_string())?;
    }
    engine
        .set_page_seg_mode(TessPageSegMode::from_int(options.psm as i32))
        .map_err(|e| e.to_string())?;
    let mut pixels_left = options.limits.max_pixels;
    let (width, height) = set_image(&engine, bytes, options, &mut pixels_left)?;
    remaining_time(options, started)?;
    Ok((engine, width, height, started))
}

fn set_image(
    engine: &TesseractAPI,
    bytes: &[u8],
    options: &Options<'_>,
    pixels_left: &mut usize,
) -> Result<(u32, u32), String> {
    let limits = options.limits;
    let image_error = |error: image::ImageError| format!("Invalid OCR image: {error}");
    let format = image_format(bytes).map_err(image_error)?;
    let reader = || ImageReader::with_format(Cursor::new(bytes), format);
    let (width, height) = reader().into_dimensions().map_err(image_error)?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0
        || pixels > *pixels_left as u64
        || width > i32::MAX as u32 / 3
        || height > i32::MAX as u32
    {
        return Err("OCR pixel limit exceeded".into());
    }
    *pixels_left -= pixels as usize;
    let mut decoder = reader();
    let mut decode_limits = image::Limits::default();
    decode_limits.max_alloc = Some((limits.max_pixels as u64).saturating_mul(8));
    decode_limits.max_image_width = Some(width);
    decode_limits.max_image_height = Some(height);
    decoder.limits(decode_limits);
    let decoded = decoder.decode().map_err(image_error)?;
    let (width, height) = (decoded.width(), decoded.height());
    let (data, channels) = match decoded {
        image::DynamicImage::ImageLuma8(gray) => (gray.into_raw(), 1),
        image::DynamicImage::ImageRgb8(rgb) => (rgb.into_raw(), 3),
        decoded => {
            let mut rgb = rgb_on_white(decoded.into_rgba8());
            // Release discarded alpha capacity before Tesseract copies the image.
            rgb.shrink_to_fit();
            (rgb, 3)
        }
    };
    engine
        .set_image(
            &data,
            width as i32,
            height as i32,
            channels,
            width as i32 * channels,
        )
        .map_err(|e| e.to_string())?;
    let dpi = match options.dpi {
        Some(dpi) => dpi,
        None => image_density::density(bytes, format, limits.max_input_bytes)?
            .map_or(0, |density| {
                density[1].round().clamp(0., i32::MAX as f64) as u32
            }),
    };
    if dpi != 0 {
        engine
            .set_source_resolution(dpi as i32)
            .map_err(|e| e.to_string())?;
    }
    Ok((width, height))
}

fn rgb_on_white(rgba: image::RgbaImage) -> Vec<u8> {
    let pixels = rgba.pixels().len();
    let mut data = rgba.into_raw();
    // Composite onto white and compact RGB into the same allocation. Each write
    // stays behind the next unread RGBA pixel, avoiding another full-page buffer.
    for pixel in 0..pixels {
        let alpha = u32::from(data[4 * pixel + 3]);
        for channel in 0..3 {
            data[3 * pixel + channel] =
                ((u32::from(data[4 * pixel + channel]) * alpha + 255 * (255 - alpha) + 127) / 255)
                    as u8;
        }
    }
    data.truncate(3 * pixels);
    data
}

fn image_format(bytes: &[u8]) -> image::ImageResult<ImageFormat> {
    // image's TIFF decoder supports BigTIFF, but its format guessing only
    // recognizes classic TIFF. Leave header/directory validation to the decoder.
    if bytes.starts_with(b"II+\0") || bytes.starts_with(b"MM\0+") {
        Ok(ImageFormat::Tiff)
    } else {
        image::guess_format(bytes)
    }
}

pub fn image_list(bytes: &[u8]) -> Result<Option<Vec<String>>, String> {
    if image_format(bytes).is_ok() {
        return Ok(None);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "Invalid OCR image or image list")?;
    if text.contains('\0') {
        return Err("Invalid OCR image or image list".into());
    }
    let names: Vec<_> = text.lines().map(str::to_owned).collect();
    if names.is_empty() || names.iter().any(String::is_empty) {
        return Err("OCR image list is empty".into());
    }
    Ok(Some(names))
}

pub fn recognize(bytes: &[u8], options: &Options<'_>) -> Result<Recognition, String> {
    recognize_images(&[bytes], options)
}

fn resolved_sublanguages<'a>(options: &Options<'a>) -> Result<Vec<Model<'a>>, String> {
    let primary = options.model.language.split('+').next().unwrap_or_default();
    let mut models = options.sublanguages.to_vec();
    let mut pending: Vec<_> = options.model.language.split('+').skip(1).collect();
    let mut remaining = options.limits.max_model_bytes;
    for model in std::iter::once(options.model).chain(models.iter().copied()) {
        remaining = remaining
            .checked_sub(model.data.len())
            .ok_or("OCR model byte limit exceeded")?;
        pending.extend(model_sublanguages(model.data)?);
    }
    for language in pending {
        if language == primary || models.iter().any(|model| model.language == language) {
            continue;
        }
        let data = match language {
            "eng" => ENGLISH,
            "osd" => OSD,
            _ => continue,
        };
        remaining = remaining
            .checked_sub(data.len())
            .ok_or("OCR model byte limit exceeded")?;
        models.push(Model { language, data });
    }
    Ok(models)
}

pub fn recognize_images(images: &[&[u8]], options: &Options<'_>) -> Result<Recognition, String> {
    if !options.input_names.is_empty() && options.input_names.len() != images.len() {
        return Err("OCR input names must match the image count".into());
    }
    for name in options.input_names {
        if name.len() > options.limits.max_output_bytes {
            return Err("OCR output byte limit exceeded".into());
        }
    }
    let mut names = options.input_names.iter();
    let diagnostics = diagnostics::Diagnostics::new(options.limits.max_output_bytes)?;
    let sublanguages = resolved_sublanguages(options)?;
    let options = &Options {
        sublanguages: &sublanguages,
        input_name: names.next().map(String::as_str).or(options.input_name),
        ..*options
    };
    let mut remaining = options.limits.max_input_bytes;
    for image in images {
        remaining = remaining
            .checked_sub(image.len())
            .ok_or("OCR input byte limit exceeded")?;
    }
    let mut images = images.iter().copied();
    let mut bytes = images.next().ok_or("OCR image list is empty")?;
    let mut renderers = renderers::Renderers::new(options)?;
    let (engine, width, height, started) = prepare(bytes, options)?;
    let tiff_error = |error| format!("Invalid OCR TIFF: {error}");
    let mut pages = if image_format(bytes).ok() == Some(ImageFormat::Tiff) {
        Some(tiff::decoder::Decoder::new(Cursor::new(bytes)).map_err(tiff_error)?)
    } else {
        None
    };
    let mut page_bytes = Cow::Borrowed(bytes);
    let mut pixels_left = options.limits.max_pixels - width as usize * height as usize;
    let mut result = Recognition {
        text: String::new(),
        tsv: if matches!(options.psm, 0 | 2) {
            String::new()
        } else {
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n".into()
        },
        hocr: String::new(),
        width,
        height,
        confidence: 0,
        artifacts: Vec::new(),
        diagnostics: String::new(),
    };
    let mut page = 0;
    loop {
        if matches!(options.psm, 0 | 2) {
            let handle = engine
                .handle
                .lock()
                .map_err(|_| "OCR engine lock poisoned")?;
            let ptr = unsafe { PoeTesseractAnalyse(*handle, options.psm, page) };
            if ptr.is_null() {
                return Err("OCR layout or orientation detection failed".into());
            }
            let text = unsafe { std::ffi::CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned();
            unsafe { TessDeleteText(ptr) };
            let retained = result.text.len() + result.diagnostics.len() + text.len();
            let total = if options.psm == 0 {
                retained.saturating_mul(2)
            } else {
                retained
            };
            if total.saturating_add(diagnostics.text()?.len()) > options.limits.max_output_bytes {
                return Err("OCR output byte limit exceeded".into());
            }
            remaining_time(options, started)?;
            if options.psm == 2 {
                result.diagnostics.push_str(&text);
            } else {
                result.text.push_str(&text);
            }
        } else {
            let components = framed::components(&engine, options)?;
            let monitor = Monitor::new(options, remaining_time(options, started)?)?;
            let handle = engine
                .handle
                .lock()
                .map_err(|_| "OCR engine lock poisoned")?;
            // The engine, monitor and borrowed cancellation flag live through this call.
            let osd = options
                .sublanguages
                .iter()
                .find(|model| model.language == "osd")
                .map_or(OSD, |model| model.data);
            let status = unsafe {
                PoeTesseractRecognize(*handle, monitor.0, osd.as_ptr(), osd.len() as i32)
            };
            drop(handle);
            remaining_time(options, started)?;
            if status != 0 {
                return Err("OCR recognition failed or exceeded its deadline".into());
            }
            let mut text = engine.get_utf8_text().map_err(|e| e.to_string())?;
            let mut tsv = engine.get_tsv_text(page).map_err(|e| e.to_string())?;
            let mut hocr = engine.get_hocr_text(page).map_err(|e| e.to_string())?;
            let recovered = framed::recover(&components, &page_bytes, options, started, &tsv)?;
            for word in &recovered {
                text.push_str(&format!("\n{}\n", word.text));
                tsv.push_str(&word.render(4, page));
            }
            framed::append(&mut hocr, &recovered, 1, page);
            let separator = if page == 0 { "" } else { "\u{c}" };
            let total = [
                result.text.len(),
                diagnostics.text()?.len(),
                result.tsv.len(),
                result.hocr.len(),
                separator.len(),
                text.len(),
                tsv.len(),
                hocr.len(),
            ]
            .into_iter()
            .fold(0usize, usize::saturating_add);
            if total > options.limits.max_output_bytes {
                return Err("OCR output byte limit exceeded".into());
            }
            renderers.page(&engine, &page_bytes, page, &text, &tsv, &hocr, &recovered)?;
            result.text.push_str(separator);
            result.text.push_str(&text);
            result.tsv.push_str(&tsv);
            result.hocr.push_str(&hocr);
            if page == 0 {
                result.confidence = engine.mean_text_conf().map_err(|e| e.to_string())?;
            }
            remaining_time(options, started)?;
        }
        let Some(pages) = pages.as_mut().filter(|pages| pages.more_images()) else {
            if let Some(next) = images.next() {
                if let Some(name) = names.next() {
                    engine.set_input_name(name).map_err(|e| e.to_string())?;
                }
                bytes = next;
                page_bytes = Cow::Borrowed(bytes);
                pages = if image_format(bytes).ok() == Some(ImageFormat::Tiff) {
                    Some(tiff::decoder::Decoder::new(Cursor::new(bytes)).map_err(tiff_error)?)
                } else {
                    None
                };
                set_image(&engine, bytes, options, &mut pixels_left)?;
                page = page.checked_add(1).ok_or("OCR page count exceeded")?;
                continue;
            }
            result.diagnostics.push_str(diagnostics.text()?);
            result.artifacts = match options.psm {
                0 => vec![renderers::Artifact {
                    extension: "osd",
                    data: result.text.as_bytes().to_vec(),
                }],
                2 => Vec::new(),
                _ => renderers.finish(
                    result.text.len()
                        + result.tsv.len()
                        + result.hocr.len()
                        + result.diagnostics.len(),
                )?,
            };
            remaining_time(options, started)?;
            return Ok(result);
        };
        pages.next_image().map_err(tiff_error)?;
        // image's TIFF decoder only reads the first IFD. Select the validated
        // directory in a single reusable copy, retaining image's color/depth
        // conversions and decode limits. TIFF owns traversal and cycle checks.
        let offset = pages.ifd_pointer().ok_or("Missing OCR TIFF directory")?.0;
        let selected = page_bytes.to_mut();
        match &bytes[..4] {
            b"II*\0" => selected[4..8].copy_from_slice(&(offset as u32).to_le_bytes()),
            b"MM\0*" => selected[4..8].copy_from_slice(&(offset as u32).to_be_bytes()),
            b"II+\0" => selected[8..16].copy_from_slice(&offset.to_le_bytes()),
            b"MM\0+" => selected[8..16].copy_from_slice(&offset.to_be_bytes()),
            _ => unreachable!("TIFF header was validated by its decoder"),
        }
        remaining_time(options, started)?;
        set_image(&engine, &page_bytes, options, &mut pixels_left)?;
        page = page.checked_add(1).ok_or("OCR page count exceeded")?;
    }
}

#[cfg(feature = "pdf")]
pub fn deskew_angle(bytes: &[u8], options: &Options<'_>) -> Result<f32, String> {
    let (engine, _, _, started) = prepare(bytes, options)?;
    engine
        .set_page_seg_mode(TessPageSegMode::PSM_AUTO_ONLY)
        .map_err(|e| e.to_string())?;
    let handle = engine
        .handle
        .lock()
        .map_err(|_| "OCR engine lock poisoned")?;
    let mut angle = 0.;
    // AnalyseLayout is the same PSM 2 path used by upstream OCRmyPDF.
    // The C API returns void for Orientation; do not use the wrapper's int declaration.
    unsafe {
        let iterator = TessBaseAPIAnalyseLayout(*handle);
        if !iterator.is_null() {
            let (mut orientation, mut direction, mut order) = (0, 0, 0);
            TessPageIteratorOrientation(
                iterator,
                &mut orientation,
                &mut direction,
                &mut order,
                &mut angle,
            );
            TessPageIteratorDelete(iterator);
        }
    }
    remaining_time(options, started)?;
    Ok(angle)
}

fn remaining_time(options: &Options<'_>, started: Instant) -> Result<u32, String> {
    if options
        .cancellation
        .is_some_and(|c| c.load(Ordering::Relaxed))
        || options.cancellation_check.is_some_and(|cancel| cancel())
    {
        return Err("OCR cancelled".into());
    }
    let elapsed = started.elapsed().as_millis();
    if elapsed >= u128::from(options.limits.timeout_ms) {
        return Err("OCR recognition exceeded its deadline".into());
    }
    Ok(options.limits.timeout_ms - elapsed as u32)
}

fn validate_options(options: &Options<'_>) -> Result<(), String> {
    let limits = options.limits;
    if [
        limits.max_input_bytes,
        limits.max_model_bytes,
        limits.max_pixels,
        limits.max_output_bytes,
    ]
    .contains(&0)
        || limits.timeout_ms == 0
        || limits.timeout_ms > i32::MAX as u32
    {
        return Err("OCR limits must be positive and timeout must fit in signed 32 bits".into());
    }
    if options
        .cancellation
        .is_some_and(|c| c.load(Ordering::Relaxed))
        || options.cancellation_check.is_some_and(|cancel| cancel())
    {
        return Err("OCR cancelled".into());
    }
    if options.oem > 3 {
        return Err("OCR engine mode must be between 0 and 3".into());
    }
    recognition_config(options.config)?;
    let mut remaining = 65536usize;
    for text in options
        .config
        .iter()
        .map(String::as_str)
        .chain(options.user_words)
        .chain(options.user_patterns)
    {
        remaining = remaining
            .checked_sub(text.len())
            .ok_or("OCR configuration byte limit exceeded")?;
    }
    for text in [options.user_words, options.user_patterns]
        .into_iter()
        .flatten()
    {
        if text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
            || text.lines().any(|line| line.len() > 1024)
        {
            return Err("Invalid OCR dictionary contents".into());
        }
    }
    let requested: Vec<_> = options.model.language.split('+').collect();
    if !requested.iter().all(|language| valid_language(language)) {
        return Err("Expected Tesseract language identifiers separated by '+'".into());
    }
    let primary = Model {
        language: requested[0],
        data: options.model.data,
    };
    for language in &requested[1..] {
        if *language != primary.language
            && !options
                .sublanguages
                .iter()
                .any(|model| model.language == *language)
        {
            return Err(format!("Missing OCR language '{language}'"));
        }
    }
    let mut remaining = limits.max_model_bytes;
    if matches!(options.psm, 1 | 12)
        && !options
            .sublanguages
            .iter()
            .any(|model| model.language == "osd")
        && primary.language != "osd"
    {
        remaining = remaining
            .checked_sub(OSD.len())
            .ok_or("OCR model byte limit exceeded")?;
    }
    let models: Vec<_> = std::iter::once(&primary)
        .chain(options.sublanguages)
        .collect();
    for (index, model) in models.iter().enumerate() {
        if model.data.len() > remaining || model.data.len() > i32::MAX as usize {
            return Err("OCR model byte limit exceeded".into());
        }
        remaining -= model.data.len();
        if !valid_language(model.language) {
            return Err("Expected a single Tesseract language identifier".into());
        }
        if models[..index]
            .iter()
            .any(|other| other.language == model.language)
        {
            return Err("Duplicate OCR sublanguage".into());
        }
        for required in model_sublanguages(model.data)? {
            if !models.iter().any(|other| other.language == required) {
                return Err(format!("Missing OCR sublanguage '{required}'"));
            }
        }
    }
    if options.psm > 13 {
        return Err("Page segmentation mode must be between 0 and 13".into());
    }
    if options
        .dpi
        .is_some_and(|dpi| dpi == 0 || dpi > i32::MAX as u32)
    {
        return Err("OCR DPI must be positive and fit in signed 32 bits".into());
    }
    Ok(())
}

// Config files enter as text, never native filenames. Keep host-writing and
// debug parameters out of the native engine, including Init-time settings.
fn recognition_config(config: &[String]) -> Result<Vec<(CString, CString)>, String> {
    if config
        .iter()
        .try_fold(0usize, |total, text| total.checked_add(text.len()))
        .is_none_or(|total| total > 65536)
    {
        return Err("OCR configuration byte limit exceeded".into());
    }
    let mut variables = Vec::new();
    for text in config {
        for line in text.lines() {
            let line = line.trim_start();
            if line.trim().is_empty() || line.starts_with('#') {
                continue;
            }
            let (name, value) = line
                .split_once(char::is_whitespace)
                .ok_or("Invalid OCR configuration")?;
            let value = value.trim();
            if value.len() > 1024 || value.chars().any(char::is_control) {
                return Err("Invalid OCR configuration value".into());
            }
            match name {
                "tessedit_char_whitelist"
                | "tessedit_char_blacklist"
                | "tessedit_char_unblacklist" => {}
                "preserve_interword_spaces"
                | "load_system_dawg"
                | "load_freq_dawg"
                | "load_punc_dawg"
                | "load_number_dawg"
                | "load_unambig_dawg"
                | "load_bigram_dawg"
                | "classify_bln_numeric_mode"
                    if matches!(value, "0" | "1") => {}
                _ if renderers::parameter(name) && matches!(value, "0" | "1") => continue,
                _ => return Err(format!("Unsupported OCR configuration parameter: {name}")),
            }
            variables.push((CString::new(name).unwrap(), CString::new(value).unwrap()));
        }
    }
    Ok(variables)
}

fn valid_language(language: &str) -> bool {
    language.split('/').all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    })
}

/// Validate a traineddata file and return its explicitly requested sublanguages.
pub fn model_sublanguages(data: &[u8]) -> Result<Vec<&str>, String> {
    let mut sublanguage = None;
    let invalid = "Invalid Tesseract model component table";
    let header: [u8; 4] = data.get(..4).ok_or(invalid)?.try_into().unwrap();
    let swapped = u32::from_le_bytes(header) > 1000;
    let count = if swapped {
        u32::from_be_bytes(header)
    } else {
        u32::from_le_bytes(header)
    } as usize;
    if count == 0 || count > 1000 {
        return Err(invalid.into());
    }
    let header_size = 4 + count * 8;
    let table = data.get(4..header_size).ok_or(invalid)?;
    let mut offsets = Vec::with_capacity(count);
    let mut previous = None;
    for &bytes in table.as_chunks::<8>().0 {
        let offset = if swapped {
            i64::from_be_bytes(bytes)
        } else {
            i64::from_le_bytes(bytes)
        };
        if offset == -1 {
            offsets.push(None);
            continue;
        }
        let offset = usize::try_from(offset).map_err(|_| invalid)?;
        if offset >= data.len() || previous.map_or(offset != header_size, |p| offset <= p) {
            return Err(invalid.into());
        }
        previous = Some(offset);
        offsets.push(Some(offset));
    }
    if previous.is_none() {
        return Err(invalid.into());
    }
    // Upstream loads this component without its non-debug constraint, and some
    // parameters write host files during Init. Admit only audited recognition
    // settings and exact values from official CJK and Devanagari models.
    if let Some(start) = offsets[0] {
        let end = offsets
            .iter()
            .skip(1)
            .flatten()
            .copied()
            .next()
            .unwrap_or(data.len());
        let config = std::str::from_utf8(&data[start..end])
            .map_err(|_| "Invalid Tesseract model configuration")?;
        for line in config.lines() {
            // Bound comment lines too: native FGets splits overlong lines and
            // could interpret the tail of a comment as another parameter.
            if line.len() > 128 || line.bytes().any(|b| b < 32 && b != b'\t') {
                return Err("Invalid Tesseract model configuration".into());
            }
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let fields: Vec<_> = line.split_ascii_whitespace().collect();
            if line.as_bytes().first().is_some_and(u8::is_ascii_whitespace) {
                return Err("Unsupported Tesseract model configuration".into());
            }
            match fields.as_slice() {
                ["preserve_interword_spaces", "0" | "1"]
                | ["tessedit_ocr_engine_mode", "1"]
                | ["pageseg_devanagari_split_strategy", "1"]
                | ["segment_nonalphabetic_script", "1"]
                | [
                    "tosp_old_to_method"
                    | "tosp_old_to_constrain_sp_kn"
                    | "tosp_only_small_gaps_for_kern"
                    | "tosp_use_pre_chopping",
                    "T",
                ]
                | ["tosp_old_sp_kn_th_factor", "4.0"]
                | ["classify_misfit_junk_penalty", "0.125"]
                | ["merge_fragments_in_matrix", "F"]
                | ["tessedit_char_blacklist", "1"] => {}
                ["tessedit_load_sublangs", language] if valid_language(language) => {
                    sublanguage = Some(*language);
                }
                _ => return Err("Unsupported Tesseract model configuration".into()),
            }
        }
    }
    Ok(sublanguage.into_iter().collect())
}

#[repr(C)]
struct NativeModel {
    language: *const std::ffi::c_char,
    data: *const u8,
    size: i32,
}

unsafe extern "C-unwind" {
    fn PoeTesseractInit(
        handle: *mut c_void,
        data: *const u8,
        size: i32,
        language: *const std::ffi::c_char,
        models: *const NativeModel,
        count: usize,
        oem: i32,
        names: *const *const std::ffi::c_char,
        values: *const *const std::ffi::c_char,
        variable_count: usize,
        words: *const u8,
        words_size: usize,
        patterns: *const u8,
        patterns_size: usize,
    ) -> i32;
    #[cfg(feature = "pdf")]
    fn TessBaseAPIAnalyseLayout(handle: *mut c_void) -> *mut c_void;
    #[cfg(feature = "pdf")]
    fn TessPageIteratorOrientation(
        handle: *mut c_void,
        orientation: *mut i32,
        direction: *mut i32,
        order: *mut i32,
        angle: *mut f32,
    );
    #[cfg(feature = "pdf")]
    fn TessPageIteratorDelete(handle: *mut c_void);
    fn PoeTesseractRecognize(
        handle: *mut c_void,
        monitor: *mut c_void,
        osd: *const u8,
        size: i32,
    ) -> i32;
    fn PoeTesseractAnalyse(handle: *mut c_void, psm: u32, page: i32) -> *mut std::ffi::c_char;
    fn TessMonitorCreate() -> *mut c_void;
    fn TessMonitorDelete(monitor: *mut c_void);
    fn TessMonitorSetDeadlineMSecs(monitor: *mut c_void, deadline: i32);
    fn TessMonitorSetCancelThis(monitor: *mut c_void, data: *mut c_void);
    fn TessMonitorSetCancelFunc(
        monitor: *mut c_void,
        callback: unsafe extern "C" fn(*mut c_void, i32) -> bool,
    );
}

unsafe extern "C" {
    fn TessDeleteText(text: *mut std::ffi::c_char);
}

struct Monitor(*mut c_void);
impl Monitor {
    fn new(options: &Options<'_>, timeout_ms: u32) -> Result<Self, String> {
        // The C API allocates the monitor, and Drop releases exactly this allocation.
        let monitor = Self(unsafe { TessMonitorCreate() });
        if monitor.0.is_null() {
            return Err("Could not allocate OCR monitor".into());
        }
        unsafe {
            TessMonitorSetDeadlineMSecs(monitor.0, timeout_ms as i32);
            if options.cancellation.is_some() || options.cancellation_check.is_some() {
                TessMonitorSetCancelThis(monitor.0, std::ptr::from_ref(options).cast_mut().cast());
                TessMonitorSetCancelFunc(monitor.0, cancelled);
            }
        }
        Ok(monitor)
    }
}
impl Drop for Monitor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { TessMonitorDelete(self.0) };
        }
    }
}
unsafe extern "C" fn cancelled(data: *mut c_void, _words: i32) -> bool {
    // Options and its borrowed cancellation sources outlive the native recognition call.
    let options = unsafe { &*data.cast::<Options<'_>>() };
    options
        .cancellation
        .is_some_and(|flag| flag.load(Ordering::Relaxed))
        || options.cancellation_check.is_some_and(|cancel| cancel())
}

#[cfg(test)]
mod customization_tests {
    use super::*;

    #[test]
    fn user_dictionary_is_loaded_from_memory_and_scoped_to_one_engine() {
        let image = include_bytes!("../tests/fixtures/english.png");
        let word = "xyzzypoe";
        let options = Options {
            user_words: Some(word),
            ..Options::default()
        };
        let (engine, ..) = prepare(image, &options).unwrap();
        assert_ne!(engine.is_valid_word(word).unwrap(), 0);
        let options = Options {
            user_patterns: Some(r"xyzzypo\a"),
            ..Options::default()
        };
        let (patterns, ..) = prepare(image, &options).unwrap();
        assert_ne!(patterns.is_valid_word(word).unwrap(), 0);
        assert_eq!(patterns.is_valid_word("xyzzypo5").unwrap(), 0);
        let (ordinary, ..) = prepare(image, &Options::default()).unwrap();
        assert_eq!(ordinary.is_valid_word(word).unwrap(), 0);
    }
}
