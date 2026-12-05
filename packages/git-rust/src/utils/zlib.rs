use crate::errors::GitError;
pub use terminal_png_rust::png::{adler32, deflate as zlib_deflate};

pub fn inflate_raw_from(input: &[u8], start_offset: usize) -> Result<(Vec<u8>, usize), GitError> {
    inflate_raw_bounded(input, start_offset, 64 * 1024 * 1024)
}

fn inflate_raw_bounded(
    input: &[u8],
    start_offset: usize,
    limit: usize,
) -> Result<(Vec<u8>, usize), GitError> {
    let data = input
        .get(start_offset..)
        .ok_or_else(|| GitError::internal("Unexpected end of deflate stream"))?;
    terminal_png_rust::inflate::inflate_raw_bounded(data, limit)
        .map_err(|error| GitError::internal(&error))
}

pub fn zlib_inflate_with_consumed(input: &[u8]) -> Result<(Vec<u8>, usize), GitError> {
    if input.len() < 2 {
        return Err(GitError::internal("Zlib stream too short"));
    }
    let cmf = input[0];
    let flg = input[1];
    let is_zlib_header =
        (cmf & 0x0f) == 8 && (cmf >> 4) <= 7 && ((cmf as u16) << 8 | flg as u16).is_multiple_of(31);

    if is_zlib_header {
        zlib_inflate_bounded(input, 64 * 1024 * 1024)
    } else {
        inflate_raw_from(input, 0)
    }
}

/// Decode one RFC 1950 stream, checking its header, checksum and output budget.
/// Packfiles require zlib framing, so this API never falls back to raw deflate.
pub fn zlib_inflate_bounded(input: &[u8], limit: usize) -> Result<(Vec<u8>, usize), GitError> {
    if input.len() < 6
        || input[0] & 0x0f != 8
        || input[0] >> 4 > 7
        || !u16::from_be_bytes([input[0], input[1]]).is_multiple_of(31)
        || input[1] & 0x20 != 0
    {
        return Err(GitError::internal(
            "Invalid or dictionary-dependent zlib stream",
        ));
    }
    let (out, consumed) = inflate_raw_bounded(input, 2, limit)?;
    let end = 2 + consumed;
    let checksum = input
        .get(end..end + 4)
        .ok_or_else(|| GitError::internal("Missing zlib checksum"))?;
    if u32::from_be_bytes(checksum.try_into().unwrap()) != adler32(&out) {
        return Err(GitError::internal("Invalid zlib checksum"));
    }
    Ok((out, end + 4))
}

pub fn zlib_inflate(input: &[u8]) -> Result<Vec<u8>, GitError> {
    Ok(zlib_inflate_with_consumed(input)?.0)
}
