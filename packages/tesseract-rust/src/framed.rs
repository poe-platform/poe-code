//! Recover isolated numerals rejected by automatic textline segmentation.
use crate::{Monitor, Options, PoeTesseractRecognize, prepare, remaining_time};
use kreuzberg_tesseract::{TessPageSegMode, TesseractAPI};
use std::{ffi::c_void, time::Instant};

pub(crate) struct Word {
    pub text: String,
    pub bounds: [i32; 4],
    pub confidence: f32,
    pub block: usize,
    pub height: u32,
}

pub(crate) fn components(
    engine: &TesseractAPI,
    options: &Options<'_>,
) -> Result<Vec<[i32; 5]>, String> {
    // Explicit block/line/word/character modes retain their requested scope.
    if !matches!(options.psm, 1 | 3 | 11 | 12) {
        return Ok(Vec::new());
    }
    {
        let handle = engine
            .handle
            .lock()
            .map_err(|_| "OCR engine lock poisoned")?;
        let mut count = 0;
        let data = unsafe { PoeTesseractComponents(*handle, &mut count) };
        if data.is_null() {
            return Err("Could not inspect OCR components".into());
        }
        let components =
            unsafe { std::slice::from_raw_parts(data.cast::<[i32; 5]>(), count) }.to_vec();
        unsafe { PoeTesseractFreeComponents(data) };
        Ok(components)
    }
}

pub(crate) fn recover(
    components: &[[i32; 5]],
    image: &[u8],
    options: &Options<'_>,
    started: Instant,
    tsv: &str,
) -> Result<Vec<Word>, String> {
    let frames: Vec<_> = components.iter().filter(|b| b[4] != 0).collect();
    if frames.is_empty() {
        return Ok(Vec::new());
    }
    let mut occupied = Vec::new();
    let mut block = 0;
    for row in tsv.lines() {
        let cells: Vec<_> = row.split('\t').collect();
        if cells.len() == 12 {
            block = block.max(cells[2].parse::<usize>().unwrap_or(0));
            if cells[0] == "5" && !cells[11].trim().is_empty() {
                let [x, y, w, h] =
                    std::array::from_fn(|i| cells[6 + i].parse::<i32>().unwrap_or(0));
                occupied.push([x, y, x + w, y + h]);
            }
        }
    }
    let mut crop_engine = None;
    let mut recovered = Vec::new();
    let mut retained = 0;
    for b in components {
        remaining_time(options, started)?;
        let [x, y, right, bottom, _] = *b;
        if b[4] != 0 {
            continue;
        }
        let Some(frame) = frames
            .iter()
            .filter(|f| x > f[0] && y > f[1] && right < f[2] && bottom < f[3])
            .min_by_key(|f| i64::from(f[2] - f[0]) * i64::from(f[3] - f[1]))
        else {
            continue;
        };
        if occupied
            .iter()
            .any(|o| x < o[2] && right > o[0] && y < o[3] && bottom > o[1])
        {
            continue;
        }
        // A little surrounding white space lets the recognizer estimate the
        // baseline without including the enclosing frame itself.
        let pad = (bottom - y) / 2;
        let left = (x - pad).max(frame[0] + 1);
        let top = (y - pad).max(frame[1] + 1);
        let width = (right + pad).min(frame[2] - 1) - left;
        let height = (bottom + pad).min(frame[3] - 1) - top;
        if crop_engine.is_none() {
            // Initialize with the original language/OSD selection, then change
            // only segmentation for the bounded recognition rectangle.
            let prepared = prepare(image, options)?;
            prepared
                .0
                .set_page_seg_mode(TessPageSegMode::PSM_SINGLE_CHAR)
                .map_err(|e| e.to_string())?;
            crop_engine = Some(prepared);
        }
        let (crop, _, image_height, _) = crop_engine.as_ref().unwrap();
        crop.set_rectangle(left, top, width, height)
            .map_err(|e| e.to_string())?;
        let monitor = Monitor::new(options, remaining_time(options, started)?)?;
        let handle = crop.handle.lock().map_err(|_| "OCR engine lock poisoned")?;
        let status = unsafe { PoeTesseractRecognize(*handle, monitor.0, std::ptr::null(), 0) };
        drop(handle);
        remaining_time(options, started)?;
        if status != 0 {
            return Err("OCR recognition failed or exceeded its deadline".into());
        }
        let text = crop.get_utf8_text().map_err(|e| e.to_string())?;
        let text = text.trim();
        // Do not turn frame borders, bullets or drawings into searchable text.
        // There is no digit whitelist: confidence is measured against the full
        // caller-selected model and its character restrictions.
        if text.chars().count() != 1 || !text.chars().all(char::is_numeric) {
            continue;
        }
        let layout = crop.get_tsv_text(0).map_err(|e| e.to_string())?;
        let words: Vec<_> = layout
            .lines()
            .map(|row| row.split('\t').collect::<Vec<_>>())
            .filter(|row| row.len() == 12 && row[0] == "5")
            .collect();
        if words.len() != 1 {
            continue;
        }
        let word = &words[0];
        let confidence = word[10].parse::<f32>().unwrap_or(0.);
        let [wx, wy, ww, wh] = std::array::from_fn(|i| word[6 + i].parse::<i32>().unwrap_or(0));
        if confidence < 90. || wx < x || wy < y || wx + ww > right || wy + wh > bottom {
            continue;
        }
        block += 1;
        retained += std::mem::size_of::<Word>() + text.len();
        if retained > options.limits.max_output_bytes {
            return Err("OCR output byte limit exceeded".into());
        }
        let bounds = [wx, wy, wx + ww, wy + wh];
        occupied.push(bounds);
        recovered.push(Word {
            text: text.into(),
            bounds,
            confidence,
            block,
            height: *image_height,
        });
    }
    Ok(recovered)
}

