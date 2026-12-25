pub const HELP: &str = "Usage: tesseract INPUT OUTPUTBASE [options] [CONFIGFILE ...]\n\nRecognize text using the original Tesseract engine.\nUse stdin for INPUT and stdout or - for OUTPUTBASE to pipe bytes.\n\n  -l LANG             Language (default: eng)\n  --tessdata-dir DIR  Read LANG.traineddata from this directory\n  --psm MODE          Page segmentation mode (default: 3)\n  --oem MODE          OCR engine mode (0–3, default: 3)\n  -c NAME=VALUE       Set a supported recognition parameter; repeatable\n  --user-words FILE   Read additional words from FILE\n  --user-patterns FILE  Read recognition patterns from FILE\n  --dpi DPI           Override image resolution in DPI\n  --list-langs        List available language models\n  --version          Show the Tesseract engine version\n  --help             Show this help\n  --help-extra       Show options and segmentation/engine modes\n  --help-psm         Show page segmentation modes\n  --help-oem         Show OCR engine modes\n  --print-parameters  Print Tesseract parameters\n\nEnglish is bundled. Additional languages require model files.\nOutput configs (combine to write multiple artifacts):\n  txt, tsv, hocr, pdf, alto, page, makebox, lstmbox, wordstrbox,\n  unlv, get.images\nConfig files accept bounded recognition and renderer settings.\n";

pub const PSM_HELP: &str = "Page segmentation modes (PSM):
  0  Orientation and script detection (OSD) only.
  1  Automatic page segmentation with OSD.
  2  Automatic page segmentation, but no OSD or OCR.
  3  Fully automatic page segmentation, but no OSD. (Default)
  4  Assume a single column of text of variable sizes.
  5  Assume a single uniform block of vertically aligned text.
  6  Assume a single uniform block of text.
  7  Treat the image as a single text line.
  8  Treat the image as a single word.
  9  Treat the image as a single word in a circle.
 10  Treat the image as a single character.
 11  Sparse text. Find as much text as possible in no particular order.
 12  Sparse text with OSD.
 13  Raw line. Treat the image as a single text line, bypassing Tesseract-specific hacks.
";

pub const OEM_HELP: &str = "OCR Engine modes (OEM):
  0  Legacy engine only.
  1  Neural nets LSTM engine only.
  2  Legacy + LSTM engines.
  3  Default, based on what is available.
Legacy modes require a compatible supplied model.
";

fn tesseract_parameters(config: &[String]) -> Result<String, String> {
    // Validate before passing any caller-supplied values into the native API.
    crate::recognition_config(config)?;
    let engine = kreuzberg_tesseract::TesseractAPI::new().map_err(|e| e.to_string())?;
    engine.init_for_analyse_page().map_err(|e| e.to_string())?;
    for line in config {
        let (name, value) = line.split_once(' ').ok_or("Invalid OCR configuration")?;
        engine
            .set_variable(name, value)
            .map_err(|e| e.to_string())?;
    }
    // The native parameter table is fixed-size, not caller-sized. Bound its capture
    // independently of shell output budgets and never open a host file.
    let mut bytes = vec![0u8; 256 * 1024];
    let handle = engine
        .handle
        .lock()
        .map_err(|_| "OCR engine lock poisoned")?;
    unsafe extern "C" {
        fn PoeTesseractParameters(handle: *mut std::ffi::c_void, data: *mut u8, size: usize)
        -> i32;
    }
    let length = unsafe { PoeTesseractParameters(*handle, bytes.as_mut_ptr(), bytes.len()) };
    if length < 0 {
        return Err("OCR parameter output byte limit exceeded".into());
    }
    bytes.truncate(length as usize);
    let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    Ok(format!("Tesseract parameters:\n{text}"))
}

#[derive(Debug)]
pub enum Action {
    Help,
    Version,
    Information(String),
    Languages(Option<String>),
    Recognize(Box<Request>),
}

