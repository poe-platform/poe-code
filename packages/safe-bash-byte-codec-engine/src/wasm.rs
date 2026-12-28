use crate::{Decoder, Encoder, Step, base, pdf};

static mut INPUT: [u8; 65536] = [0; 65536];
static mut OUTPUT: [u8; 65536] = [0; 65536];
static mut PACKBITS_WRITTEN: usize = 0;
static mut CASE_WRITTEN: usize = 0;
static mut PNG_SCORES: [u64; 5] = [0; 5];

pub struct QoiSession {
    encoder: Option<crate::qoi::Encoder>,
    output: Vec<u8>,
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_qoi_create(alpha: bool) -> *mut QoiSession {
    Box::into_raw(Box::new(QoiSession {encoder: Some(crate::qoi::Encoder::new(alpha)), output: Vec::new()}))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_push(session: *mut QoiSession, length: usize, final_chunk: bool) -> usize {
    assert!(length <= 16384 && length.is_multiple_of(4));
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    session.output.clear();
    session.encoder.as_mut().unwrap().push(input.as_chunks::<4>().0, &mut session.output);
    if final_chunk { session.encoder.take().unwrap().finish(&mut session.output); }
    session.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_output(session: *const QoiSession) -> *const u8 {
    unsafe { (*session).output.as_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_destroy(session: *mut QoiSession) {
    drop(unsafe { Box::from_raw(session) });
}

pub struct QoiDecodeSession {
    decoder: crate::qoi::Decoder,
    read: usize,
    written: usize,
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_qoi_decode_create(count: f64, alpha: bool) -> *mut QoiDecodeSession {
    Box::into_raw(Box::new(QoiDecodeSession { decoder: crate::qoi::Decoder::new(count as u64, alpha), read: 0, written: 0 }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_decode_push(session: *mut QoiDecodeSession, length: usize) -> i32 {
    assert!(length <= 4096);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), 4096) };
    match session.decoder.push(input, output.as_chunks_mut::<4>().0) {
        Ok((read, written)) => {
            session.read = read;
            session.written = written * 4;
            i32::from(session.decoder.done())
        }
        Err("Invalid QOI run") => -1,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_decode_read(session: *const QoiDecodeSession) -> usize {
    unsafe { (*session).read }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_decode_written(session: *const QoiDecodeSession) -> usize {
    unsafe { (*session).written }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_qoi_decode_destroy(session: *mut QoiDecodeSession) {
    drop(unsafe { Box::from_raw(session) });
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_tiff_unfilter(length: usize, depth: usize, stride_bits: usize, prefix: usize, samples: usize) {
    assert!(prefix + length <= 65536);
    let row = unsafe { std::slice::from_raw_parts_mut(lzw_input(), prefix + length) };
    let row_bytes = prefix + (samples * depth).div_ceil(8);
    assert!(row_bytes > 0 && row.len().is_multiple_of(row_bytes));
    for row in row.chunks_exact_mut(row_bytes) {
        pdf::unfilter_tiff(row, depth, stride_bits, prefix, samples);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_passes(width: u32, height: u32, interlaced: bool) -> usize {
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), 7 * 24) };
    let mut count = 0;
    for pass in crate::png::passes(width, height, interlaced) {
        for (index, value) in [pass.x, pass.y, pass.dx, pass.dy, pass.width, pass.height].into_iter().enumerate() {
            let offset = count * 24 + index * 4;
            output[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        count += 1;
    }
    count
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_pixels(length: usize, depth: usize, color: u8, count: usize, palette_length: usize, transparency_length: usize, wide: bool) -> u8 {
    assert!(length <= 32768 && count <= 4096 && palette_length <= 768 && transparency_length <= 256);
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), 65536) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), 65536) };
    let Ok(decoder) = crate::png::PixelDecoder::new(depth, color, &input[64512..64512 + palette_length], &input[65280..65280 + transparency_length]) else { return 1; };
    for x in 0..count {
        let pixel = match decoder.pixel(&input[..length], x) {
            Ok(pixel) => pixel,
            Err("PNG invalid colormap index") => return 3,
            Err(_) => return 2,
        };
        for (channel, sample) in pixel.into_iter().enumerate() {
            output[x * 4 + channel] = (sample >> 8) as u8;
            if wide {
                let offset = 32768 + (x * 4 + channel) * 2;
                output[offset..offset + 2].copy_from_slice(&sample.to_le_bytes());
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_score(length: usize, stride: usize, reset: bool) -> u8 {
    assert!(length <= 65528 && (1..=8).contains(&stride));
    let row = unsafe { std::slice::from_raw_parts(lzw_input(), length + 8) };
    let previous = unsafe { std::slice::from_raw_parts(codec_decode_output(), length + 8) };
    for (index, score) in crate::png::scores(row, previous, stride, 8).into_iter().enumerate() {
        unsafe { PNG_SCORES[index] = if reset { score } else { PNG_SCORES[index] + score }; }
    }
    (0..5).min_by_key(|&index| unsafe { PNG_SCORES[index] }).unwrap() as u8
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_filter(length: usize, stride: usize, filter: u8) {
    assert!(length <= 65528 && (1..=8).contains(&stride) && filter <= 4);
    let row = unsafe { std::slice::from_raw_parts_mut(lzw_input(), length + 8) };
    let previous = unsafe { std::slice::from_raw_parts(codec_decode_output(), length + 8) };
    crate::png::filter(row, previous, stride, filter, 8).unwrap();
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_unfilter(length: usize, stride: usize, filter: u8) {
    assert!(length <= 32768 && stride > 0 && stride <= length && filter <= 4);
    let row = unsafe { std::slice::from_raw_parts_mut(lzw_input(), length + stride) };
    let previous = unsafe { std::slice::from_raw_parts(codec_decode_output(), length + stride) };
    crate::png::unfilter(row, previous, stride, filter, stride).unwrap();
}

pub struct PngRow {
    stride: usize,
    filter: u8,
    left: [u8; 8],
    above_left: [u8; 8],
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_png_create(stride: usize, filter: u8) -> *mut PngRow {
    assert!((1..=8).contains(&stride) && filter <= 4);
    Box::into_raw(Box::new(PngRow { stride, filter, left: [0; 8], above_left: [0; 8] }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_png_push(session: *mut PngRow, length: usize, previous_length: usize) {
    assert!(length <= 65528 && previous_length <= length);
    let session = unsafe { &mut *session };
    let row = unsafe { std::slice::from_raw_parts_mut(lzw_input(), length + 8) };
    let previous = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), length + 8) };
    row[..8].copy_from_slice(&session.left);
    previous[..8].copy_from_slice(&session.above_left);
    previous[8 + previous_length..].fill(0);
    crate::png::unfilter(row, previous, session.stride, session.filter, 8).unwrap();
    session.left.copy_from_slice(&row[length..]);
    session.above_left.copy_from_slice(&previous[length..]);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_png_destroy(session: *mut PngRow) {
    drop(unsafe { Box::from_raw(session) });
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_case_point(point: u32, uppercase: bool, unicode: bool) -> u32 {
    char::from_u32(point).map_or(point, |c| crate::case::map(c, uppercase, unicode) as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_case(length: usize, uppercase: bool, unicode: bool, first_only: bool) -> usize {
    assert!(length <= 1028);
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), 4096) };
    let step = crate::case::convert(input, output, uppercase, unicode, first_only);
    unsafe { CASE_WRITTEN = step.written; }
    step.read
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_case_written() -> usize {
    unsafe { CASE_WRITTEN }
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_escape(length: usize, flags: u32) -> *mut crate::escapes::Escaped {
    assert!(length <= 1034);
    let options = crate::escapes::Options {
        zero_octal: flags & 1 != 0,
        bare_octal: flags & 2 != 0,
        unicode: (flags & 4 != 0).then_some(flags & 8 != 0),
        literal: flags & 16 != 0,
        external_echo: flags & 128 != 0,
        shell: match flags & 96 {
            32 => Some(crate::escapes::ShellMode::Quote),
            64 => Some(crate::escapes::ShellMode::Parameter),
            _ => None,
        },
    };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    Box::into_raw(Box::new(crate::escapes::decode(input, 1024, options)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_data(result: *const crate::escapes::Escaped) -> *const u8 {
    unsafe { &*result }.bytes.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_length(result: *const crate::escapes::Escaped) -> usize {
    unsafe { &*result }.bytes.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_warnings(result: *const crate::escapes::Escaped) -> *const u8 {
    unsafe { &*result }.warnings.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_warning_length(result: *const crate::escapes::Escaped) -> usize {
    unsafe { &*result }.warnings.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_read(result: *const crate::escapes::Escaped) -> usize {
    unsafe { &*result }.read
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_stop(result: *const crate::escapes::Escaped) -> bool {
    unsafe { &*result }.stop
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_escape_destroy(result: *mut crate::escapes::Escaped) {
    drop(unsafe { Box::from_raw(result) });
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_quote_create(length: usize) -> *mut Vec<u8> {
    Box::into_raw(Box::new(vec![0; length]))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_quote_data(buffer: *mut Vec<u8>) -> *mut u8 {
    unsafe { &mut *buffer }.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_quote_length(buffer: *const Vec<u8>) -> usize {
    unsafe { &*buffer }.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_quote(buffer: *mut Vec<u8>, style: u32, unicode: bool) {
    use crate::quote::Style;
    let buffer = unsafe { &mut *buffer };
    let style = match style {
        1 => Style::Shell,
        2 => Style::Filename,
        _ => Style::Diagnostic,
    };
    *buffer = crate::quote::quote(buffer, style, unicode).into_bytes();
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_quote_destroy(buffer: *mut Vec<u8>) {
    drop(unsafe { Box::from_raw(buffer) });
}

pub struct DeflateSession {
    encoder: crate::zlib::Encoder,
    step: Step,
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_deflate_create(level: i32, bits: i32) -> *mut DeflateSession {
    let Some(encoder) = crate::zlib::Encoder::new(level, bits) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(DeflateSession {
        encoder,
        step: Step { read: 0, written: 0, status: crate::Status::Input },
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_deflate_push(
    session: *mut DeflateSession,
    length: usize,
    capacity: usize,
    final_chunk: bool,
) -> i32 {
    assert!(length <= 65536 && capacity <= 65536);
    let session = unsafe { &mut *session };
    session.step = session.encoder.push(
        unsafe { std::slice::from_raw_parts(lzw_input(), length) },
        unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), capacity) },
        final_chunk,
    );
    match session.step.status {
        crate::Status::End => 1,
        crate::Status::Invalid => -2,
        _ if session.step.read == 0 && session.step.written == 0 => -5,
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_deflate_read(session: *const DeflateSession) -> usize {
    unsafe { (*session).step.read }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_deflate_written(session: *const DeflateSession) -> usize {
    unsafe { (*session).step.written }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_deflate_destroy(session: *mut DeflateSession) {
    drop(unsafe { Box::from_raw(session) });
}

pub struct InflateSession {
    decoder: Option<zlib_rs::Inflate>,
    bits: i32,
    dictionary_id: u32,
    read: usize,
    written: usize,
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_inflate_memory_bytes() -> usize {
    // zlib-rs 0.6.8 uses one allocation for its 32 KiB window and state.
    // Reserve a second window's worth for its tables, scratch and alignment.
    // This is conservative codec storage admission, not a caller limit.
    std::mem::size_of::<InflateSession>() + 2 * 32768
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_inflate_create(bits: i32) -> *mut InflateSession {
    assert!(matches!(bits, -15 | 15 | 31 | 47));
    Box::into_raw(Box::new(InflateSession {
        decoder: Some(zlib_rs::Inflate::new(bits > 0, bits.unsigned_abs() as u8)),
        bits,
        dictionary_id: 0,
        read: 0,
        written: 0,
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_push(
    session: *mut InflateSession,
    length: usize,
    capacity: usize,
) -> i32 {
    assert!(length <= 65536 && capacity <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), capacity) };
    let decoder = session.decoder.as_mut().unwrap();
    let before_in = decoder.total_in();
    let before_out = decoder.total_out();
    let result = decoder.decompress(input, output, zlib_rs::InflateFlush::NoFlush);
    session.read = (decoder.total_in() - before_in) as usize;
    session.written = (decoder.total_out() - before_out) as usize;
    match result {
        Ok(zlib_rs::Status::Ok) => 0,
        Ok(zlib_rs::Status::StreamEnd) => 1,
        Ok(zlib_rs::Status::BufError) => -5,
        Err(zlib_rs::InflateError::NeedDict { dict_id }) => {
            session.dictionary_id = dict_id;
            2
        }
        Err(error) => zlib_rs::ReturnCode::from(error) as i32,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_read(session: *const InflateSession) -> usize {
    unsafe { (*session).read }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_written(session: *const InflateSession) -> usize {
    unsafe { (*session).written }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_message(session: *const InflateSession) -> *const u8 {
    unsafe { (*session).decoder.as_ref().unwrap().error_message().unwrap_or("").as_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_message_length(session: *const InflateSession) -> usize {
    unsafe { (*session).decoder.as_ref().unwrap().error_message().unwrap_or("").len() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_dictionary_id(session: *const InflateSession) -> u32 {
    unsafe { (*session).dictionary_id }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_set_dictionary(
    session: *mut InflateSession,
    length: usize,
) -> i32 {
    assert!(length <= 65536);
    let session = unsafe { &mut *session };
    let dictionary = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    match session.decoder.as_mut().unwrap().set_dictionary(dictionary) {
        Ok(_) => 0,
        Err(error) => zlib_rs::ReturnCode::from(error) as i32,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_reset(session: *mut InflateSession) {
    let session = unsafe { &mut *session };
    // Reclaim the old arena before allocating its replacement under the same admission.
    // Inflate::reset(bool) would lose gzip-only and automatic framing.
    drop(session.decoder.take());
    session.decoder = Some(zlib_rs::Inflate::new(session.bits > 0, session.bits.unsigned_abs() as u8));
    session.dictionary_id = 0;
    session.read = 0;
    session.written = 0;
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_inflate_destroy(session: *mut InflateSession) {
    drop(unsafe { Box::from_raw(session) });
}

#[unsafe(no_mangle)]
pub extern "C" fn packbits_encode(length: usize, final_chunk: bool, repeat_pairs: bool) -> usize {
    assert!(length <= 65536);
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), 65536) };
    let step = crate::packbits::encode(input, output, final_chunk, repeat_pairs);
    unsafe {
        PACKBITS_WRITTEN = step.written;
    }
    step.read
}

#[unsafe(no_mangle)]
pub extern "C" fn packbits_written() -> usize {
    unsafe { PACKBITS_WRITTEN }
}

pub struct DecodeSession {
    decoder: DecodeState,
    step: Step,
}

enum DecodeState {
    Lzw(Box<Decoder>),
    Pdf(pdf::Decoder),
    Base(Box<base::Decoder>),
    BaseEncoder(base::Encoder),
    Z85(crate::z85::Codec),
    Base58(crate::base58::Codec),
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_decode_memory_bytes(format: u32, encode: bool) -> usize {
    std::mem::size_of::<DecodeSession>() + match format {
        0 | 4 => std::mem::size_of::<Decoder>(),
        6..=12 if !encode => std::mem::size_of::<base::Decoder>(),
        14 => std::mem::size_of::<base::Decoder>(),
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_decode_create(
    format: u32,
    parameter: f64,
    encode: bool,
) -> *mut DecodeSession {
    Box::into_raw(Box::new(DecodeSession {
        decoder: match format {
            0 => DecodeState::Lzw(Box::new(Decoder::new(parameter))),
            1 => DecodeState::Pdf(pdf::Decoder::new(pdf::Format::Hex)),
            2 => DecodeState::Pdf(pdf::Decoder::new(pdf::Format::Ascii85)),
            3 => DecodeState::Pdf(pdf::Decoder::new(pdf::Format::RunLength)),
            4 => {
                assert!((0.0..=8.0).contains(&parameter) && parameter.fract() == 0.0);
                DecodeState::Lzw(Box::new(Decoder::gif(parameter as u8)))
            }
            5 => DecodeState::Pdf(pdf::Decoder::new(pdf::Format::PackBits)),
            6..=12 => {
                let name = [
                    "base64",
                    "base64url",
                    "base32",
                    "base32hex",
                    "base16",
                    "base2msbf",
                    "base2lsbf",
                ][(format - 6) as usize];
                if encode {
                    DecodeState::BaseEncoder(base::Encoder::new(name, parameter as u64).unwrap())
                } else {
                    DecodeState::Base(Box::new(
                        base::Decoder::new(name, parameter != 0.0).unwrap(),
                    ))
                }
            }
            13 => DecodeState::Z85(crate::z85::Codec::new(
                !encode,
                parameter != 0.0,
                if encode { parameter as u64 } else { 0 },
            )),
            14 => {
                assert!(!encode);
                DecodeState::Base(Box::new(base::Decoder::base64_permissive()))
            }
            15 => DecodeState::Base58(crate::base58::Codec::new(
                !encode, parameter != 0.0, if encode { parameter as u64 } else { 0 },
            )),
            _ => panic!("Invalid byte codec"),
        },
        step: Step {
            read: 0,
            written: 0,
            status: crate::Status::Input,
        },
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_push(
    session: *mut DecodeSession,
    length: usize,
    capacity: usize,
    final_chunk: bool,
) -> u32 {
    assert!(length <= 65536 && capacity <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    let output = unsafe { std::slice::from_raw_parts_mut(codec_decode_output(), capacity) };
    session.step = match &mut session.decoder {
        DecodeState::Lzw(decoder) => decoder.push(input, output),
        DecodeState::Pdf(decoder) => decoder.push(input, output, final_chunk),
        DecodeState::Base(decoder) => decoder.push(input, output, final_chunk),
        DecodeState::BaseEncoder(encoder) => encoder.push(input, output, final_chunk),
        DecodeState::Z85(codec) => codec.push(input, output, final_chunk),
        DecodeState::Base58(codec) => codec.push(input, output, final_chunk),
    };
    session.step.status as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_growth(session: *const DecodeSession) -> usize {
    match unsafe { &(*session).decoder } {
        DecodeState::Base58(codec) => codec.growth(),
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_live_bytes(session: *const DecodeSession) -> usize {
    match unsafe { &(*session).decoder } {
        DecodeState::Base58(codec) => codec.memory_bytes(),
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_grow(session: *mut DecodeSession) -> bool {
    match unsafe { &mut (*session).decoder } {
        DecodeState::Base58(codec) => codec.grow(),
        _ => false,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn codec_decode_output() -> *mut u8 {
    (&raw mut OUTPUT).cast()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_read(session: *const DecodeSession) -> usize {
    unsafe { (*session).step.read }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_written(session: *const DecodeSession) -> usize {
    unsafe { (*session).step.written }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codec_decode_destroy(session: *mut DecodeSession) {
    drop(unsafe { Box::from_raw(session) });
}

pub struct Session {
    encoder: Option<Encoder>,
    output: Vec<u8>,
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_input() -> *mut u8 {
    (&raw mut INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn lzw_create() -> *mut Session {
    Box::into_raw(Box::new(Session {
        encoder: Some(Encoder::default()),
        output: Vec::new(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_push(
    session: *mut Session,
    length: usize,
    final_chunk: bool,
) -> usize {
    assert!(length <= 65536);
    let session = unsafe { &mut *session };
    let input = unsafe { std::slice::from_raw_parts(lzw_input(), length) };
    session.output.clear();
    session
        .encoder
        .as_mut()
        .unwrap()
        .push(input, &mut session.output);
    if final_chunk {
        session.encoder.take().unwrap().finish(&mut session.output);
    }
    session.output.len()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_output(session: *const Session) -> *const u8 {
    unsafe { (*session).output.as_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn lzw_destroy(session: *mut Session) {
    drop(unsafe { Box::from_raw(session) });
}

pub struct SshBuffer(Vec<u8>);

impl Drop for SshBuffer {
    fn drop(&mut self) {
        for byte in &mut self.0 {
            // Key material must not survive in the reusable Wasm heap.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ssh_key_create(length: usize) -> *mut SshBuffer {
    Box::into_raw(Box::new(SshBuffer(vec![0; length])))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ssh_key_data(buffer: *mut SshBuffer) -> *mut u8 {
    unsafe { (*buffer).0.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ssh_key_length(buffer: *const SshBuffer) -> usize {
    unsafe { (*buffer).0.len() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ssh_key_transform(buffer: *mut SshBuffer, operation: u32, parameter: u32, length: usize) -> i32 {
    let buffer = unsafe { &mut *buffer };
    let input = &buffer.0;
    let output = match operation {
        0 => crate::ssh::public_key_blob(input),
        1 => {
            let Some(key) = crate::ssh::parse_public_key_blob(input) else { return 0 };
            key.to_vec()
        }
        2 => {
            let Some((keys, comment)) = input.split_first_chunk::<64>() else { return 0 };
            crate::ssh::private_key_blob(keys[..32].try_into().unwrap(), keys[32..].try_into().unwrap(), comment, parameter)
        }
        3 => {
            let Some(key) = crate::ssh::parse_private_key_blob(input) else { return 0 };
            let comment = key.comment.unwrap_or_default();
            let mut out = Vec::with_capacity(64 + comment.len());
            out.extend_from_slice(key.seed);
            out.extend_from_slice(key.public_key);
            out.extend_from_slice(comment);
            out
        }
        4 => {
            let parsed = match crate::ssh::parse_signature(input) {
                Ok(parsed) => parsed,
                Err(error) => { *buffer = SshBuffer(error.to_string().into_bytes()); return -1; }
            };
            let mut out = Vec::with_capacity(100 + parsed.namespace.len() + parsed.hash_algorithm.len());
            out.extend_from_slice(parsed.public_key);
            out.extend_from_slice(parsed.signature);
            out.extend_from_slice(&(parsed.namespace.len() as u32).to_be_bytes());
            out.extend_from_slice(parsed.namespace);
            out.extend_from_slice(parsed.hash_algorithm);
            out
        }
        5 => {
            let Some((namespace, rest)) = input.split_at_checked(parameter as usize) else { return 0 };
            let Some((algorithm, digest)) = rest.split_at_checked(length) else { return 0 };
            crate::ssh::signature_payload(namespace, algorithm, digest)
        }
        6 => {
            let Some((keys, rest)) = input.split_first_chunk::<96>() else { return 0 };
            let Some((namespace, algorithm)) = rest.split_at_checked(parameter as usize) else { return 0 };
            crate::ssh::signature_blob(keys[..32].try_into().unwrap(), namespace, algorithm, keys[32..].try_into().unwrap())
        }
        _ => return 0,
    };
    *buffer = SshBuffer(output);
    1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ssh_key_destroy(buffer: *mut SshBuffer) {
    drop(unsafe { Box::from_raw(buffer) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pem_decode(buffer: *mut SshBuffer) -> i32 {
    let buffer = unsafe { &mut *buffer };
    let (status, bytes) = match crate::pem::decode(&buffer.0) {
        Ok((_, bytes)) => (1, bytes),
        Err(error) => (-1, error.as_bytes().to_vec()),
    };
    *buffer = SshBuffer(bytes);
    status
}
