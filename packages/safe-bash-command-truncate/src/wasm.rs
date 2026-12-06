use crate::{Mode, parse_size};

pub struct Request {
    input: Vec<u8>,
    value: i64,
    mode: Mode,
    start: usize,
}

#[unsafe(no_mangle)]
pub extern "C" fn truncate_new() -> *mut Request {
    Box::into_raw(Box::new(Request {
        input: Vec::new(),
        value: 0,
        mode: Mode::Absolute,
        start: 0,
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_input(request: *mut Request, length: usize) -> *mut u8 {
    let request = unsafe { &mut *request };
    request.input.resize(length, 0);
    request.input.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_parse(request: *mut Request, mode: u8) -> u8 {
    let request = unsafe { &mut *request };
    let mode = match mode {
        1 => Mode::Relative,
        2 => Mode::Minimum,
        3 => Mode::Maximum,
        4 => Mode::Down,
        5 => Mode::Up,
        _ => Mode::Absolute,
    };
    match parse_size(&request.input, mode) {
        Ok(size) => {
            request.value = size.value;
            request.mode = size.mode;
            0
        }
        Err(error) => {
            request.start = error.start;
            error.kind as u8
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_value(request: *const Request) -> i64 {
    unsafe { (*request).value }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_mode(request: *const Request) -> u8 {
    unsafe { (*request).mode as u8 }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn truncate_start(request: *const Request) -> usize {
    unsafe { (*request).start }
}