#[derive(Debug)]
pub struct Request {
    pub input: String,
    pub output: String,
    pub language: String,
    pub tessdata_dir: Option<String>,
    pub psm: u32,
    pub dpi: Option<u32>,
    pub oem: u32,
    pub config: Vec<String>,
    pub user_words: Option<String>,
    pub user_patterns: Option<String>,
    pub format: String,
    pub config_files: Vec<String>,
}

pub fn parse_tesseract(args: &[String]) -> Result<Action, String> {
    let mut request = Request {
        input: String::new(),
        output: String::new(),
        language: "eng".into(),
        tessdata_dir: None,
        psm: 3,
        dpi: None,
        oem: 3,
        config: Vec::new(),
        user_words: None,
        user_patterns: None,
        format: "txt".into(),
        config_files: Vec::new(),
    };
    let mut list_languages = false;
    let mut print_parameters = false;
    let mut language_set = false;
    let mut positionals = Vec::new();
    let mut options = true;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if options && arg == "--" {
            options = false;
            i += 1;
            continue;
        }
        if options {
            match arg {
                "--help" | "-h" => return Ok(Action::Help),
                "--version" | "-v" => return Ok(Action::Version),
                "--help-extra" => {
                    return Ok(Action::Information(format!(
                        "{HELP}\n{PSM_HELP}\n{OEM_HELP}"
                    )));
                }
                "--help-psm" => return Ok(Action::Information(PSM_HELP.into())),
                "--help-oem" => return Ok(Action::Information(OEM_HELP.into())),
                "--print-parameters" => {
                    print_parameters = true;
                    i += 1;
                    continue;
                }
                _ => {}
            }
        }
        if options && arg == "--list-langs" {
            list_languages = true;
            i += 1;
            continue;
        }
        if options
            && matches!(
                arg,
                "-l" | "--psm"
                    | "--dpi"
                    | "--tessdata-dir"
                    | "--oem"
                    | "-c"
                    | "--user-words"
                    | "--user-patterns"
            )
        {
            i += 1;
            let value = args
                .get(i)
                .ok_or_else(|| format!("{arg} requires a value"))?;
            match arg {
                "-l" => {
                    request.language = value.clone();
                    language_set = true;
                }
                "--tessdata-dir" => request.tessdata_dir = Some(value.clone()),
                "--psm" => {
                    request.psm = value
                        .parse()
                        .map_err(|_| "Invalid page segmentation mode")?
                }
                "--oem" => request.oem = value.parse().map_err(|_| "Invalid OCR engine mode")?,
                "--user-words" => request.user_words = Some(value.clone()),
                "--user-patterns" => request.user_patterns = Some(value.clone()),
                "-c" => {
                    let (name, value) = value.split_once('=').ok_or("Expected -c NAME=VALUE")?;
                    if name.is_empty()
                        || name.chars().any(char::is_whitespace)
                        || value.chars().any(char::is_control)
                    {
                        return Err("Invalid OCR configuration assignment".into());
                    }
                    request.config.push(format!("{name} {value}"));
                }
                "--dpi" => request.dpi = Some(value.parse().map_err(|_| "Invalid DPI")?),
                _ => unreachable!(),
            }
        } else if options && arg.starts_with('-') && arg != "-" {
            return Err(format!("Unsupported tesseract option: {arg}"));
        } else {
            positionals.push(arg);
        }
        i += 1;
    }
    if list_languages {
        return Ok(Action::Languages(request.tessdata_dir));
    }
    if print_parameters {
        if !positionals.is_empty() {
            return Err("Parameter listing accepts -c settings, not file operands".into());
        }
        return Ok(Action::Information(tesseract_parameters(&request.config)?));
    }
    if request.psm == 0 && !language_set {
        request.language = "osd".into();
    }
    if positionals.len() < 2 {
        return Err("Expected INPUT OUTPUTBASE and optional config files".into());
    }
    request.input = positionals[0].into();
    request.output = positionals[1].into();
    request.config_files = positionals[2..]
        .iter()
        .map(|value| (*value).into())
        .collect();
    if let Some(format) = positionals
        .get(2)
        .filter(|value| matches!(**value, "txt" | "tsv" | "hocr"))
    {
        request.format = (*format).into();
    }
    if request.psm > 13 {
        return Err("Page segmentation mode must be between 0 and 13".into());
    }
    if request.oem > 3 {
        return Err("OCR engine mode must be between 0 and 3".into());
    }
    if request
        .dpi
        .is_some_and(|dpi| dpi == 0 || dpi > i32::MAX as u32)
    {
        return Err("DPI must be positive and fit in signed 32 bits".into());
    }
    if !request.language.split('+').all(crate::valid_language) {
        return Err("Expected Tesseract language identifiers separated by '+'".into());
    }
    Ok(Action::Recognize(Box::new(request)))
}

