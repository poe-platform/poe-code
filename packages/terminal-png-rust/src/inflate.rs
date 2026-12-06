//! Bounded RFC 1951 decoding shared by native image, document, shell, and Git consumers.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
use std::cell::RefCell;

thread_local! {
    // Reuse the bounded decoder history and scratch space across small native reads.
    static INFLATE_WORKSPACE: RefCell<Option<(zlib_rs::Inflate, Vec<u8>)>> = const { RefCell::new(None) };
}

pub use safe_bash_byte_codec_engine::deflate::{DIST_BASE, DIST_EXTRA, LEN_BASE, LEN_EXTRA};

pub fn inflate_raw(data: &[u8]) -> Result<(Vec<u8>, usize), String> {
    inflate_raw_bounded(data, usize::MAX)
}

pub fn inflate_raw_bounded(data: &[u8], limit: usize) -> Result<(Vec<u8>, usize), String> {
    block_on(inflate_raw_bounded_async(data, limit))
}

pub async fn inflate_raw_bounded_async(
    data: &[u8],
    limit: usize,
) -> Result<(Vec<u8>, usize), String> {
    let mut out = Vec::new();
    let used = deflate_member_async(std::iter::once(data), limit, Some(&mut out), 0).await?;
    Ok((out, used))
}

// PDF inline streams have no encoded length. Discarding each bounded decoded
// chunk locates the final block without retaining the expanded member.
pub fn deflate_member(
    data: &[u8],
    limit: usize,
    output: Option<&mut Vec<u8>>,
) -> Result<usize, String> {
    block_on(deflate_member_async(
        std::iter::once(data),
        limit,
        output,
        0,
    ))
}

pub(crate) async fn deflate_member_async<'a>(
    pieces: impl IntoIterator<Item = &'a [u8]>,
    limit: usize,
    mut output: Option<&mut Vec<u8>>,
    output_capacity: usize,
) -> Result<usize, String> {
    let (mut decoder, mut buffer) = INFLATE_WORKSPACE
        .with_borrow_mut(Option::take)
        .unwrap_or_else(|| (zlib_rs::Inflate::new(false, 15), vec![0; 65536]));
    decoder.reset(false);
    let result = async {
        // Allocate the retained workspace before a known-size image buffer. In
        // Wasm, placing it after pixels splits the freed image allocation and
        // prevents later edits from reusing that space without growing memory.
        if let Some(out) = &mut output {
            out.try_reserve_exact(output_capacity)
                .map_err(|_| "image exceeds memory budget")?;
        }
        let mut pieces = pieces.into_iter();
        let mut data = &[][..];
        let mut offset = 0usize;
        let mut consumed = 0usize;
        let mut produced = 0usize;
        loop {
            yield_now().await;
            while offset == data.len() {
                match pieces.next() {
                    Some(piece) => {
                        data = piece;
                        offset = 0;
                        yield_now().await;
                    }
                    None => break,
                }
            }
            let end = data.len().min(offset.saturating_add(buffer.len()));
            let capacity = buffer.len().min((limit - produced).saturating_add(1));
            let before_in = decoder.total_in();
            let before_out = decoder.total_out();
            let result = decoder.decompress(
                &data[offset..end],
                &mut buffer[..capacity],
                zlib_rs::InflateFlush::NoFlush,
            );
            let read = (decoder.total_in() - before_in) as usize;
            let written = (decoder.total_out() - before_out) as usize;
            offset += read;
            consumed += read;
            produced = produced
                .checked_add(written)
                .filter(|&size| size <= limit)
                .ok_or("inflated data exceeds input limit")?;
            if let Some(out) = &mut output {
                if written > out.capacity() - out.len() {
                    let capacity = out
                        .capacity()
                        .saturating_mul(2)
                        .max(out.len() + written)
                        .min(out.len().saturating_add(limit - produced + written));
                    out.reserve_exact(capacity - out.len());
                }
                out.extend_from_slice(&buffer[..written]);
            }
            match result {
                Ok(zlib_rs::Status::StreamEnd) => return Ok(consumed),
                Err(_) => {
                    // Preserve existing public diagnostics for malformed native streams.
                    return Err(
                        match decoder.error_message().unwrap_or("invalid compressed data") {
                            "invalid block type" => "invalid deflate block type",
                            "invalid stored block lengths" => "corrupt deflate block length",
                            "too many length or distance symbols" => {
                                "invalid deflate literal code count"
                            }
                            "invalid code lengths set"
                            | "invalid literal/lengths set"
                            | "invalid distances set" => "invalid deflate Huffman tree",
                            "invalid bit length repeat" => "invalid deflate repeat",
                            "invalid code -- missing end-of-block" => {
                                "invalid deflate code length table"
                            }
                            "invalid literal/length code" => "invalid deflate length code",
                            "invalid distance code" => "invalid deflate distance code",
                            "invalid distance too far back" => "invalid deflate distance",
                            message => message,
                        }
                        .into(),
                    );
                }
                _ => {}
            }
            if read == 0 && written == 0 {
                return Err("unexpected end of file".into());
            }
        }
    }
    .await;
    INFLATE_WORKSPACE.with_borrow_mut(|slot| *slot = Some((decoder, buffer)));
    result
}
