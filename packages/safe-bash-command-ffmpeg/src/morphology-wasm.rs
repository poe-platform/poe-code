use crate::{Format, Operation, filter};

// Synchronous calls use one 1024-pixel tile and at most two halo columns.
// The adapter copies each result before yielding; no frame pointers are retained.
static mut INPUT: [u8; 1026 * 4 * 3] = [0; 1026 * 4 * 3];
static mut OUTPUT: [u8; 1024 * 4] = [0; 1024 * 4];

#[unsafe(no_mangle)]
pub extern "C" fn morphology_input() -> *mut u8 {
    (&raw mut INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn morphology_output() -> *mut u8 {
    (&raw mut OUTPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn morphology_filter(
    columns: usize,
    count: usize,
    start: usize,
    format: u32,
    operation: u32,
    threshold: u32,
    coordinates: u32,
    scale: f32,
    delta: f32,
) -> u32 {
    let format = match format {
        0 => Format::Gray8,
        1 => Format::Rgba8,
        2 => Format::RgbaToGray8,
        3 => Format::Gray16Le,
        4 => Format::Gray16Be,
        _ => return 0,
    };
    let operation = match operation {
        0 => Operation::Deflate,
        1 => Operation::Inflate,
        2 => Operation::Erosion,
        3 => Operation::Dilation,
        4 => Operation::Sobel { scale, delta },
        5 => Operation::Prewitt { scale, delta },
        6 => Operation::Roberts { scale, delta },
        7 => Operation::Kirsch { scale, delta },
        _ => return 0,
    };
    if columns == 0
        || columns > 1026
        || count == 0
        || count > 1024
        || start > 1
        || start + count > columns
        || columns > start + count + 1
        || threshold > 65535
        || coordinates > 255
        || !scale.is_finite()
        || !(0.0..=65535.0).contains(&scale)
        || !delta.is_finite()
        || !(-65535.0..=65535.0).contains(&delta)
    {
        return 0;
    }
    let (stride, output_stride) = format.strides();
    let row_bytes = columns * stride;
    let input = unsafe { std::slice::from_raw_parts_mut(morphology_input(), row_bytes * 3) };
    let output =
        unsafe { std::slice::from_raw_parts_mut(morphology_output(), count * output_stride) };
    filter(
        [
            &input[..row_bytes],
            &input[row_bytes..row_bytes * 2],
            &input[row_bytes * 2..],
        ],
        output,
        start,
        format,
        operation,
        threshold as u16,
        coordinates as u8,
    );
    input.fill(0);
    1
}
