#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn admit(length: usize) -> bool;
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_arithmetic(operator: u8, left: f64, right: f64) -> f64 {
    crate::arithmetic(operator, left, right)
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_input(length: usize) -> *mut String {
    Box::into_raw(Box::new("\0".repeat(length)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_strtonum(value: *const String) -> f64 {
    crate::strtonum(unsafe { &*value })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_number(value: *const String, length: usize, numeric: *mut bool) -> f64 {
    let (number, is_numeric) = crate::parse_number(&unsafe { &*value }[..length]);
    unsafe { *numeric = is_numeric; }
    number
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_format(
    value: f64,
    conversion: u8,
    precision: f64,
    alternate: bool,
) -> *mut String {
    match crate::format(
        value,
        conversion as char,
        precision as usize,
        alternate,
        |length| unsafe { admit(length) },
    ) {
        Ok(value) => Box::into_raw(Box::new(value)),
        Err(_) => std::ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_data(value: *const String) -> *const u8 {
    unsafe { &*value }.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_length(value: *const String) -> usize {
    unsafe { &*value }.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_destroy(value: *mut String) {
    drop(unsafe { Box::from_raw(value) });
}
