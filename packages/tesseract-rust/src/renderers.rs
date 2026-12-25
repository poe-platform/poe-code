//! Render only requested artifacts from the same recognition, without native file I/O.
use crate::Options;
use kreuzberg_tesseract::TesseractAPI;
use std::{
    ffi::{CStr, c_char, c_void},
    io::Cursor,
};

const FORMATS: [(&str, &str); 11] = [
    ("tessedit_create_txt", "txt"),
    ("tessedit_create_hocr", "hocr"),
    ("tessedit_create_alto", "xml"),
    ("tessedit_create_page_xml", "page.xml"),
    ("tessedit_create_tsv", "tsv"),
    ("tessedit_create_pdf", "pdf"),
    ("tessedit_write_unlv", "unlv"),
    ("tessedit_create_lstmbox", "box"),
    ("tessedit_create_boxfile", "box"),
    ("tessedit_create_wordstrbox", "box"),
    ("tessedit_write_images", "processed.tif"),
];
pub(crate) fn parameter(name: &str) -> bool {
    FORMATS.iter().any(|(key, _)| *key == name) || name == "textonly_pdf"
}

#[derive(Debug)]
pub struct Artifact {
    pub extension: &'static str,
    pub data: Vec<u8>,
}

pub(crate) struct Renderers<'a> {
    input_name: &'a str,
    enabled: [bool; 11],
    artifacts: Vec<Artifact>,
    remaining: usize,
    #[cfg(feature = "pdf")]
    pdf: Option<crate::pdf::ImagePdf>,
    processed: Vec<(u32, u32, Vec<u8>)>,
}

impl<'a> Renderers<'a> {
    pub(crate) fn new(options: &Options<'a>) -> Result<Self, String> {
        crate::recognition_config(options.config)?;
        let mut enabled = [false; 11];
        let mut _text_only = false;
        for text in options.config {
            for line in text.lines().map(str::trim) {
                if let Some((name, value)) = line.split_once(char::is_whitespace) {
                    if let Some(index) = FORMATS.iter().position(|(key, _)| *key == name) {
                        enabled[index] = value.trim() == "1";
                    } else if name == "textonly_pdf" {
                        _text_only = value.trim() == "1";
                    }
                }
            }
        }
        if !enabled[..10].iter().any(|value| *value) {
            enabled[0] = true;
        }
        // The upstream renderers share these filenames. Reject collisions before writing.
        if enabled[7..10].iter().filter(|value| **value).count() > 1 {
            return Err("Choose one box renderer per output base".into());
        }
        #[cfg(not(feature = "pdf"))]
        if enabled[5] {
            return Err("PDF rendering requires the pdf feature".into());
        }
        let artifacts = FORMATS
            .iter()
            .zip(enabled)
            .filter(|(_, enabled)| *enabled)
            .map(|((_, extension), _)| Artifact {
                extension,
                data: Vec::new(),
            })
            .collect();
        Ok(Self {
            input_name: options.input_name.unwrap_or_default(),
            enabled,
            artifacts,
            remaining: options.limits.max_output_bytes,
            #[cfg(feature = "pdf")]
            pdf: enabled[5].then(|| crate::pdf::ImagePdf::new(_text_only)),
            processed: Vec::new(),
        })
    }

