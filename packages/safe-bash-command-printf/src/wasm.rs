use crate::format_float;

pub struct Request {
    // Up to 4096 UTF-16 units encoded as UTF-8, one trailing blank, and flags.
    input: [u8; 12300],
    output: String,
}

#[unsafe(no_mangle)]
pub extern "C" fn printf_new() -> *mut Request {
    Box::into_raw(Box::new(Request {
        input: [0; 12300],
        output: String::new(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_input(request: *mut Request) -> *mut u8 {
    unsafe { &mut *request }.input.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_data(request: *const Request) -> *const u8 {
    unsafe { &*request }.output.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_length(request: *const Request) -> usize {
    unsafe { &*request }.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_format(
    request: *mut Request,
    length: usize,
    flags: usize,
    conversion: u32,
    precision: i32,
    width: usize,
) -> u32 {
    let request = unsafe { &mut *request };
    let operand = std::str::from_utf8(&request.input[..length]).unwrap();
    let flags = std::str::from_utf8(&request.input[length..length + flags]).unwrap();
    match format_float(
        operand,
        char::from_u32(conversion).unwrap(),
        (precision >= 0).then_some(precision as usize),
        flags,
        width,
    ) {
        Ok(result) => {
            request.output = result.text;
            match result.error {
                None => 0,
                Some("Numerical result out of range") => 2,
                Some(_) => 1,
            }
        }
        Err(message) => {
            request.output = message.into();
            3
        }
    }
}
