use std::sync::OnceLock;

// Retain the public constants for native callers that need compile-time bytes.
pub const ENGLISH: &[u8] = include_bytes!("../assets/eng.traineddata");
pub const OSD: &[u8] = include_bytes!("../assets/osd.traineddata");

fn decode_model(mut compressed: &[u8], length: usize) -> Box<[u8]> {
    let mut bytes = Vec::with_capacity(length);
    brotli::BrotliDecompress(&mut compressed, &mut bytes).expect("valid bundled OCR model");
    assert_eq!(bytes.len(), length, "invalid bundled OCR model length");
    bytes.into_boxed_slice()
}

/// Borrow the bundled English model, decoded once across recognition calls.
pub fn english_model() -> &'static [u8] {
    static MODEL: OnceLock<Box<[u8]>> = OnceLock::new();
    MODEL.get_or_init(|| {
        decode_model(
            include_bytes!(concat!(env!("OUT_DIR"), "/eng.traineddata.br")),
            ENGLISH.len(),
        )
    })
}

/// Borrow the bundled orientation model, decoded only when selected.
pub fn osd_model() -> &'static [u8] {
    static MODEL: OnceLock<Box<[u8]>> = OnceLock::new();
    MODEL.get_or_init(|| {
        decode_model(
            include_bytes!(concat!(env!("OUT_DIR"), "/osd.traineddata.br")),
            OSD.len(),
        )
    })
}
