use poe_tesseract::{ENGLISH, OSD, english_model, osd_model};

#[test]
fn embedded_models_preserve_canonical_bytes_and_share_decoded_storage() {
    for (load, expected) in [
        (english_model as fn() -> &'static [u8], ENGLISH),
        (osd_model as fn() -> &'static [u8], OSD),
    ] {
        let bytes = load();
        assert!(bytes == expected, "embedded model bytes changed");
        assert!(std::ptr::eq(bytes.as_ptr(), load().as_ptr()));
    }
}
