use std::collections::HashMap;

mod printable;
pub mod quote;
pub mod base;
pub mod base58;
pub mod escapes;
pub mod case;
pub mod ssh;
pub mod pem;
pub mod deflate;
#[cfg(feature = "zlib")]
pub mod zlib;
pub mod z85;
mod lzw;
pub mod packbits;
pub mod png;
pub mod qoi;
pub mod pdf;
pub use lzw::Decoder;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Status {
    Input,
    Output,
    End,
    Invalid,
    InvalidHex,
    InvalidAscii85,
    MisplacedZero,
    SingleDigit,
    /// Input ended at a PDF delimiter; push with `final_chunk` to recover its tail.
    Finalize,
    TruncatedLiteral,
    TruncatedRepeat,
    /// A bounded work slice finished; yield to cancellation/budget checks.
    Yield,
}

pub struct Step {
    pub read: usize,
    pub written: usize,
    pub status: Status,
}

/// TIFF/PDF early-change LZW, with the native encoder's dictionary reset point.
pub struct Encoder {
    dictionary: HashMap<(u16, u8), u16>,
    prefix: Option<u16>,
    width: u8,
    bits: u8,
    buffer: u32,
    started: bool,
}

impl Default for Encoder {
    fn default() -> Self {
        Self {
            dictionary: HashMap::new(),
            prefix: None,
            width: 9,
            bits: 0,
            buffer: 0,
            started: false,
        }
    }
}

impl Encoder {
    fn write(&mut self, code: u16, output: &mut Vec<u8>) {
        self.buffer = (self.buffer << self.width) | u32::from(code);
        self.bits += self.width;
        while self.bits >= 8 {
            self.bits -= 8;
            output.push((self.buffer >> self.bits) as u8);
        }
    }

    pub fn push(&mut self, input: &[u8], output: &mut Vec<u8>) {
        if !self.started {
            self.write(256, output);
            self.started = true;
        }
        for &byte in input {
            let Some(prefix) = self.prefix else {
                self.prefix = Some(u16::from(byte));
                continue;
            };
            if let Some(&phrase) = self.dictionary.get(&(prefix, byte)) {
                self.prefix = Some(phrase);
                continue;
            }
            self.write(prefix, output);
            let next = 258 + self.dictionary.len() as u16;
            self.dictionary.insert((prefix, byte), next);
            if self.width < 12 && next + 1 == 1 << self.width {
                self.width += 1;
            }
            if next == 4093 {
                self.write(256, output);
                self.dictionary.clear();
                self.width = 9;
            }
            self.prefix = Some(u16::from(byte));
        }
    }

    pub fn finish(mut self, output: &mut Vec<u8>) {
        self.push(&[], output);
        if let Some(prefix) = self.prefix {
            self.write(prefix, output);
            if self.width < 12 && 259 + self.dictionary.len() == 1 << self.width {
                self.width += 1;
            }
        }
        self.write(257, output);
        if self.bits > 0 {
            output.push((self.buffer << (8 - self.bits)) as u8);
        }
    }
}

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;
