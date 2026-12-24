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
    // Bound expanded bytes before the decoder allocates them; polling also
    // checks the native caller's cancellation/deadline between decoder chunks.
    crate::execution::reserve(128 * 1024);
    let limit = limit.min(crate::execution::remaining_memory() / 16);
    let mut future = std::pin::pin!(terminal_png_rust::inflate::inflate_raw_bounded_async(data, limit));
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    let result = loop {
        crate::execution::reserve(0);
        if let std::task::Poll::Ready(result) = std::future::Future::poll(future.as_mut(), &mut context) { break result; }
    }.map_err(|error| GitError::internal(&error))?;
    crate::execution::reserve(result.0.len().saturating_mul(16));
    Ok(result)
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