pub const PDF_HELP: &str = "Usage: ocrmypdf [options] INPUT OUTPUT.pdf\n\nAdd searchable text to scanned PDFs or PNG/JPEG images.\n\n  -l, --language LANG  OCR languages, joined by + or repeated (default: eng)\n  --tessdata-dir DIR    Read language models from DIR\n  --tesseract-pagesegmode N  Page segmentation (3–11 or 13)\n  --tesseract-oem N     OCR engine mode (0–3, default: 3)\n  --tesseract-config FILE  Read supported recognition settings; repeatable\n  -s, --skip-text       Skip pages that already contain text\n  -f, --force-ocr       Rasterize all content and replace existing OCR\n  --redo-ocr           Replace invisible OCR, retaining visible text\n  --pages LIST         Select one-based pages and ranges (1,3-5)\n  -r, --rotate-pages   Correct sideways and upside-down pages\n  --rotate-pages-threshold N  Minimum orientation confidence (15)\n  -c, --clean          Remove isolated scan noise before OCR\n  --clean-final        Also clean the output page image\n  --remove-background  Normalize scanned page backgrounds\n  -d, --deskew          Straighten scanned page images\n  --sidecar [FILE]      Write recognized text (default: OUTPUT.pdf.txt)\n  --image-dpi DPI       Resolution of an input image (1 through 5000)\n  --oversample DPI      Minimum image resolution for OCR\n  --output-type TYPE   pdfa (default, PDF/A-2b), auto, pdfa-1, pdfa-2, pdfa-3, pdf, none\n  -O, --optimize N      Optimization level, 0 through 3 (default: 1)\n  --jpeg-quality Q     JPEG quality, 0–100 (0 selects level default)\n  --png-quality Q      Palette quality, 0–100 (100 requires exact colors)\n  --jbig2-lossy        Unavailable: no sandboxed JBIG2 encoder\n  --jbig2-threshold T  Classification threshold, 0.4–0.9\n  --title TEXT         Set document title (also --author, --subject, --keywords)\n  -j, --jobs N          Worker ceiling, 0 through 256 (engine runs serially)\n  -q, --quiet           Suppress informational logging\n  -v, --verbose [0-2]   Report processing summary on stderr\n  --pdf-renderer TYPE  auto or sandwich; hocr is unavailable\n  --[no-]progress-bar  Accepted; this engine has no interactive progress display\n  --use-threads        Accepted; this engine runs serially\n  --plugin MODULE      Unavailable: Python plugins cannot run in this sandbox\n  --version            Show OCRmyPDF compatibility version\n  --help               Show this help\n";

#[derive(Debug)]
pub enum PdfAction {
    Help,
    Version,
    Recognize(Box<PdfRequest>),
}

