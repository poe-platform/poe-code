//! Bounded RFC 1951 decoding without a native codec dependency.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
pub use safe_bash_byte_codec_engine::deflate::{DIST_BASE, DIST_EXTRA, LEN_BASE, LEN_EXTRA};
struct Bits<I> {
    input: I,
    value: u32,
    bits: u8,
    consumed: usize,
}
impl<I: Iterator<Item = u8>> Bits<I> {
    fn read(&mut self, n: u8) -> Result<u32, String> {
        while self.bits < n {
            self.value |=
                u32::from(self.input.next().ok_or("unexpected end of file")?) << self.bits;
            self.bits += 8;
            self.consumed += 1;
        }
        let value = self.value & ((1u32 << n) - 1);
        self.value >>= n;
        self.bits -= n;
        Ok(value)
    }
}
struct Tree {
    counts: [usize; 16],
    symbols: Vec<usize>,
}
impl Tree {
    fn new(lengths: &[u8]) -> Result<Self, String> {
        let mut counts = [0usize; 16];
        for &n in lengths {
            if n > 15 {
                return Err("invalid deflate Huffman tree".into());
            }
            counts[n as usize] += 1;
        }
        let mut left = 1isize;
        for &count in &counts[1..] {
            left = (left << 1) - count as isize;
            if left < 0 {
                return Err("invalid deflate Huffman tree".into());
            }
        }
        let total = lengths.len() - counts[0];
        if left != 0 && total > 1 {
            return Err("invalid deflate Huffman tree".into());
        }
        let mut offsets = [0usize; 16];
        for i in 1..15 {
            offsets[i + 1] = offsets[i] + counts[i];
        }
        let mut symbols = vec![0; total];
        for (symbol, &n) in lengths.iter().enumerate() {
            if n > 0 {
                symbols[offsets[n as usize]] = symbol;
                offsets[n as usize] += 1;
            }
        }
        Ok(Self { counts, symbols })
    }
    fn decode<I: Iterator<Item = u8>>(&self, bits: &mut Bits<I>) -> Result<usize, String> {
        let (mut code, mut first, mut index) = (0usize, 0usize, 0usize);
        for len in 1..16 {
            code = (code << 1) | bits.read(1)? as usize;
            let count = self.counts[len];
            if code >= first && code - first < count {
                return Ok(self.symbols[index + code - first]);
            }
            index += count;
            first = (first + count) << 1;
        }
        Err("invalid deflate Huffman code".into())
    }
}
fn trees<I: Iterator<Item = u8>>(bits: &mut Bits<I>, kind: u32) -> Result<(Tree, Tree), String> {
    if kind == 1 {
        let mut lengths = vec![8; 288];
        lengths[144..256].fill(9);
        lengths[256..280].fill(7);
        return Ok((Tree::new(&lengths)?, Tree::new(&[5; 32])?));
    }
    let literals = bits.read(5)? as usize + 257;
    let distances = bits.read(5)? as usize + 1;
    let codes = bits.read(4)? as usize + 4;
    if literals > 286 {
        return Err("invalid deflate literal code count".into());
    }
    let order = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];
    let mut lengths = [0u8; 19];
    for &index in &order[..codes] {
        lengths[index] = bits.read(3)? as u8;
    }
    let tree = Tree::new(&lengths)?;
    let mut lengths = Vec::with_capacity(literals + distances);
    while lengths.len() < literals + distances {
        let code = tree.decode(bits)?;
        if code < 16 {
            lengths.push(code as u8);
        } else {
            let (value, count) = match code {
                16 => (
                    *lengths.last().ok_or("invalid deflate repeat")?,
                    bits.read(2)? as usize + 3,
                ),
                17 => (0, bits.read(3)? as usize + 3),
                18 => (0, bits.read(7)? as usize + 11),
                _ => unreachable!(),
            };
            if count > literals + distances - lengths.len() {
                return Err("invalid deflate repeat".into());
            }
            lengths.resize(lengths.len() + count, value);
        }
    }
    if lengths[256] == 0 {
        return Err("invalid deflate code length table".into());
    }
    Ok((
        Tree::new(&lengths[..literals])?,
        Tree::new(&lengths[literals..])?,
    ))
}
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
    capacity: usize,
) -> Result<usize, String> {
    let mut bits = Bits {
        input: pieces.into_iter().flatten().copied(),
        value: 0,
        bits: 0,
        consumed: 0,
    };
    if let Some(out) = &mut output {
        out.try_reserve_exact(capacity.min(limit))
            .map_err(|_| "image exceeds memory budget")?;
    }
    let mut history = vec![0u8; 32768];
    let mut produced = 0usize;
    loop {
        yield_now().await;
        let last = bits.read(1)?;
        let kind = bits.read(2)?;
        if kind == 3 {
            return Err("invalid deflate block type".into());
        }
        if kind == 0 {
            bits.bits = 0;
            bits.value = 0;
            let count = bits.read(16)? as usize;
            let inverse = bits.read(16)? as usize;
            if count ^ inverse != 65535 {
                return Err("corrupt deflate block length".into());
            }
            if count > limit - produced {
                return Err("inflated data exceeds input limit".into());
            }
            for _ in 0..count {
                let byte = bits.read(8)? as u8;
                history[produced & 32767] = byte;
                produced += 1;
                if let Some(out) = &mut output {
                    out.push(byte)
                }
                if produced.is_multiple_of(4096) {
                    yield_now().await;
                }
            }
        } else {
            let (literals, distances) = trees(&mut bits, kind)?;
            loop {
                let code = literals.decode(&mut bits)?;
                if code == 256 {
                    break;
                }
                if code < 256 {
                    if produced == limit {
                        return Err("inflated data exceeds input limit".into());
                    }
                    history[produced & 32767] = code as u8;
                    produced += 1;
                    if let Some(out) = &mut output {
                        out.push(code as u8)
                    }
                } else {
                    let index = code - 257;
                    if index >= LEN_BASE.len() {
                        return Err("invalid deflate length code".into());
                    }
                    let length =
                        usize::from(LEN_BASE[index]) + bits.read(LEN_EXTRA[index])? as usize;
                    let index = distances.decode(&mut bits)?;
                    if index >= DIST_BASE.len() {
                        return Err("invalid deflate distance code".into());
                    }
                    let distance =
                        usize::from(DIST_BASE[index]) + bits.read(DIST_EXTRA[index])? as usize;
                    if distance > produced {
                        return Err("invalid deflate distance".into());
                    }
                    if length > limit - produced {
                        return Err("inflated data exceeds input limit".into());
                    }
                    for _ in 0..length {
                        let byte = history[(produced - distance) & 32767];
                        history[produced & 32767] = byte;
                        produced += 1;
                        if let Some(out) = &mut output {
                            out.push(byte)
                        }
                    }
                }
                // A match emits at most 258 bytes; yield at every crossed 4 KiB boundary.
                if produced & 4095 < 258 {
                    yield_now().await;
                }
            }
        }
        if last != 0 {
            return Ok(bits.consumed);
        }
    }
}