unsafe extern "C" {
    fn PoeTesseractComponents(handle: *mut c_void, count: *mut usize) -> *mut i32;
    fn PoeTesseractFreeComponents(boxes: *mut i32);
}

impl Word {
    pub fn render(&self, format: usize, page: i32) -> String {
        let [x, y, right, bottom] = self.bounds;
        let (w, h) = (right - x, bottom - y);
        let height = self.height;
        let text = &self.text;
        let block = self.block;
        let conf = self.confidence;
        let id = format!("recovered_{}_{}", page + 1, block);
        match format {
            1 => format!(
                "<div class='ocr_carea' id='block_{id}' title='bbox {x} {y} {right} {bottom}'><p class='ocr_par' id='par_{id}'><span class='ocr_line' id='line_{id}' title='bbox {x} {y} {right} {bottom}; baseline 0 0'><span class='ocrx_word' id='word_{id}' title='bbox {x} {y} {right} {bottom}; x_wconf {}'>{text}</span></span></p></div>\n",
                conf.round()
            ),
            2 => format!(
                "<TextBlock ID='block_{id}' HPOS='{x}' VPOS='{y}' WIDTH='{w}' HEIGHT='{h}'><TextLine ID='line_{id}' HPOS='{x}' VPOS='{y}' WIDTH='{w}' HEIGHT='{h}'><String ID='word_{id}' HPOS='{x}' VPOS='{y}' WIDTH='{w}' HEIGHT='{h}' WC='{}' CONTENT='{text}'/></TextLine></TextBlock>\n",
                conf / 100.
            ),
            3 => {
                let coords =
                    format!("<Coords points='{x},{y} {right},{y} {right},{bottom} {x},{bottom}'/>");
                let value = format!(
                    "<TextEquiv conf='{}'><Unicode>{text}</Unicode></TextEquiv>",
                    conf / 100.
                );
                format!(
                    "<TextRegion id='region_{id}'>{coords}<TextLine id='line_{id}'>{coords}<Word id='word_{id}'>{coords}{value}</Word>{value}</TextLine>{value}</TextRegion>\n"
                )
            }
            4 => (2..=5)
                .map(|level| {
                    format!(
                        "{level}\t{}\t{block}\t{}\t{}\t{}\t{x}\t{y}\t{w}\t{h}\t{}\t{}\n",
                        page + 1,
                        usize::from(level >= 3),
                        usize::from(level >= 4),
                        usize::from(level == 5),
                        if level == 5 {
                            conf.to_string()
                        } else {
                            "-1".into()
                        },
                        if level == 5 { text } else { "" }
                    )
                })
                .collect(),
            7 => format!(
                "{text} {x} {} {right} {} {page}\n\t {x} {} {right} {} {page}\n",
                height as i32 - bottom,
                height as i32 - y,
                height as i32 - bottom,
                height as i32 - y
            ),
            8 => format!(
                "{text} {x} {} {right} {} {page}\n",
                height as i32 - bottom,
                height as i32 - y
            ),
            9 => format!(
                "WordStr {x} {} {right} {} {page} #{text} \n\t {} {} {} {} {page}\n",
                height as i32 - bottom,
                height as i32 - y,
                right + 1,
                height as i32 - bottom,
                right + 5,
                height as i32 - y
            ),
            _ => unreachable!(),
        }
    }
}

pub(crate) fn append(output: &mut String, words: &[Word], format: usize, page: i32) {
    if words.is_empty() {
        return;
    }
    if format == 3 {
        let references: String = words
            .iter()
            .map(|word| {
                format!(
                    "<RegionRefIndexed index='{}' regionRef='region_recovered_{}_{}'/>\n",
                    word.block,
                    page + 1,
                    word.block
                )
            })
            .collect();
        output.insert_str(output.find("</OrderedGroup>").unwrap(), &references);
    }
    // These envelopes are emitted by our native renderer, never caller input.
    // Retain its page and all original blocks verbatim.
    let end = match format {
        1 => output.rfind("</div>").unwrap(),
        2 => output.rfind("</PrintSpace>").unwrap(),
        _ => output.len(),
    };
    let additions: String = words.iter().map(|word| word.render(format, page)).collect();
    output.insert_str(end, &additions);
}
