use napi::{Task, bindgen_prelude::*};
use napi_derive::napi;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

#[napi]
#[derive(Default)]
pub struct Cancellation(Arc<AtomicBool>);

#[napi]
impl Cancellation {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self(Arc::new(AtomicBool::new(false)))
    }
    #[napi]
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[napi(object)]
pub struct OcrLimits {
    pub max_input_bytes: Option<u32>,
    pub max_model_bytes: Option<u32>,
    pub max_pixels: Option<u32>,
    pub max_output_bytes: Option<u32>,
    pub timeout_ms: Option<u32>,
}

#[napi(object)]
pub struct OcrOptions {
    pub language: Option<String>,
    pub model: Option<Uint8Array>,
    pub sublanguages: Option<std::collections::HashMap<String, Uint8Array>>,
    pub psm: Option<u32>,
    pub oem: Option<u32>,
    pub config: Option<Vec<String>>,
    pub user_words: Option<String>,
    pub user_patterns: Option<String>,
    pub dpi: Option<u32>,
    pub input_name: Option<String>,
    pub input_names: Option<Vec<String>>,
    pub limits: Option<OcrLimits>,
}

#[napi(object)]
pub struct OcrArtifact {
    pub extension: String,
    pub data: Buffer,
}

#[napi(object)]
pub struct OcrResult {
    pub text: String,
    pub tsv: String,
    pub hocr: String,
    pub width: u32,
    pub height: u32,
    pub confidence: i32,
    pub artifacts: Vec<OcrArtifact>,
    pub diagnostics: String,
}

pub struct RecognizeTask {
    image: Vec<u8>,
    images: Vec<Vec<u8>>,
    model: Option<Vec<u8>>,
    sublanguages: Vec<(String, Vec<u8>)>,
    language: String,
    psm: u32,
    oem: u32,
    config: Vec<String>,
    user_words: Option<String>,
    user_patterns: Option<String>,
    dpi: Option<u32>,
    input_name: Option<String>,
    input_names: Vec<String>,
    limits: poe_tesseract::Limits,
    cancellation: Arc<AtomicBool>,
}

impl Task for RecognizeTask {
    type Output = poe_tesseract::Recognition;
    type JsValue = OcrResult;
    fn compute(&mut self) -> Result<Self::Output> {
        poe_tesseract::recognize_images(
            &std::iter::once(self.image.as_slice())
                .chain(self.images.iter().map(Vec::as_slice))
                .collect::<Vec<_>>(),
            &poe_tesseract::Options {
                model: poe_tesseract::Model {
                    language: &self.language,
                    data: self.model.as_deref().unwrap_or_else(|| {
                        if self.language.split('+').next() == Some("osd") {
                            poe_tesseract::osd_model()
                        } else {
                            poe_tesseract::english_model()
                        }
                    }),
                },
                sublanguages: &self
                    .sublanguages
                    .iter()
                    .map(|(language, data)| poe_tesseract::Model { language, data })
                    .collect::<Vec<_>>(),
                psm: self.psm,
                oem: self.oem,
                config: &self.config,
                user_words: self.user_words.as_deref(),
                user_patterns: self.user_patterns.as_deref(),
                dpi: self.dpi,
                input_name: self.input_name.as_deref(),
                input_names: &self.input_names,
                limits: self.limits,
                cancellation: Some(&self.cancellation),
                cancellation_check: None,
            },
        )
        .map_err(Error::from_reason)
    }
    fn resolve(&mut self, _env: Env, result: Self::Output) -> Result<Self::JsValue> {
        Ok(OcrResult {
            text: result.text,
            tsv: result.tsv,
            hocr: result.hocr,
            width: result.width,
            height: result.height,
            confidence: result.confidence,
            diagnostics: result.diagnostics,
            artifacts: result
                .artifacts
                .into_iter()
                .map(|item| OcrArtifact {
                    extension: item.extension.into(),
                    data: item.data.into(),
                })
                .collect(),
        })
    }
}

#[napi]
pub fn recognize(
    image: Either<Uint8Array, Vec<Uint8Array>>,
    options: OcrOptions,
    cancellation: &Cancellation,
) -> Result<AsyncTask<RecognizeTask>> {
    let mut images = match image {
        Either::A(image) => vec![image],
        Either::B(images) => images,
    }
    .into_iter();
    let first = images
        .next()
        .ok_or_else(|| Error::from_reason("OCR image list is empty"))?;
    let mut task = RecognizeTask::new(first, options, cancellation)?;
    let mut remaining = task.limits.max_input_bytes - task.image.len();
    for image in images {
        remaining = remaining
            .checked_sub(image.len())
            .ok_or_else(|| Error::from_reason("OCR input byte limit exceeded"))?;
        task.images.push(image.to_vec());
    }
    Ok(AsyncTask::new(task))
}

