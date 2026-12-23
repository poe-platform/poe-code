use std::ffi::{CStr, c_char, c_void};

pub(crate) struct Diagnostics(*mut c_void);

impl Diagnostics {
    pub(crate) fn new(limit: usize) -> Result<Self, String> {
        let handle = unsafe { PoeTesseractDiagnosticsStart(limit) };
        if handle.is_null() {
            return Err("Could not capture OCR diagnostics".into());
        }
        Ok(Self(handle))
    }

    pub(crate) fn text(&self) -> Result<&str, String> {
        let text = unsafe { PoeTesseractDiagnosticsText(self.0) };
        if text.is_null() {
            return Err("OCR output byte limit exceeded".into());
        }
        unsafe { CStr::from_ptr(text) }
            .to_str()
            .map_err(|_| "Invalid OCR diagnostics".into())
    }
}

impl Drop for Diagnostics {
    fn drop(&mut self) {
        unsafe { PoeTesseractDiagnosticsEnd(self.0) };
    }
}

unsafe extern "C" {
    fn PoeTesseractDiagnosticsStart(limit: usize) -> *mut c_void;
    fn PoeTesseractDiagnosticsText(handle: *mut c_void) -> *const c_char;
    fn PoeTesseractDiagnosticsEnd(handle: *mut c_void);
}