    fn append(&mut self, extension: &str, data: &[u8]) -> Result<(), String> {
        self.remaining = self
            .remaining
            .checked_sub(data.len())
            .ok_or("OCR output byte limit exceeded")?;
        self.artifacts
            .iter_mut()
            .find(|item| item.extension == extension)
            .unwrap()
            .data
            .extend_from_slice(data);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn page(
        &mut self,
        engine: &TesseractAPI,
        _image: &[u8],
        page: i32,
        text: &str,
        tsv: &str,
        hocr: &str,
        recovered: &[crate::framed::Word],
    ) -> Result<(), String> {
        for (index, (_, extension)) in FORMATS.iter().enumerate() {
            if !self.enabled[index] {
                continue;
            }
            if page == 0 {
                let prefix = match index {
                    1 => format!(
                        concat!(
                            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n",
                            "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\"\n",
                            "    \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\n",
                            "<html xmlns=\"http://www.w3.org/1999/xhtml\" xml:lang=\"en\" lang=\"en\">\n",
                            " <head>\n  <title></title>\n",
                            "  <meta http-equiv=\"Content-Type\" content=\"text/html;charset=utf-8\"/>\n",
                            "  <meta name='ocr-system' content='tesseract {}' />\n",
                            "  <meta name='ocr-capabilities' content='ocr_page ocr_carea ocr_par ocr_line ocrx_word ocrp_dir ocrp_lang ocrp_wconf'/>\n",
                            " </head>\n <body>\n",
                        ),
                        crate::version(),
                    ),
                    2 => format!(
                        concat!(
                            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n",
                            "<alto xmlns=\"http://www.loc.gov/standards/alto/ns-v3#\"><Description>",
                            "<MeasurementUnit>pixel</MeasurementUnit><sourceImageInformation><fileName>{}</fileName></sourceImageInformation>",
                            "<OCRProcessing ID=\"OCR_0\"><ocrProcessingStep><processingSoftware>",
                            "<softwareName>Tesseract</softwareName><softwareVersion>{}</softwareVersion>",
                            "</processingSoftware></ocrProcessingStep></OCRProcessing></Description><Layout>\n",
                        ),
                        self.input_name
                            .replace('&', "&amp;")
                            .replace('<', "&lt;")
                            .replace('>', "&gt;")
                            .replace('"', "&quot;")
                            .replace('\'', "&apos;"),
                        crate::version(),
                    ),
                    4 => {
                        "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n".into()
                    }
                    _ => String::new(),
                };
                self.append(extension, prefix.as_bytes())?;
            }
            match index {
                0 => {
                    if page > 0 {
                        self.append(extension, b"\x0c")?;
                    }
                    self.append(extension, text.as_bytes())?;
                }
                1 => self.append(extension, hocr.as_bytes())?,
                4 => self.append(extension, tsv.as_bytes())?,
                5 => {
                    #[cfg(feature = "pdf")]
                    self.pdf.as_mut().unwrap().page(
                        _image,
                        text,
                        tsv,
                        engine
                            .get_source_y_resolution()
                            .map_err(|e| e.to_string())? as u32,
                    )?;
                }
                10 => {
                    let handle = engine
                        .handle
                        .lock()
                        .map_err(|_| "OCR engine lock poisoned")?;
                    let mut width = 0;
                    let mut height = 0;
                    let pixels = unsafe { PoeTesseractThreshold(*handle, &mut width, &mut height) };
                    if pixels.is_null() {
                        return Err("Could not render processed image".into());
                    }
                    let data = unsafe {
                        std::slice::from_raw_parts(pixels, width as usize * height as usize)
                    };
                    self.processed.push((width, height, data.to_vec()));
                    unsafe {
                        PoeTesseractFreePixels(pixels);
                    }
                }
                _ => {
                    let handle = engine
                        .handle
                        .lock()
                        .map_err(|_| "OCR engine lock poisoned")?;
                    let value = unsafe { PoeTesseractRender(*handle, index as i32, page) };
                    if value.is_null() {
                        return Err("Could not render OCR output".into());
                    }
                    let data = unsafe { CStr::from_ptr(value).to_bytes().to_vec() };
                    unsafe {
                        TessDeleteText(value);
                    }
                    if recovered.is_empty() || index == 6 {
                        self.append(extension, &data)?;
                        // UNLV is Latin-1, unlike the UTF-8 layout renderers.
                        if index == 6 {
                            for word in recovered {
                                let character = word.text.chars().next().unwrap();
                                self.append(
                                    extension,
                                    &[u8::try_from(character).unwrap_or(b'~'), b'\n'],
                                )?;
                            }
                        }
                    } else {
                        let mut data = String::from_utf8(data).map_err(|e| e.to_string())?;
                        crate::framed::append(&mut data, recovered, index, page);
                        self.append(extension, data.as_bytes())?;
                    }
                    if index == 3 {
                        self.append(extension, b"</Page>\n")?;
                    }
                }
            }
        }
        Ok(())
    }

    pub(crate) fn finish(mut self, legacy_bytes: usize) -> Result<Vec<Artifact>, String> {
        self.remaining = self
            .remaining
            .checked_sub(legacy_bytes)
            .ok_or("OCR output byte limit exceeded")?;
        for (index, extension, suffix) in [
            (1, "hocr", " </body>\n</html>\n"),
            (2, "xml", "</Layout></alto>\n"),
            (3, "page.xml", "</PcGts>\n"),
        ] {
            if self.enabled[index] {
                self.append(extension, suffix.as_bytes())?;
            }
        }
        #[cfg(feature = "pdf")]
        if let Some(pdf) = self.pdf.take() {
            let bytes = pdf.finish(self.remaining)?;
            self.append("pdf", &bytes)?;
        }
        if self.enabled[10] {
            let mut output = Cursor::new(Vec::new());
            {
                let mut encoder = tiff::encoder::TiffEncoder::new(&mut output)
                    .map_err(|e| e.to_string())?
                    .with_compression(tiff::encoder::Compression::Packbits);
                for (width, height, pixels) in &self.processed {
                    encoder
                        .write_image::<tiff::encoder::colortype::Gray8>(*width, *height, pixels)
                        .map_err(|e| e.to_string())?;
                }
            }
            self.append("processed.tif", output.get_ref())?;
        }
        // Upstream inserts each subsequent renderer immediately after the first.
        let processed = self
            .artifacts
            .iter()
            .position(|item| item.extension == "processed.tif")
            .map(|index| self.artifacts.remove(index));
        let mut ordered = self.artifacts;
        if let Some(index) = ordered.iter().position(|item| item.extension == "txt") {
            let text = ordered.remove(index);
            ordered.push(text);
        }
        if ordered.len() > 1 {
            ordered[1..].reverse();
        }
        if let Some(processed) = processed {
            ordered.push(processed);
        }
        Ok(ordered)
    }
}

unsafe extern "C" {
    fn PoeTesseractRender(handle: *mut c_void, format: i32, page: i32) -> *mut c_char;
    fn TessDeleteText(text: *mut c_char);
    fn PoeTesseractThreshold(handle: *mut c_void, width: *mut u32, height: *mut u32) -> *mut u8;
    fn PoeTesseractFreePixels(pixels: *mut u8);
}
