//! Bounded RGBA PNG encoding with shared Rust RFC 1950/1951 compression.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
const MAX_PIXELS: usize = 32 * 1024 * 1024;
pub fn adler32(input: &[u8]) -> u32 {
    block_on(adler32_async(input))
}
pub(crate) async fn adler32_async(input: &[u8]) -> u32 {
    let mut checksum = 1;
    for block in input.chunks(5552) {
        checksum = safe_bash_checksum_engine::adler32(block, checksum);
        yield_now().await;
    }
    checksum
}
pub fn deflate(input: &[u8]) -> Vec<u8> {
    block_on(deflate_async(input))
}
pub async fn deflate_async(input: &[u8]) -> Vec<u8> {
    let mut compressor = zlib_rs::Deflate::new(6, true, 15);
    let mut buffer = [0; 4096];
    let mut output = Vec::new();
    let bound = zlib_rs::compress_bound(input.len());
    let mut offset = 0;
    loop {
        let end = input.len().min(offset + buffer.len());
        let before = compressor.total_out();
        let status = compressor
            .compress(
                &input[offset..end],
                &mut buffer,
                if end == input.len() {
                    zlib_rs::DeflateFlush::Finish
                } else {
                    zlib_rs::DeflateFlush::NoFlush
                },
            )
            .expect("valid bounded DEFLATE operation");
        offset = compressor.total_in() as usize;
        let written = (compressor.total_out() - before) as usize;
        if written > output.capacity() - output.len() {
            let capacity = output
                .capacity()
                .saturating_mul(2)
                .max(8)
                .min(bound)
                .max(output.len() + written);
            output.reserve_exact(capacity - output.len());
        }
        output.extend_from_slice(&buffer[..written]);
        yield_now().await;
        if status == zlib_rs::Status::StreamEnd {
            return output;
        }
    }
}
/// Compress owned bytes, reusing consumed input storage for the zlib stream.
pub async fn deflate_owned_async(mut input: Vec<u8>) -> Vec<u8> {
    // Write output into consumed input. Grow the gap only when output catches
    // unread bytes, instead of reserving the compressor's worst-case expansion.
    let length = input.len();
    let mut gap = 0;
    let mut compressor = zlib_rs::Deflate::new(6, true, 15);
    let mut buffer = [0; 4096];
    let mut offset = 0;
    let mut produced = 0;
    loop {
        let end = length.min(offset + buffer.len());
        let before = compressor.total_out();
        let status = compressor
            .compress(
                &input[gap + offset..gap + end],
                &mut buffer,
                if end == length {
                    zlib_rs::DeflateFlush::Finish
                } else {
                    zlib_rs::DeflateFlush::NoFlush
                },
            )
            .expect("valid bounded DEFLATE operation");
        offset = compressor.total_in() as usize;
        let written = (compressor.total_out() - before) as usize;
        let required = (produced + written).saturating_sub(offset);
        if required > gap {
            let next_gap = required.max(gap * 2).max(length.min(buffer.len()));
            input.reserve_exact(next_gap - gap);
            input.resize(length + next_gap, 0);
            input.copy_within(gap + offset..gap + length, next_gap + offset);
            gap = next_gap;
        }
        input[..gap + offset][produced..produced + written].copy_from_slice(&buffer[..written]);
        produced += written;
        yield_now().await;
        if status == zlib_rs::Status::StreamEnd {
            input.truncate(produced);
            return input;
        }
    }
}

pub fn crc32(input: &[u8]) -> u32 {
    block_on(crc32_async(input))
}
pub(crate) async fn crc32_async(input: &[u8]) -> u32 {
    let mut crc = 0;
    for chunk in input.chunks(4096) {
        crc = safe_bash_checksum_engine::crc32(chunk, crc);
        yield_now().await;
    }
    crc
}
pub(crate) fn chunk(output: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    output.extend((data.len() as u32).to_be_bytes());
    let start = output.len();
    output.extend(tag);
    output.extend(data);
    output.extend(crc32(&output[start..]).to_be_bytes());
}
fn rgba_row(width: u32, height: u32, length: usize) -> Result<usize, &'static str> {
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .filter(|n| *n > 0 && *n <= MAX_PIXELS)
        .ok_or("PNG dimensions exceed the pixel budget")?;
    if length != pixels * 4 {
        return Err("RGBA length does not match PNG dimensions");
    }
    Ok(width as usize * 4)
}
pub fn encode(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, &'static str> {
    let row = rgba_row(width, height, rgba.len())?;
    let mut data = Vec::with_capacity(rgba.len() + height as usize);
    for (y, bytes) in rgba.chunks(row).enumerate() {
        if y == 0 {
            data.push(0);
            data.extend(bytes);
        } else {
            data.push(2);
            let start = data.len();
            data.extend(bytes);
            let previous = &rgba[(y - 1) * row..y * row];
            safe_bash_byte_codec_engine::png::filter(&mut data[start..], previous, 4, 2, 0)?;
        }
    }
    Ok(encode_scanlines(width, height, data))
}

/// Consume RGBA8 pixels, reusing their storage for filtered PNG scanlines.
pub fn encode_owned(width: u32, height: u32, mut rgba: Vec<u8>) -> Result<Vec<u8>, &'static str> {
    let row = rgba_row(width, height, rgba.len())?;
    rgba.reserve_exact(height as usize);
    rgba.resize(rgba.len() + height as usize, 0);
    // Expand backward so each Up filter still reads the original preceding row.
    // Move each row first so filtering can use disjoint, contiguous slices.
    for y in (1..height as usize).rev() {
        let start = y * row;
        rgba.copy_within(start..start + row, start + y + 1);
        let (previous, current) = rgba.split_at_mut(start + y + 1);
        safe_bash_byte_codec_engine::png::filter(
            &mut current[..row],
            &previous[start - row..start],
            4,
            2,
            0,
        )?;
        rgba[start + y] = 2;
    }
    rgba.copy_within(0..row, 1);
    rgba[0] = 0;
    Ok(encode_scanlines(width, height, rgba))
}

fn encode_scanlines(width: u32, height: u32, data: Vec<u8>) -> Vec<u8> {
    let compressed = block_on(deflate_owned_async(data));
    let mut header = Vec::with_capacity(13);
    header.extend(width.to_be_bytes());
    header.extend(height.to_be_bytes());
    header.extend([8, 6, 0, 0, 0]);
    let mut prefix = Vec::with_capacity(41);
    prefix.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    chunk(&mut prefix, b"IHDR", &header);
    finish_png(prefix, compressed)
}

/// Frame owned zlib bytes after a PNG signature and complete header chunks.
pub fn finish_png(mut prefix: Vec<u8>, compressed: Vec<u8>) -> Vec<u8> {
    let crc_start = prefix.len() + 4;
    prefix.extend((compressed.len() as u32).to_be_bytes());
    prefix.extend(b"IDAT");
    // Reuse the compressed allocation, including variable metadata prefixes.
    let mut png = compressed;
    png.reserve_exact(prefix.len() + 16);
    png.splice(..0, prefix);
    let crc = crc32(&png[crc_start..]);
    png.extend(crc.to_be_bytes());
    chunk(&mut png, b"IEND", &[]);
    png.shrink_to_fit();
    png
}

pub use image_codecs_rust::png::{decode, decode_async, decode_srgb, unfilter_row};
