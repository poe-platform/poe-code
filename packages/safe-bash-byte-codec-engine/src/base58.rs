use crate::{Status, Step};

const SYMBOLS: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const WORK_LIMIT: usize = 4096;

/// A whole number in little-endian output-radix digits. Multiply/add each input
/// symbol incrementally; publish only at EOF, as GNU 9.11 does. No input copy or
/// second whole-output buffer is retained. Work is O(n²), storage is O(n).
pub struct Codec {
    digits: Vec<u8>,
    replacement: Vec<u8>,
    growth: usize,
    decode: bool,
    ignore: bool,
    wrap: u64,
    column: u64,
    accepted: usize,
    zeros: usize,
    position: usize,
    carry: u32,
    active: bool,
    emitting: bool,
    terminal: Option<Status>,
    work: usize,
}

impl Codec {
    pub fn new(decode: bool, ignore: bool, wrap: u64) -> Self {
        Self {
            digits: Vec::new(), replacement: Vec::new(), growth: 0,
            decode, ignore, wrap, column: 0, accepted: 0, zeros: 0,
            position: 0, carry: 0, active: false, emitting: false,
            terminal: None, work: 0,
        }
    }

    fn bound(&self, count: usize) -> Option<usize> {
        if self.decode { return Some(count); }
        let size = count.div_ceil(100).checked_mul(138)?.checked_add(1)?;
        // Check wrapping arithmetic too, though newlines go straight to output.
        if self.wrap != 0 {
            let _: usize = (size as u64).checked_add((size as u64).div_ceil(self.wrap))?
                .try_into().ok()?;
        }
        Some(size)
    }

    /// Reserve this many bytes before calling grow; old storage remains live
    /// until its bounded replacement copy finishes in push.
    pub fn growth(&self) -> usize { self.growth }

    pub fn memory_bytes(&self) -> usize {
        self.digits.capacity() + self.replacement.capacity()
    }

    pub fn grow(&mut self) -> bool {
        if self.growth == 0 || self.replacement.capacity() != 0 { return false; }
        if self.replacement.try_reserve_exact(self.growth).is_err() { return false; }
        self.growth = 0;
        true
    }

    fn finish(&mut self, status: Status) -> Status {
        self.digits = Vec::new();
        self.replacement = Vec::new();
        self.growth = 0;
        self.terminal = Some(status);
        status
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8], final_chunk: bool) -> Step {
        let mut read = 0;
        let mut written = 0;
        self.work = 0;
        let status = loop {
            if let Some(status) = self.terminal { break status; }
            if self.growth != 0 || self.work == WORK_LIMIT { break Status::Yield; }
            self.work += 1;
            if self.replacement.capacity() != 0 {
                if self.replacement.len() < self.digits.len() {
                    self.replacement.push(self.digits[self.replacement.len()]);
                } else {
                    self.digits = std::mem::take(&mut self.replacement);
                }
                continue;
            }
            if self.emitting {
                if self.zeros == 0 && self.position == 0 && (self.decode || self.column == 0) {
                    break self.finish(Status::End);
                }
                if written == output.len() { break Status::Output; }
                let byte = if !self.decode && self.wrap != 0
                    && (self.column == self.wrap || self.zeros == 0 && self.position == 0) {
                    self.column = 0;
                    b'\n'
                } else {
                    let digit = if self.zeros != 0 {
                        self.zeros -= 1;
                        0
                    } else {
                        self.position -= 1;
                        self.digits[self.position]
                    };
                    if self.decode { digit } else {
                        if self.wrap != 0 { self.column += 1; }
                        SYMBOLS[usize::from(digit)]
                    }
                };
                output[written] = byte;
                written += 1;
                continue;
            }
            if self.active {
                let radix = if self.decode { 256 } else { 58 };
                if self.position < self.digits.len() {
                    let value = u32::from(self.digits[self.position])
                        * if self.decode { 58 } else { 256 } + self.carry;
                    self.digits[self.position] = (value % radix) as u8;
                    self.carry = value / radix;
                    self.position += 1;
                } else if self.carry != 0 {
                    if self.digits.len() == self.digits.capacity() {
                        let Some(bound) = self.bound(self.accepted) else { break self.finish(Status::Invalid); };
                        self.growth = self.digits.capacity().saturating_mul(2).max(64).min(bound);
                        if self.growth <= self.digits.capacity() { break self.finish(Status::Invalid); }
                        break Status::Yield;
                    }
                    self.digits.push((self.carry % radix) as u8);
                    self.carry /= radix;
                    self.position += 1;
                } else {
                    self.active = false;
                }
                continue;
            }
            if read == input.len() {
                if !final_chunk { break Status::Input; }
                self.emitting = true;
                self.position = self.digits.len();
                continue;
            }
            let byte = input[read];
            read += 1;
            let digit = if self.decode {
                if byte == b'\n' { continue; }
                let Some(digit) = SYMBOLS.iter().position(|&symbol| symbol == byte) else {
                    if self.ignore { continue; }
                    break self.finish(Status::Invalid);
                };
                digit as u8
            } else { byte };
            let Some(count) = self.accepted.checked_add(1).filter(|&n| self.bound(n).is_some()) else {
                break self.finish(Status::Invalid);
            };
            self.accepted = count;
            if self.digits.is_empty() && digit == 0 {
                self.zeros += 1;
            } else {
                self.carry = u32::from(digit);
                self.position = 0;
                self.active = true;
            }
        };
        Step { read, written, status }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversion_and_copy_work_is_bounded_even_with_eof_input() {
        for decode in [false, true] {
            let mut totals = Vec::new();
            for size in [64, 128] {
                let input = vec![if decode { b'z' } else { 255 }; size];
                let mut codec = Codec::new(decode, false, 0);
                let mut offset = 0;
                let mut work = 0;
                let mut yields = 0;
                loop {
                    let step = codec.push(&input[offset..], &mut [0; 1], true);
                    offset += step.read;
                    assert!(codec.work <= WORK_LIMIT);
                    work += codec.work;
                    if codec.growth() != 0 { assert!(codec.grow()); }
                    if step.status == Status::Yield { yields += 1; }
                    if step.status == Status::End { break; }
                    assert_ne!(step.status, Status::Invalid);
                }
                assert!(yields > 0);
                assert_eq!(offset, size);
                // At most two output digits per source byte, plus linear copy,
                // input, carry and output work. This is a deterministic bound.
                assert!(work <= 2 * size * size + 16 * size);
                assert_eq!(codec.memory_bytes(), 0);
                totals.push(work);
            }
            assert!(totals[1] > 3 * totals[0]);
            assert!(totals[1] < 5 * totals[0]);
        }
    }

    #[test]
    fn growth_waits_for_admission_and_overflow_never_allocates() {
        let mut codec = Codec::new(false, false, 0);
        assert_eq!(codec.push(&[255], &mut [0; 1], true).status, Status::Yield);
        assert_eq!(codec.memory_bytes(), 0);
        assert!(codec.growth() > 0);
        assert_eq!(codec.push(&[], &mut [0; 1], true).status, Status::Yield);
        assert_eq!(codec.memory_bytes(), 0);
        codec.growth = usize::MAX;
        assert!(!codec.grow(), "impossible allocation fails without changing storage");
        assert_eq!(codec.memory_bytes(), 0);
        assert_eq!(codec.bound(usize::MAX), None);
        codec.accepted = usize::MAX;
        codec.growth = 0;
        codec.active = false;
        assert_eq!(codec.push(&[1], &mut [0; 1], true).status, Status::Invalid);
        assert_eq!(codec.memory_bytes(), 0);
    }
}
