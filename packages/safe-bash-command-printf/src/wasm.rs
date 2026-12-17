use crate::float_parser::FloatParser;
use crate::quote::{QuoteStyle, Quoter};
use crate::wide::WideScanner;
use crate::{NumericLocale, format_float_value, format_integer, integer::IntegerParser};

pub struct Request {
    // Fixed-size transfer buffer; numeric operands are parsed in chunks.
    input: [u8; 12300],
    output: String,
    locale: NumericLocale,
    integer: IntegerParser,
    float: FloatParser,
    quoter: Quoter,
    wide: WideScanner,
}

#[unsafe(no_mangle)]
pub extern "C" fn printf_new() -> *mut Request {
    Box::into_raw(Box::new(Request {
        input: [0; 12300],
        output: String::new(),
        locale: NumericLocale::default(),
        integer: IntegerParser::new(false),
        float: FloatParser::new("."),
        quoter: Quoter::new(true, QuoteStyle::Backslash),
        wide: WideScanner::new(0, false, None),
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
pub unsafe extern "C" fn printf_float_push(request: *mut Request, length: usize) {
    let request = unsafe { &mut *request };
    request.float.push(&request.input[..length]);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_format(
    request: *mut Request,
    flags: usize,
    conversion: u32,
    precision: i32,
    width: usize,
) -> u32 {
    let request = unsafe { &mut *request };
    if width > 1_000_000 || precision > 100 {
        request.output = if precision > 100 {
            "floating-point precision is too large"
        } else {
            "format width or precision is too large"
        }
        .into();
        return 3;
    }
    let flags = std::str::from_utf8(&request.input[..flags]).unwrap();
    let parser = std::mem::replace(
        &mut request.float,
        FloatParser::new(&request.locale.decimal),
    );
    let (value, error) = parser.finish();
    request.output = format_float_value(
        &value,
        char::from_u32(conversion).unwrap(),
        (precision >= 0).then_some(precision as usize),
        flags,
        width,
        &request.locale,
    );
    match error {
        None => 0,
        Some("Numerical result out of range") => 2,
        Some(_) => 1,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_format_integer(
    request: *mut Request,
    value: i64,
    flags: usize,
    conversion: u32,
    precision: i32,
    width: usize,
) -> u32 {
    let request = unsafe { &mut *request };
    let flags = std::str::from_utf8(&request.input[..flags]).unwrap();
    match format_integer(
        i128::from(value),
        char::from_u32(conversion).unwrap(),
        (precision >= 0).then_some(precision as usize),
        flags,
        width,
        &request.locale,
    ) {
        Ok(text) => {
            request.output = text;
            0
        }
        Err(message) => {
            request.output = message.into();
            3
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_quoted_number(
    request: *const Request,
    length: usize,
    utf8: u32,
) -> u32 {
    crate::quoted_number(&unsafe { &*request }.input[..length], utf8 != 0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_wide_start(
    request: *mut Request,
    total: usize,
    character: u32,
    take: usize,
) {
    unsafe { &mut *request }.wide = WideScanner::new(total, character != 0, Some(take));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_wide_push(request: *mut Request, length: usize) -> usize {
    let request = unsafe { &mut *request };
    request.wide.push(&request.input[..length])
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_wide_end(request: *const Request) -> usize {
    unsafe { &*request }.wide.end
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_wide_characters(request: *const Request) -> usize {
    unsafe { &*request }.wide.characters
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_quote_start(request: *mut Request, utf8: u32, style: u32) {
    let style = match style {
        0 => QuoteStyle::Backslash,
        1 => QuoteStyle::Single,
        2 => QuoteStyle::Double,
        3 => QuoteStyle::Key,
        _ => panic!("invalid quote style"),
    };
    unsafe { &mut *request }.quoter = Quoter::new(utf8 != 0, style);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_quote_rewind(request: *mut Request) {
    unsafe { &mut *request }.quoter.rewind();
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_quote_scan(request: *mut Request, length: usize) -> usize {
    let request = unsafe { &mut *request };
    request.quoter.scan(&request.input[..length])
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_quote_render(
    request: *mut Request,
    length: usize,
    final_piece: u32,
) -> usize {
    let request = unsafe { &mut *request };
    let (used, text) = request
        .quoter
        .render(&request.input[..length], final_piece != 0);
    request.output = text;
    used
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_integer_start(request: *mut Request, unsigned: u32) {
    unsafe { &mut *request }.integer = IntegerParser::new(unsigned != 0);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_integer_push(request: *mut Request, length: usize) -> u32 {
    let request = unsafe { &mut *request };
    u32::from(request.integer.push(&request.input[..length]))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_integer_value(request: *const Request) -> i64 {
    unsafe { &*request }.integer.finish().0 as i64
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_integer_error(request: *const Request) -> u32 {
    match unsafe { &*request }.integer.finish().1 {
        None => 0,
        Some("Numerical result out of range") => 2,
        Some("value not completely converted") => 3,
        Some(_) => 1,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn printf_locale(
    request: *mut Request,
    decimal: usize,
    thousands: usize,
    primary: usize,
    secondary: usize,
) {
    let request = unsafe { &mut *request };
    request.locale = NumericLocale {
        decimal: std::str::from_utf8(&request.input[..decimal])
            .unwrap()
            .into(),
        thousands: std::str::from_utf8(&request.input[decimal..decimal + thousands])
            .unwrap()
            .into(),
        groups: [primary.max(1), secondary.max(1)],
    };
    request.float = FloatParser::new(&request.locale.decimal);
}
