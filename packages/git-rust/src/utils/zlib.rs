use crate::errors::GitError;
use terminal_png_rust::inflate::{
    DIST_BASE, DIST_EXTRA, LEN_BASE as LENGTH_BASE, LEN_EXTRA as LENGTH_EXTRA,
};

pub fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65521;
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for chunk in data.chunks(5552) {
        for &byte in chunk {
            a += byte as u32;
            b += a;
        }
        a %= MOD_ADLER;
        b %= MOD_ADLER;
    }
    (b << 16) | a
}

#[inline]
fn reverse_bits(mut val: u16, len: u8) -> u16 {
    let mut res = 0u16;
    for _ in 0..len {
        res = (res << 1) | (val & 1);
        val >>= 1;
    }
    res
}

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

pub fn zlib_deflate(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() / 2 + 16);
    out.push(0x78);
    out.push(0x9c);
    deflate_raw_into(input, &mut out);
    let checksum = adler32(input);
    out.extend_from_slice(&checksum.to_be_bytes());
    out
}

struct BitWriter<'a> {
    out: &'a mut Vec<u8>,
    bit_buf: u32,
    bit_count: u8,
}

impl<'a> BitWriter<'a> {
    fn new(out: &'a mut Vec<u8>) -> Self {
        Self {
            out,
            bit_buf: 0,
            bit_count: 0,
        }
    }

    #[inline]
    fn write_bits(&mut self, val: u32, n: u8) {
        self.bit_buf |= val << self.bit_count;
        self.bit_count += n;
        while self.bit_count >= 8 {
            self.out.push((self.bit_buf & 0xff) as u8);
            self.bit_buf >>= 8;
            self.bit_count -= 8;
        }
    }

    #[inline]
    fn write_huffman(&mut self, code: u16, len: u8) {
        let rev = reverse_bits(code, len) as u32;
        self.write_bits(rev, len);
    }

    fn flush_align(&mut self) {
        if self.bit_count > 0 {
            self.out.push((self.bit_buf & 0xff) as u8);
            self.bit_buf = 0;
            self.bit_count = 0;
        }
    }
}

fn deflate_raw_into(input: &[u8], out: &mut Vec<u8>) {
    let mut writer = BitWriter::new(out);
    // Final block (BFINAL=1), Fixed Huffman (BTYPE=01)
    writer.write_bits(1, 1);
    writer.write_bits(1, 2);

    const HASH_BITS: usize = 14;
    const HASH_SIZE: usize = 1 << HASH_BITS;
    let mut head = vec![usize::MAX; HASH_SIZE];
    let mut prev = vec![usize::MAX; input.len()];

    let hash3 = |pos: usize| -> usize {
        let b0 = input[pos] as usize;
        let b1 = input[pos + 1] as usize;
        let b2 = input[pos + 2] as usize;
        ((b0 << 8) ^ (b1 << 4) ^ b2) & (HASH_SIZE - 1)
    };

    let mut pos = 0;
    while pos < input.len() {
        let mut best_len = 0usize;
        let mut best_dist = 0usize;

        if pos + 3 <= input.len() {
            let h = hash3(pos);
            let mut candidate = head[h];
            head[h] = pos;
            prev[pos] = candidate;

            let max_len = (input.len() - pos).min(258);
            let mut chain = 0;
            while candidate != usize::MAX && pos - candidate <= 32768 && chain < 32 {
                if input[candidate + best_len] == input[pos + best_len]
                    && input[candidate..candidate + 3] == input[pos..pos + 3]
                {
                    let mut l = 3;
                    while l < max_len && input[candidate + l] == input[pos + l] {
                        l += 1;
                    }
                    if l > best_len {
                        best_len = l;
                        best_dist = pos - candidate;
                        if l == max_len {
                            break;
                        }
                    }
                }
                candidate = prev[candidate];
                chain += 1;
            }
        }

        if best_len >= 3 {
            write_fixed_length(&mut writer, best_len);
            write_fixed_distance(&mut writer, best_dist);
            for step in 1..best_len {
                if pos + step + 3 <= input.len() {
                    let h = hash3(pos + step);
                    prev[pos + step] = head[h];
                    head[h] = pos + step;
                }
            }
            pos += best_len;
        } else {
            write_fixed_literal(&mut writer, input[pos] as u16);
            pos += 1;
        }
    }

    // End-of-block symbol 256
    write_fixed_literal(&mut writer, 256);
    writer.flush_align();
}

fn write_fixed_literal(writer: &mut BitWriter<'_>, sym: u16) {
    if sym <= 143 {
        writer.write_huffman(0x30 + sym, 8);
    } else if sym <= 255 {
        writer.write_huffman(0x190 + (sym - 144), 9);
    } else if sym <= 279 {
        writer.write_huffman(sym - 256, 7);
    } else {
        writer.write_huffman(0xc0 + (sym - 280), 8);
    }
}

fn write_fixed_length(writer: &mut BitWriter<'_>, len: usize) {
    let mut idx = 0;
    for i in (0..LENGTH_BASE.len()).rev() {
        if len >= LENGTH_BASE[i] as usize {
            idx = i;
            break;
        }
    }
    write_fixed_literal(writer, 257 + idx as u16);
    let extra = LENGTH_EXTRA[idx];
    if extra > 0 {
        writer.write_bits((len - LENGTH_BASE[idx] as usize) as u32, extra);
    }
}

fn write_fixed_distance(writer: &mut BitWriter<'_>, dist: usize) {
    let mut idx = 0;
    for i in (0..DIST_BASE.len()).rev() {
        if dist >= DIST_BASE[i] as usize {
            idx = i;
            break;
        }
    }
    writer.write_huffman(idx as u16, 5);
    let extra = DIST_EXTRA[idx];
    if extra > 0 {
        writer.write_bits((dist - DIST_BASE[idx] as usize) as u32, extra);
    }
}