#[derive(Debug)]
pub struct PdfRequest {
    pub input: String,
    pub output: String,
    pub language: String,
    pub psm: u32,
    pub oem: u32,
    pub config_files: Vec<String>,
    pub tessdata_dir: Option<String>,
    pub oversample: u32,
    pub image_dpi: Option<u32>,
    pub skip_text: bool,
    pub force_ocr: bool,
    pub deskew: bool,
    pub redo_ocr: bool,
    pub pages: Option<String>,
    pub rotate_pages: bool,
    pub rotate_pages_threshold: f32,
    pub clean: bool,
    pub clean_final: bool,
    pub remove_background: bool,
    pub output_type: String,
    pub optimize: u8,
    pub jpeg_quality: u8,
    pub png_quality: u8,
    pub jbig2_lossy: bool,
    pub jbig2_page_group_size: u16,
    pub jbig2_threshold: f32,
    pub sidecar: Option<String>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub quiet: bool,
    pub verbose: u8,
}

/// argparse syntax errors use 2; valid but incompatible options use bad_args (1).
#[derive(Debug)]
pub struct PdfCliError {
    pub exit_code: u8,
    pub message: String,
}

impl From<String> for PdfCliError {
    fn from(message: String) -> Self {
        Self {
            exit_code: 2,
            message,
        }
    }
}

impl From<&str> for PdfCliError {
    fn from(message: &str) -> Self {
        Self {
            exit_code: 2,
            message: message.into(),
        }
    }
}

