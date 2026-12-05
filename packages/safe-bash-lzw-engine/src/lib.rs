use std::collections::HashMap;

mod decoder;
pub use decoder::{Decoder, Status, Step};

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
