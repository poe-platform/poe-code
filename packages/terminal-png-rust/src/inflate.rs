//! Bounded RFC 1951 decoding shared by native image, document, shell, and Git consumers.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
use std::cell::RefCell;

thread_local! {
    // Reuse the bounded decoder history and scratch space across small native reads.
    static INFLATE_WORKSPACE: RefCell<Option<(zlib_rs::Inflate, Vec<u8>)>> = const { RefCell::new(None) };
}

pub const LEN_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
pub const LEN_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
pub const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
pub const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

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
    let used = deflate_member_async(data, limit, Some(&mut out)).await?;
    Ok((out, used))
}

// PDF inline streams have no encoded length. Discarding each bounded decoded
// chunk locates the final block without retaining the expanded member.
pub fn deflate_member(
    data: &[u8],
    limit: usize,
    output: Option<&mut Vec<u8>>,
) -> Result<usize, String> {
    block_on(deflate_member_async(data, limit, output))
}

async fn deflate_member_async(
    data: &[u8],
    limit: usize,
    mut output: Option<&mut Vec<u8>>,
) -> Result<usize, String> {
    let (mut decoder, mut buffer) = INFLATE_WORKSPACE
        .with_borrow_mut(Option::take)
        .unwrap_or_else(|| (zlib_rs::Inflate::new(false, 15), vec![0; 65536]));
    decoder.reset(false);
    let result = async {
        let mut consumed = 0usize;
        let mut produced = 0usize;
        loop {
            yield_now().await;
            let end = data.len().min(consumed.saturating_add(buffer.len()));
            let capacity = buffer.len().min((limit - produced).saturating_add(1));
            let before_in = decoder.total_in();
            let before_out = decoder.total_out();
            let result = decoder.decompress(
                &data[consumed..end],
                &mut buffer[..capacity],
                zlib_rs::InflateFlush::NoFlush,
            );
            let read = (decoder.total_in() - before_in) as usize;
            let written = (decoder.total_out() - before_out) as usize;
            consumed += read;
            produced = produced
                .checked_add(written)
                .filter(|&size| size <= limit)
                .ok_or("inflated data exceeds input limit")?;
            if let Some(out) = &mut output {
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