impl RecognizeTask {
    fn new(image: Uint8Array, options: OcrOptions, cancellation: &Cancellation) -> Result<Self> {
        let mut limits = poe_tesseract::Limits::default();
        if let Some(input) = options.limits {
            if let Some(value) = input.max_input_bytes {
                limits.max_input_bytes = value as usize;
            }
            if let Some(value) = input.max_model_bytes {
                limits.max_model_bytes = value as usize;
            }
            if let Some(value) = input.max_pixels {
                limits.max_pixels = value as usize;
            }
            if let Some(value) = input.max_output_bytes {
                limits.max_output_bytes = value as usize;
            }
            if let Some(value) = input.timeout_ms {
                limits.timeout_ms = value;
            }
        }
        let language = options
            .language
            .unwrap_or_else(|| if options.psm == Some(0) { "osd" } else { "eng" }.into());
        if !matches!(language.split('+').next(), Some("eng" | "osd")) && options.model.is_none() {
            return Err(Error::from_reason(
                "Additional languages require model bytes",
            ));
        }
        if image.len() > limits.max_input_bytes {
            return Err(Error::from_reason("OCR input byte limit exceeded"));
        }
        let sublanguages = options.sublanguages.unwrap_or_default();
        let mut remaining = limits.max_model_bytes;
        for length in std::iter::once(options.model.as_ref().map_or_else(
            || {
                if language.split('+').next() == Some("osd") {
                    poe_tesseract::OSD.len()
                } else {
                    poe_tesseract::ENGLISH.len()
                }
            },
            |data| data.len(),
        ))
        .chain(sublanguages.values().map(|data| data.len()))
        {
            remaining = remaining
                .checked_sub(length)
                .ok_or_else(|| Error::from_reason("OCR model byte limit exceeded"))?;
        }
        Ok(RecognizeTask {
            image: image.to_vec(),
            images: Vec::new(),
            model: options.model.map(|model| model.to_vec()),
            sublanguages: sublanguages
                .into_iter()
                .map(|(name, data)| (name, data.to_vec()))
                .collect(),
            language,
            psm: options.psm.unwrap_or(3),
            oem: options.oem.unwrap_or(1),
            config: options.config.unwrap_or_default(),
            user_words: options.user_words,
            user_patterns: options.user_patterns,
            dpi: options.dpi,
            input_name: options.input_name,
            input_names: options.input_names.unwrap_or_default(),
            limits,
            cancellation: cancellation.0.clone(),
        })
    }
}

#[napi(object)]
pub struct PdfResult {
    pub pdf: Buffer,
    pub text: String,
    pub pages: u32,
}

pub struct PdfTask {
    input: RecognizeTask,
    options: poe_tesseract::pdf::PdfOptions,
}

impl Task for PdfTask {
    type Output = poe_tesseract::pdf::PdfRecognition;
    type JsValue = PdfResult;
    fn compute(&mut self) -> Result<Self::Output> {
        let input = &self.input;
        poe_tesseract::pdf::recognize_pdf(
            &input.image,
            &poe_tesseract::Options {
                model: poe_tesseract::Model {
                    language: &input.language,
                    data: input
                        .model
                        .as_deref()
                        .unwrap_or_else(|| poe_tesseract::english_model()),
                },
                sublanguages: &input
                    .sublanguages
                    .iter()
                    .map(|(language, data)| poe_tesseract::Model { language, data })
                    .collect::<Vec<_>>(),
                psm: input.psm,
                oem: input.oem,
                config: &input.config,
                user_words: input.user_words.as_deref(),
                user_patterns: input.user_patterns.as_deref(),
                dpi: input.dpi,
                input_name: input.input_name.as_deref(),
                input_names: &[],
                limits: input.limits,
                cancellation: Some(&input.cancellation),
                cancellation_check: None,
            },
            &self.options,
        )
        .map_err(Error::from_reason)
    }
    fn resolve(&mut self, _env: Env, result: Self::Output) -> Result<Self::JsValue> {
        Ok(PdfResult {
            pdf: result.pdf.into(),
            text: result.text,
            pages: result.pages as u32,
        })
    }
}

