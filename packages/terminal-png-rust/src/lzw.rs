//! Bounded TIFF/PDF LZW and shared MSB bit streams.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
use safe_bash_byte_codec_engine::{Decoder, Status};
#[derive(Default)]
pub struct MsbBitWriter {
    pub bytes: Vec<u8>,
    bit_buf: u64,
    bit_cnt: u8,
}

impl MsbBitWriter {
    pub fn new() -> Self {
        Self {
            bytes: Vec::new(),
            bit_buf: 0,
            bit_cnt: 0,
        }
    }

    pub fn write_bits(&mut self, val: u64, n: u8) {
        if n == 0 {
            return;
        }
        let masked = if n >= 64 {
            val
        } else {
            val & ((1u64 << n) - 1)
        };
        self.bit_buf = (self.bit_buf << n) | masked;
        self.bit_cnt += n;
        while self.bit_cnt >= 8 {
            self.bit_cnt -= 8;
            self.bytes
                .push(((self.bit_buf >> self.bit_cnt) & 0xff) as u8);
        }
    }

    pub fn align(&mut self) {
        if self.bit_cnt > 0 {
            let pad = 8 - self.bit_cnt;
            self.write_bits(0, pad);
        }
    }

    pub fn finish(mut self) -> Vec<u8> {
        self.align();
        self.bytes
    }
}

pub struct MsbBitReader<'a> {
    data: &'a [u8],
    byte_pos: usize,
    bit_buf: u64,
    bit_cnt: u8,
}

impl<'a> MsbBitReader<'a> {
    pub fn new(data: &'a [u8], start_pos: usize) -> Self {
        Self {
            data,
            byte_pos: start_pos,
            bit_buf: 0,
            bit_cnt: 0,
        }
    }

    pub fn read_bits(&mut self, n: u8) -> Result<u64, String> {
        if n == 0 {
            return Ok(0);
        }
        while self.bit_cnt < n {
            if self.byte_pos >= self.data.len() {
                return Err("unexpected end of file".into());
            }
            self.bit_buf = (self.bit_buf << 8) | (self.data[self.byte_pos] as u64);
            self.byte_pos += 1;
            self.bit_cnt += 8;
        }
        self.bit_cnt -= n;
        let mask = if n >= 64 { u64::MAX } else { (1u64 << n) - 1 };
        Ok((self.bit_buf >> self.bit_cnt) & mask)
    }

    pub fn align_byte(&mut self) {
        let rem = self.bit_cnt % 8;
        self.bit_cnt -= rem;
    }

    pub fn consumed_bytes(&self) -> usize {
        self.byte_pos - ((self.bit_cnt / 8) as usize)
    }
}

pub fn decode(
    input: &[u8],
    early_change: f64,
    limit: usize,
    out: &mut Vec<u8>,
) -> Result<(), &'static str> {
    block_on(decode_async(input, early_change, limit, out))
}
pub async fn decode_async(
    input: &[u8],
    early_change: f64,
    limit: usize,
    out: &mut Vec<u8>,
) -> Result<(), &'static str> {
    let mut decoder = Decoder::new(early_change);
    let mut buffer = [0; 4096];
    let mut at = 0;
    loop {
        let capacity = buffer.len().min(limit.saturating_sub(out.len()));
        let step = decoder.push(
            &input[at..input.len().min(at + 1024)],
            &mut buffer[..capacity],
        );
        at += step.read;
        out.extend_from_slice(&buffer[..step.written]);
        match step.status {
            Status::End => return Ok(()),
            Status::Invalid | Status::Output if out.len() >= limit => {
                return Err("LZW output exceeds byte limit");
            }
            Status::Invalid => return Err("Invalid LZW code"),
            Status::Input if at == input.len() => return Err("Truncated LZW stream"),
            _ => yield_now().await,
        }
    }
}
