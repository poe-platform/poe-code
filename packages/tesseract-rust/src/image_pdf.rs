//! Single PNG to an ordinary searchable PDF. No PDF rasterizer or shell dependency.
use crate::pdf_image as image_input;
use crate::{
    Options,
    pdf_render::{PdfFont, PdfOutput},
    recognize, remaining_time,
};
use lopdf::{Object, Stream, dictionary};
use std::time::Instant;

pub fn recognize_png(bytes: &[u8], options: &Options<'_>) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    remaining_time(options, started)?;
    if bytes.len() > options.limits.max_input_bytes {
        return Err("OCR input byte limit exceeded".into());
    }
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Invalid OCR image: expected PNG".into());
    }
    let dpi = options
        .dpi
        .filter(|dpi| (1..=5000).contains(dpi))
        .ok_or("Invalid image resolution: specify DPI from 1 through 5000")?;
    let mut doc = image_input::document(bytes, options, Some(dpi))?;
    let result = recognize(
        bytes,
        &Options {
            limits: crate::Limits {
                timeout_ms: remaining_time(options, started)?,
                ..options.limits
            },
            ..*options
        },
    )?;
    remaining_time(options, started)?;
    let page_id = doc.get_pages()[&1];
    let rect = [
        0.,
        0.,
        f64::from(result.width) * 72. / f64::from(dpi),
        f64::from(result.height) * 72. / f64::from(dpi),
    ];
    let font = PdfFont::new(&mut doc, &result.text)?;
    // Contents arrays concatenate streams; delimit the preceding image operator.
    let mut overlay = vec![b'\n'];
    overlay.extend(font.overlay("OCR", &result, rect, 0, 72. / f64::from(dpi))?);
    let text = doc.add_object(Stream::new(dictionary! {}, overlay));
    let mut contents: Vec<_> = doc
        .get_page_contents(page_id)
        .into_iter()
        .map(Object::Reference)
        .collect();
    contents.push(Object::Reference(text));
    let page = doc.get_dictionary_mut(page_id).map_err(|e| e.to_string())?;
    page.get_mut(b"Resources")
        .and_then(Object::as_dict_mut)
        .map_err(|e| e.to_string())?
        .set("Font", dictionary! { "OCR" => font.id });
    page.set("Contents", contents);
    doc.compress();
    let mut output = PdfOutput {
        bytes: Vec::new(),
        remaining: options.limits.max_output_bytes,
    };
    doc.save_to(&mut output).map_err(|e| e.to_string())?;
    remaining_time(options, started)?;
    Ok(output.bytes)
}