#[napi(object)]
pub struct PdfOptions {
    pub skip_text: Option<bool>,
    pub force_ocr: Option<bool>,
    pub deskew: Option<bool>,
    pub redo_ocr: Option<bool>,
    pub pages: Option<String>,
    pub rotate_pages: Option<bool>,
    pub rotate_pages_threshold: Option<f64>,
    pub clean: Option<bool>,
    pub clean_final: Option<bool>,
    pub remove_background: Option<bool>,
    pub oversample: Option<u32>,
    pub image_dpi: Option<u32>,
    pub output_type: Option<String>,
    pub optimize: Option<u8>,
    pub jpeg_quality: Option<u8>,
    pub png_quality: Option<u8>,
    pub jbig2_lossy: Option<bool>,
    pub jbig2_page_group_size: Option<u16>,
    pub jbig2_threshold: Option<f64>,
    pub max_pages: Option<u32>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
}

#[napi]
pub fn recognize_pdf(
    image: Uint8Array,
    options: OcrOptions,
    pdf: PdfOptions,
    cancellation: &Cancellation,
) -> Result<AsyncTask<PdfTask>> {
    Ok(AsyncTask::new(PdfTask {
        input: RecognizeTask::new(image, options, cancellation)?,
        options: poe_tesseract::pdf::PdfOptions {
            skip_text: pdf.skip_text.unwrap_or(false),
            force_ocr: pdf.force_ocr.unwrap_or(false),
            deskew: pdf.deskew.unwrap_or(false),
            redo_ocr: pdf.redo_ocr.unwrap_or(false),
            pages: pdf.pages,
            rotate_pages: pdf.rotate_pages.unwrap_or(false),
            rotate_pages_threshold: pdf.rotate_pages_threshold.unwrap_or(15.) as f32,
            clean: pdf.clean.unwrap_or(false),
            clean_final: pdf.clean_final.unwrap_or(false),
            remove_background: pdf.remove_background.unwrap_or(false),
            oversample: pdf.oversample.unwrap_or(0),
            image_dpi: pdf.image_dpi,
            output_type: pdf.output_type.unwrap_or_else(|| "pdfa".into()),
            optimize: pdf.optimize.unwrap_or(1),
            jpeg_quality: pdf.jpeg_quality.unwrap_or(0),
            png_quality: pdf.png_quality.unwrap_or(0),
            jbig2_lossy: pdf.jbig2_lossy.unwrap_or(false),
            jbig2_page_group_size: pdf.jbig2_page_group_size.unwrap_or(0),
            jbig2_threshold: pdf.jbig2_threshold.unwrap_or(0.85) as f32,
            max_pages: pdf.max_pages.unwrap_or(100) as usize,
            title: pdf.title,
            author: pdf.author,
            subject: pdf.subject,
            keywords: pdf.keywords,
        },
    }))
}

#[napi(object)]
pub struct TesseractRequest {
    pub input: String,
    pub output: Option<String>,
    pub model_path: Option<String>,
    pub tessdata_dir: Option<String>,
    pub language: String,
    pub oem: u32,
    pub config: Vec<String>,
    pub user_words: Option<String>,
    pub user_patterns: Option<String>,
    pub psm: u32,
    pub dpi: Option<u32>,
    pub format: String,
    pub output_base: String,
    pub config_files: Vec<String>,
}

#[napi(object)]
pub struct TesseractLanguagesRequest {
    pub list_languages: bool,
    pub tessdata_dir: Option<String>,
}

