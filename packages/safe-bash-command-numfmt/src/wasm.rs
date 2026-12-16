use crate::{
    Binary, RenderError, Rounding, binary, decimal, divide, fixed, general, multiply, power, render,
};
use num_traits::ToPrimitive;

pub struct Request {
    input: Vec<u8>,
    output: Vec<u8>,
}

impl Request {
    fn value(&self) -> Binary {
        Binary {
            coefficient: i128::from_le_bytes(self.input[..16].try_into().unwrap()).into(),
            exponent: i32::from_le_bytes(self.input[16..20].try_into().unwrap()),
            negative_zero: self.input[20] != 0,
        }
    }

    fn store(&mut self, value: &Binary) {
        self.output.clear();
        self.output
            .extend_from_slice(&value.coefficient.to_i128().unwrap().to_le_bytes());
        self.output.extend_from_slice(&value.exponent.to_le_bytes());
        self.output.push(u8::from(value.negative_zero));
    }

    fn text(&mut self, text: &str) {
        self.output.extend_from_slice(text.as_bytes());
        self.output.push(0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn numfmt_new() -> *mut Request {
    Box::into_raw(Box::new(Request {
        input: Vec::new(),
        output: Vec::new(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_destroy(request: *mut Request) {
    drop(unsafe { Box::from_raw(request) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_input(request: *mut Request, length: usize) -> *mut u8 {
    let request = unsafe { &mut *request };
    request.input.resize(length, 0);
    request.input.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_integer_option(request: *mut Request, header: bool) {
    let request = unsafe { &mut *request };
    let bytes = if header {
        crate::header_count(&request.input).unwrap_or(0).to_le_bytes()
    } else {
        crate::padding_width(&request.input).unwrap_or(0).to_le_bytes()
    };
    request.output.clear();
    request.output.extend_from_slice(&bytes);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_unit(request: *mut Request) {
    let request = unsafe { &mut *request };
    let value = crate::unit_size(&request.input).unwrap_or(0);
    request.output.clear();
    request.output.extend_from_slice(&value.to_le_bytes());
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_fields(request: *mut Request, max_ranges: usize) {
    let request = unsafe { &mut *request };
    request.output.clear();
    match crate::field_ranges(&request.input, max_ranges) {
        Ok(ranges) => {
            request.output.push(0);
            for (start, end) in ranges {
                request.output.extend_from_slice(&start.to_le_bytes());
                request.output.extend_from_slice(&end.to_le_bytes());
            }
        }
        Err(error) => {
            use crate::FieldError;
            let (code, text): (u8, &[u8]) = match error {
                FieldError::InvalidRange => (1, &[]),
                FieldError::NumberedFromOne => (2, &[]),
                FieldError::DecreasingRange => (3, &[]),
                FieldError::TooLarge(text) => (4, text),
                FieldError::InvalidValue(text) => (5, text),
                FieldError::Limit => (6, &[]),
            };
            request.output.push(code);
            request.output.extend_from_slice(text);
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_data(request: *const Request) -> *const u8 {
    unsafe { &*request }.output.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_length(request: *const Request) -> usize {
    unsafe { &*request }.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_parse(
    request: *mut Request,
    integral: usize,
    fraction: usize,
    precision: usize,
    negative: bool,
) {
    let request = unsafe { &mut *request };
    assert!(integral <= 33 && fraction <= 33);
    let value = decimal(
        &request.input[..integral],
        &request.input[integral..integral + fraction],
        precision,
        negative,
    );
    request.store(&value);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_decimal(
    request: *mut Request,
    decimal_length: usize,
    thousands_length: usize,
) {
    let request = unsafe { &mut *request };
    let (error, loss, end, precision, work) = match crate::parse_decimal(
        &request.input[decimal_length + thousands_length..],
        &request.input[..decimal_length],
        &request.input[decimal_length..decimal_length + thousands_length],
    ) {
        Ok(parsed) => {
            request.store(&parsed.value);
            (0, parsed.loss, parsed.end, parsed.precision, parsed.work)
        }
        Err(error) => {
            request.output.clear();
            request.output.resize(21, 0);
            (if error.overflow { 2 } else { 1 }, false, 0, 0, error.work)
        }
    };
    request.output.push(error);
    request.output.push(u8::from(loss));
    request.output.extend_from_slice(&end.to_le_bytes());
    request.output.extend_from_slice(&precision.to_le_bytes());
    request.output.extend_from_slice(&work.to_le_bytes());
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_suffix(
    request: *mut Request,
    length: usize,
    mode: u32,
    separator: i32,
) {
    let request = unsafe { &mut *request };
    let mode = match mode {
        1 => "auto",
        2 => "si",
        3 => "iec",
        4 => "iec-i",
        _ => "none",
    };
    let (separator, source) = if separator < 0 {
        (None, request.input.as_slice())
    } else {
        let (separator, source) = request.input.split_at(separator as usize);
        (Some(separator), source)
    };
    request.output.clear();
    match crate::parse_suffix(source, length, mode, separator) {
        Ok(parsed) => {
            request.output.extend_from_slice(&[
                0,
                u8::from(parsed.reset_precision),
                parsed.power as u8,
            ]);
            request.output.extend_from_slice(&parsed.base.to_le_bytes());
            request.output.extend_from_slice(&parsed.end.to_le_bytes());
        }
        Err(error) => request.output.push(match error {
            crate::SuffixError::Invalid => 1,
            crate::SuffixError::Forbidden => 2,
            crate::SuffixError::MissingI => 3,
        }),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_format(request: *mut Request) {
    let request = unsafe { &mut *request };
    request.output.clear();
    let parsed = crate::parse_format(&request.input);
    let error = match parsed.error {
        None => 0,
        Some(crate::FormatError::MissingDirective) => 1,
        Some(crate::FormatError::WidthOverflow) => 2,
        Some(crate::FormatError::EndsInPercent) => 3,
        Some(crate::FormatError::Precision) => 4,
        Some(crate::FormatError::Directive) => 5,
        Some(crate::FormatError::MultipleDirectives) => 6,
    };
    request.output.extend_from_slice(&[
        error,
        u8::from(parsed.zero),
        u8::from(parsed.grouping),
        u8::from(parsed.precision.is_some()),
    ]);
    request
        .output
        .extend_from_slice(&parsed.width.to_le_bytes());
    request
        .output
        .extend_from_slice(&parsed.precision.unwrap_or(0).to_le_bytes());
    request
        .output
        .extend_from_slice(&parsed.prefix.to_le_bytes());
    request
        .output
        .extend_from_slice(&parsed.suffix.to_le_bytes());
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_scale(
    request: *mut Request,
    base: u32,
    exponent: usize,
    from: u64,
    to: u64,
) {
    let request = unsafe { &mut *request };
    let mut value = request.value();
    if exponent != 0 {
        value = multiply(&value, &power(base, exponent));
    }
    if from != 1 || to != 1 {
        value = divide(
            &multiply(&value, &binary(from.into(), 1.into(), 0)),
            &binary(to.into(), 1.into(), 0),
        );
    }
    request.store(&value);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_describe(request: *mut Request) {
    let request = unsafe { &mut *request };
    let value = request.value();
    request.output.clear();
    request.text(&fixed(&value, 6, false));
    request.text(&general(&value, false));
    request.text(&general(&value, true));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn numfmt_render(
    request: *mut Request,
    precision: u64,
    explicit: bool,
    input_precision: usize,
    base: u32,
    rounding: u32,
    grouped: bool,
    trace: bool,
) {
    let request = unsafe { &mut *request };
    let value = request.value();
    let rounding = match rounding {
        0 => Rounding::Up,
        1 => Rounding::Down,
        2 => Rounding::FromZero,
        3 => Rounding::TowardsZero,
        _ => Rounding::Nearest,
    };
    let result = render(
        &value,
        explicit.then_some(precision),
        input_precision,
        (base != 0).then_some(base),
        rounding,
        grouped,
    );
    request.output.clear();
    match result {
        Ok(result) => {
            request
                .output
                .extend_from_slice(&[0, result.power as u8, result.scaled_power as u8]);
            request.text(&result.text);
            request.text(&fixed(&result.value, 6, false));
            if trace {
                request.text(&fixed(&result.scaled, 6, false));
            }
        }
        Err(RenderError::Precision) => {
            request.output.extend_from_slice(&[1, 0, 0]);
            request.text(&general(&value, false));
        }
        Err(RenderError::Magnitude) => {
            request.output.extend_from_slice(&[2, 0, 0]);
            request.text(&general(&value, false));
        }
        Err(RenderError::Preparation {
            printed,
            scaled,
            power,
            scaled_power,
        }) => {
            request
                .output
                .extend_from_slice(&[3, power as u8, scaled_power as u8]);
            request.text(&printed);
            request.text(&printed);
            if trace {
                request.text(&scaled);
            }
        }
    }
}