pub fn parse_ocrmypdf(args: &[String]) -> Result<PdfAction, PdfCliError> {
    const FLAG_OPTIONS: &[&str] = &[
        "--skip-text",
        "-s",
        "--force-ocr",
        "-f",
        "--deskew",
        "-d",
        "--redo-ocr",
        "--rotate-pages",
        "-r",
        "--clean",
        "-c",
        "--clean-final",
        "--remove-background",
        "--quiet",
        "-q",
        "--progress-bar",
        "--no-progress-bar",
        "--use-threads",
        "--jbig2-lossy",
    ];
    const VALUE_OPTIONS: &[&str] = &[
        "-l",
        "--language",
        "--tessdata-dir",
        "--oversample",
        "--image-dpi",
        "--output-type",
        "-O",
        "--optimize",
        "--jpeg-quality",
        "--jpg-quality",
        "--png-quality",
        "--jbig2-page-group-size",
        "--jbig2-threshold",
        "--mode",
        "--tesseract-pagesegmode",
        "--tesseract-oem",
        "--tesseract-config",
        "--pages",
        "--rotate-pages-threshold",
        "--title",
        "--author",
        "--subject",
        "--keywords",
        "--jobs",
        "-j",
        "--pdf-renderer",
        "--plugin",
    ];
    let mut request = PdfRequest {
        input: String::new(),
        output: String::new(),
        language: String::new(),
        psm: 3,
        oem: 3,
        config_files: Vec::new(),
        tessdata_dir: None,
        oversample: 0,
        image_dpi: None,
        skip_text: false,
        force_ocr: false,
        deskew: false,
        redo_ocr: false,
        pages: None,
        rotate_pages: false,
        rotate_pages_threshold: 15.,
        clean: false,
        clean_final: false,
        remove_background: false,
        output_type: "pdfa".into(),
        optimize: 1,
        jpeg_quality: 0,
        png_quality: 0,
        jbig2_lossy: false,
        jbig2_page_group_size: 0,
        jbig2_threshold: 0.85,
        sidecar: None,
        title: None,
        author: None,
        subject: None,
        keywords: None,
        quiet: false,
        verbose: 0,
    };
    let mut positional = Vec::new();
    let mut options = true;
    let mut i = 0;
    let mut short_tail = None;
    while i < args.len() {
        let raw = args[i].as_str();
        let short_option;
        let (arg, inline) = if options && raw.starts_with("--") {
            raw.split_once('=')
                .map_or((raw, None), |(key, value)| (key, Some(value)))
        } else if options && raw.starts_with('-') && raw.len() > 1 {
            let tail = short_tail.take().unwrap_or(&raw[1..]);
            let flag = tail.chars().next().unwrap();
            let rest = &tail[flag.len_utf8()..];
            short_option = format!("-{flag}");
            // Boolean options consume one character; value options consume the
            // remaining suffix (or the next argument), as argparse does.
            if matches!(flag, 's' | 'f' | 'd' | 'r' | 'c' | 'q' | 'h') {
                short_tail = (!rest.is_empty()).then_some(rest);
                (short_option.as_str(), None)
            } else {
                (
                    short_option.as_str(),
                    (!rest.is_empty()).then_some(rest.strip_prefix('=').unwrap_or(rest)),
                )
            }
        } else {
            (raw, None)
        };
        let arg = if options && arg.starts_with("--") && arg != "--" {
            let declared = FLAG_OPTIONS
                .iter()
                .chain(VALUE_OPTIONS)
                .chain(["--help", "--version", "--verbose", "--sidecar"].iter())
                .copied();
            if declared.clone().any(|option| option == arg) {
                arg
            } else {
                let mut matches = declared.filter(|option| option.starts_with(arg));
                match (matches.next(), matches.next()) {
                    (Some(option), None) => option,
                    (Some(_), Some(_)) => {
                        return Err(format!("Ambiguous ocrmypdf option: {arg}").into());
                    }
                    _ => arg,
                }
            }
        } else {
            arg
        };
        if options && raw == "--" {
            options = false;
        } else if options && matches!(arg, "--help" | "-h" | "--version") {
            if inline.is_some() {
                return Err(format!("{arg} does not take a value").into());
            }
            return Ok(if arg == "--version" {
                PdfAction::Version
            } else {
                PdfAction::Help
            });
        } else if options && FLAG_OPTIONS.contains(&arg) {
            if inline.is_some() {
                return Err(format!("{arg} does not take a value").into());
            }
            match arg {
                "--skip-text" | "-s" => request.skip_text = true,
                "--force-ocr" | "-f" => request.force_ocr = true,
                "--deskew" | "-d" => request.deskew = true,
                "--redo-ocr" => request.redo_ocr = true,
                "--rotate-pages" | "-r" => request.rotate_pages = true,
                "--clean" | "-c" => request.clean = true,
                "--clean-final" => {
                    request.clean = true;
                    request.clean_final = true;
                }
                "--remove-background" => request.remove_background = true,
                "--jbig2-lossy" => request.jbig2_lossy = true,
                "--quiet" | "-q" => request.quiet = true,
                _ => {}
            }
        } else if options && matches!(arg, "--verbose" | "-v") {
            let value = if let Some(value) = inline {
                value
            } else if args
                .get(i + 1)
                .is_some_and(|v| matches!(v.as_str(), "0" | "1" | "2"))
            {
                i += 1;
                args[i].as_str()
            } else {
                "1"
            };
            request.verbose = value.parse().map_err(|_| "Verbosity must be 0, 1 or 2")?;
            if request.verbose > 2 {
                return Err("Verbosity must be 0, 1 or 2".into());
            }
        } else if options && arg == "--sidecar" {
            request.sidecar = Some(if let Some(value) = inline {
                value.into()
            } else if args
                .get(i + 1)
                .is_some_and(|v| !v.starts_with('-') || v == "-")
            {
                i += 1;
                args[i].clone()
            } else {
                String::new()
            });
        } else if options && VALUE_OPTIONS.contains(&arg) {
            let value = if let Some(value) = inline {
                value
            } else {
                i += 1;
                args.get(i)
                    .ok_or_else(|| format!("{arg} requires a value"))?
                    .as_str()
            };
            match arg {
                "-l" | "--language" => {
                    for language in value.split('+') {
                        if !crate::valid_language(language) {
                            return Err("Expected language identifiers separated by '+'".into());
                        }
                        if !request.language.split('+').any(|item| item == language) {
                            if !request.language.is_empty() {
                                request.language.push('+');
                            }
                            request.language.push_str(language);
                        }
                    }
                }
                "--tesseract-pagesegmode" => {
                    request.psm = value
                        .parse()
                        .map_err(|_| "Invalid page segmentation mode")?
                }
                "--tesseract-oem" => {
                    request.oem = value.parse().map_err(|_| "Invalid OCR engine mode")?
                }
                "--tesseract-config" => request.config_files.push(value.into()),
                "--tessdata-dir" => request.tessdata_dir = Some(value.into()),
                "--image-dpi" => {
                    request.image_dpi = Some(value.parse().map_err(|_| "Invalid image DPI")?)
                }
                "--oversample" => request.oversample = value.parse().map_err(|_| "Invalid DPI")?,
                "--output-type" => request.output_type = value.into(),
                "-O" | "--optimize" => {
                    request.optimize = value.parse().map_err(|_| "Invalid optimization level")?
                }
                "--jpeg-quality" | "--jpg-quality" => {
                    request.jpeg_quality = value
                        .parse()
                        .map_err(|_| "JPEG quality must be between 0 and 100")?
                }
                "--png-quality" => {
                    request.png_quality = value
                        .parse()
                        .map_err(|_| "PNG quality must be between 0 and 100")?
                }
                "--jbig2-page-group-size" => {
                    request.jbig2_page_group_size = value
                        .parse()
                        .map_err(|_| "JBIG2 page group size must be between 1 and 10000")?;
                    if request.jbig2_page_group_size == 0 {
                        return Err("JBIG2 page group size must be between 1 and 10000".into());
                    }
                }
                "--jbig2-threshold" => {
                    request.jbig2_threshold = value
                        .parse()
                        .map_err(|_| "JBIG2 threshold must be between 0.4 and 0.9")?
                }
                "--pages" => {
                    page_ranges(value)?;
                    request.pages = Some(value.into());
                }
                "--rotate-pages-threshold" => {
                    request.rotate_pages_threshold = value
                        .parse()
                        .map_err(|_| "Invalid orientation confidence threshold")?
                }
                "--title" => request.title = Some(value.into()),
                "--author" => request.author = Some(value.into()),
                "--subject" => request.subject = Some(value.into()),
                "--keywords" => request.keywords = Some(value.into()),
                "--jobs" | "-j" => {
                    let jobs: u16 = value
                        .parse()
                        .map_err(|_| "Jobs must be between 0 and 256")?;
                    if jobs > 256 {
                        return Err("Jobs must be between 0 and 256".into());
                    }
                }
                "--pdf-renderer" => match value {
                    "auto" | "sandwich" => {}
                    "hocr" => {
                        return Err(PdfCliError {
                            exit_code: 1,
                            message: "The hocr PDF renderer is unavailable; use auto or sandwich"
                                .into(),
                        });
                    }
                    _ => return Err(format!("Invalid PDF renderer: {value}").into()),
                },
                "--plugin" => {
                    return Err(PdfCliError {
                        exit_code: 1,
                        message: "Python plugins are unavailable in the sandboxed OCR engine"
                            .into(),
                    });
                }
                "--mode" => match value {
                    "default" => {}
                    "skip" => request.skip_text = true,
                    "force" => request.force_ocr = true,
                    "redo" => request.redo_ocr = true,
                    _ => return Err(format!("Invalid OCR mode: {value}").into()),
                },
                _ => unreachable!(),
            }
        } else if options && arg.starts_with('-') && arg != "-" {
            return Err(format!("Unsupported ocrmypdf option: {arg}").into());
        } else {
            positional.push(raw);
        }
        if short_tail.is_none() {
            i += 1;
        }
    }
    if positional.len() != 2 {
        return Err("Expected INPUT OUTPUT.pdf".into());
    }
    request.input = positional[0].into();
    request.output = positional[1].into();
    if request.sidecar.as_deref() == Some("") {
        request.sidecar = Some(format!("{}.txt", request.output));
    }
    if request.image_dpi.is_some_and(|dpi| dpi == 0 || dpi > 5000) {
        return Err("Image DPI must be between 1 and 5000".into());
    }
    if request.oversample > 5000 {
        return Err("Oversample DPI must be between 0 and 5000".into());
    }
    validate_optimization(
        request.optimize,
        request.jpeg_quality,
        request.png_quality,
        request.jbig2_lossy,
        request.jbig2_page_group_size,
        request.jbig2_threshold,
    )?;
    if !matches!(
        request.output_type.as_str(),
        "auto" | "pdf" | "pdfa" | "pdfa-1" | "pdfa-2" | "pdfa-3" | "none"
    ) {
        return Err(format!("Invalid output type: {}", request.output_type).into());
    }
    if request.quiet && request.verbose > 0 {
        return Err(PdfCliError {
            exit_code: 1,
            message: "Choose only one of --quiet and --verbose".into(),
        });
    }
    if [request.skip_text, request.force_ocr, request.redo_ocr]
        .into_iter()
        .filter(|v| *v)
        .count()
        > 1
    {
        return Err(PdfCliError {
            exit_code: 1,
            message: "Choose only one of --skip-text, --force-ocr and --redo-ocr".into(),
        });
    }
    if request.redo_ocr && (request.deskew || request.clean_final || request.remove_background) {
        return Err(PdfCliError {
            exit_code: 1,
            message:
                "--redo-ocr cannot be combined with --deskew, --clean-final or --remove-background"
                    .into(),
        });
    }
    if !request.rotate_pages_threshold.is_finite() || request.rotate_pages_threshold < 0. {
        return Err("Orientation confidence threshold must be finite and nonnegative".into());
    }

    if request.language.is_empty() {
        request.language = "eng".into();
    }
    if request.psm > 13 || matches!(request.psm, 0 | 1 | 2 | 12) {
        return Err("Supported page segmentation modes are 3–11 and 13".into());
    }
    if request.oem > 3 {
        return Err("OCR engine mode must be between 0 and 3".into());
    }
    if request.sidecar.as_ref().is_some_and(|path| {
        path == &request.output || request.input != "-" && path == &request.input
    }) {
        return Err(PdfCliError {
            exit_code: 1,
            message: "Sidecar must differ from input and PDF output".into(),
        });
    }
    Ok(PdfAction::Recognize(Box::new(request)))
}