#[napi]
pub fn parse_tesseract(
    args: Vec<String>,
) -> Result<Either3<String, TesseractRequest, TesseractLanguagesRequest>> {
    use poe_tesseract::cli::Action;
    match poe_tesseract::cli::parse_tesseract(&args).map_err(Error::from_reason)? {
        Action::Information(text) => Ok(Either3::A(text)),
        Action::Help => Ok(Either3::A(poe_tesseract::cli::HELP.into())),
        Action::Version => Ok(Either3::A(format!(
            "tesseract {}\n",
            poe_tesseract::version()
        ))),
        Action::Languages(tessdata_dir) => Ok(Either3::C(TesseractLanguagesRequest {
            list_languages: true,
            tessdata_dir,
        })),
        Action::Recognize(request) => {
            let model_path = request.tessdata_dir.as_ref().map(|dir| {
                format!(
                    "{dir}/{}.traineddata",
                    request.language.split('+').next().unwrap()
                )
            });
            let output = if request.psm == 2 || matches!(request.output.as_str(), "stdout" | "-") {
                None
            } else {
                Some(format!(
                    "{}.{}",
                    request.output,
                    if request.psm == 0 {
                        "osd"
                    } else {
                        &request.format
                    }
                ))
            };
            Ok(Either3::B(TesseractRequest {
                input: request.input,
                output,
                model_path,
                tessdata_dir: request.tessdata_dir,
                language: request.language,
                psm: request.psm,
                oem: request.oem,
                config: request.config,
                user_words: request.user_words,
                user_patterns: request.user_patterns,
                dpi: request.dpi,
                format: request.format,
                output_base: request.output,
                config_files: request.config_files,
            }))
        }
    }
}

#[napi(object)]
pub struct OcrMyPdfRequest {
    pub input: String,
    pub output: Option<String>,
    pub model_path: Option<String>,
    pub language: String,
    pub psm: u32,
    pub oem: u32,
    pub config_files: Vec<String>,
    pub oversample: u32,
    pub image_dpi: Option<u32>,
    pub force_ocr: bool,
    pub deskew: bool,
    pub redo_ocr: bool,
    pub pages: Option<String>,
    pub rotate_pages: bool,
    pub rotate_pages_threshold: f64,
    pub clean: bool,
    pub clean_final: bool,
    pub remove_background: bool,
    pub optimize: u8,
    pub jpeg_quality: u8,
    pub png_quality: u8,
    pub jbig2_lossy: bool,
    pub jbig2_page_group_size: u16,
    pub jbig2_threshold: f64,
    pub output_type: String,
    pub skip_text: bool,
    pub sidecar: Option<String>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub verbose: u8,
}

#[napi]
pub fn parse_ocrmypdf(args: Vec<String>) -> Result<Either<String, OcrMyPdfRequest>> {
    use poe_tesseract::cli::PdfAction;
    match poe_tesseract::cli::parse_ocrmypdf(&args).map_err(|error| {
        Error::new(
            if error.exit_code == 1 {
                Status::InvalidArg
            } else {
                Status::GenericFailure
            },
            error.message,
        )
    })? {
        PdfAction::Help => Ok(Either::A(poe_tesseract::cli::PDF_HELP.into())),
        PdfAction::Version => Ok(Either::A("16.10.4+poe\n".into())),
        PdfAction::Recognize(request) => Ok(Either::B(OcrMyPdfRequest {
            model_path: request.tessdata_dir.map(|dir| {
                format!(
                    "{dir}/{}.traineddata",
                    request.language.split('+').next().unwrap()
                )
            }),
            input: request.input,
            output: if request.output == "-" {
                None
            } else {
                Some(request.output)
            },
            language: request.language,
            psm: request.psm,
            oem: request.oem,
            config_files: request.config_files,
            oversample: request.oversample,
            image_dpi: request.image_dpi,
            force_ocr: request.force_ocr,
            deskew: request.deskew,
            redo_ocr: request.redo_ocr,
            pages: request.pages,
            rotate_pages: request.rotate_pages,
            rotate_pages_threshold: request.rotate_pages_threshold as f64,
            clean: request.clean,
            clean_final: request.clean_final,
            remove_background: request.remove_background,
            optimize: request.optimize,
            jpeg_quality: request.jpeg_quality,
            png_quality: request.png_quality,
            jbig2_lossy: request.jbig2_lossy,
            jbig2_page_group_size: request.jbig2_page_group_size,
            jbig2_threshold: request.jbig2_threshold as f64,
            output_type: request.output_type,
            skip_text: request.skip_text,
            sidecar: request.sidecar,
            title: request.title,
            author: request.author,
            subject: request.subject,
            keywords: request.keywords,
            verbose: request.verbose,
        })),
    }
}

#[napi]
pub fn model_sublanguages(model: Uint8Array) -> Result<Vec<String>> {
    poe_tesseract::model_sublanguages(&model)
        .map(|languages| languages.into_iter().map(str::to_owned).collect())
        .map_err(Error::from_reason)
}

#[napi]
pub fn image_list(bytes: Uint8Array) -> Result<Option<Vec<String>>> {
    poe_tesseract::image_list(&bytes).map_err(Error::from_reason)
}
