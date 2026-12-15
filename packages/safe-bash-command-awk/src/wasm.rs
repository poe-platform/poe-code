#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn admit(length: usize) -> bool;
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_scan_width(value: *const Vec<u8>, mut offset: usize, output: *mut f64) -> u8 {
    match crate::fields::scan_width(unsafe { &*value }, &mut offset) {
        Ok(Some(field)) => {
            unsafe { std::slice::from_raw_parts_mut(output, 3) }
                .copy_from_slice(&[offset as f64, f64::from(field.skip), f64::from(field.width)]);
            0
        }
        Ok(None) => 1,
        Err(_) => 2,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_field_range(skip: u32, width: u32, mut offset: usize, length: usize, output: *mut f64) -> bool {
    if let Some(range) = (crate::fields::FieldWidth { skip, width }).range(&mut offset, length) {
        unsafe { std::slice::from_raw_parts_mut(output, 2) }.copy_from_slice(&[range.start as f64, range.end as f64]);
        true
    } else {
        false
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_arithmetic(operator: u8, left: f64, right: f64) -> f64 {
    crate::arithmetic(operator, left, right)
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_input(length: usize) -> *mut Vec<u8> {
    Box::into_raw(Box::new(vec![0; length]))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_strtonum(value: *const Vec<u8>) -> f64 {
    crate::strtonum(std::str::from_utf8(unsafe { &*value }).unwrap())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_number(value: *const Vec<u8>, length: usize, numeric: *mut bool) -> f64 {
    let (number, is_numeric) = crate::parse_number(std::str::from_utf8(&unsafe { &*value }[..length]).unwrap());
    unsafe { *numeric = is_numeric; }
    number
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_format(
    value: f64,
    conversion: u8,
    precision: f64,
    flags: u8,
    width: f64,
) -> *mut Vec<u8> {
    let mut spelling = [0; 5];
    for (index, flag) in b"-+ #0".iter().enumerate() {
        spelling[index] = if flags & (1 << index) != 0 { *flag } else { 0 };
    }
    match crate::format_number(
        value,
        conversion as char,
        (precision >= 0.0).then_some(precision as usize),
        std::str::from_utf8(&spelling).unwrap(),
        width as usize,
        |length| unsafe { admit(length) },
    ) {
        Ok(value) => Box::into_raw(Box::new(value.into_bytes())),
        Err(_) => std::ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_data(value: *const Vec<u8>) -> *const u8 {
    unsafe { &*value }.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_length(value: *const Vec<u8>) -> usize {
    unsafe { &*value }.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_destroy(value: *mut Vec<u8>) {
    drop(unsafe { Box::from_raw(value) });
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_operands(length: usize) -> *mut f64 {
    Box::into_raw(vec![0.0; length].into_boxed_slice()) as *mut f64
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_bitwise(operation: u8, values: *const f64, length: usize) -> f64 {
    crate::bitwise(operation, unsafe { std::slice::from_raw_parts(values, length) }).unwrap_or(f64::NAN)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_operands_destroy(values: *mut f64, length: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(values, length)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn awk_bitwise_pair(operation: u8, left: f64, right: f64) -> f64 {
    crate::bitwise(operation, &[left, right]).unwrap_or(f64::NAN)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_decode_string(value: *const Vec<u8>) -> *mut Vec<u8> {
    Box::into_raw(Box::new(crate::decode_string(unsafe { &*value })))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn awk_scan_format(value: *const Vec<u8>, offset: usize, output: *mut f64) -> u8 {
    use crate::{FormatAmount, FormatError};
    let field = match crate::scan_format(unsafe { &*value }, offset) {
        Ok(field) => field,
        Err(FormatError::Unsupported) => return 1,
        Err(FormatError::Excessive) => return 2,
    };
    let amount = |value| match value { FormatAmount::Argument | FormatAmount::Positioned(_) => -1.0, FormatAmount::Literal(value) => value as f64 };
    let position = |value: &FormatAmount| match value { FormatAmount::Positioned(value) => *value as f64, _ => 0.0 };
    let flags_start = field.flags.as_ptr() as usize - unsafe { &*value }.as_ptr() as usize;
    unsafe { std::slice::from_raw_parts_mut(output, 8) }.copy_from_slice(&[
        field.end as f64, flags_start as f64, (flags_start + field.flags.len()) as f64,
        position(&field.width), field.precision.as_ref().map(position).unwrap_or(0.0), field.position.unwrap_or(0) as f64,
        amount(field.width), field.precision.map(amount).unwrap_or(-2.0),
    ]);
    0
}