/// Keep ranges compact: a caller-supplied endpoint must not allocate that many pages.
pub fn page_ranges(value: &str) -> Result<Vec<(u32, u32)>, String> {
    value
        .split(',')
        .map(|part| {
            let part = part.trim();
            let (first, last) = part.split_once('-').unwrap_or((part, part));
            let first: u32 = first.parse().map_err(|_| "Invalid page range")?;
            let last: u32 = last.parse().map_err(|_| "Invalid page range")?;
            if first == 0 || last < first {
                return Err("Page ranges must be positive and ascending".into());
            }
            Ok((first, last))
        })
        .collect()
}

/// JBIG2 is optional upstream; this runtime never invokes a host encoder.
pub(crate) fn validate_optimization(
    level: u8,
    jpeg: u8,
    png: u8,
    jbig2_lossy: bool,
    group_size: u16,
    threshold: f32,
) -> Result<(), String> {
    if level > 3 {
        return Err("Optimization level must be between 0 and 3".into());
    }
    if jpeg > 100 || png > 100 {
        return Err("Image quality must be between 0 and 100".into());
    }
    if group_size > 10000 {
        return Err("JBIG2 page group size must be between 1 and 10000".into());
    }
    if !threshold.is_finite() || !(0.4..=0.9).contains(&threshold) {
        return Err("JBIG2 threshold must be between 0.4 and 0.9".into());
    }
    if level > 0 && jbig2_lossy {
        return Err("JBIG2 encoding is unavailable in the sandboxed OCR engine".into());
    }
    Ok(())
}
