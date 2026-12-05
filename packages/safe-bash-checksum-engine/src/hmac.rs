use crate::Digest;

#[derive(Clone)]
pub struct Hmac {
    pub(crate) inner: Digest,
    pub(crate) outer: Digest,
}

impl Hmac {
    /// `digest` must be a fresh cryptographic digest, without input bytes.
    pub fn new(digest: Digest, key: &[u8]) -> Self {
        let mut pad = [0u8; 144];
        let pad = &mut pad[..digest.size];
        if key.len() > pad.len() {
            let mut hash = digest.clone();
            hash.update(key);
            hash.finish(&mut pad[..digest.output_size]);
        } else {
            pad[..key.len()].copy_from_slice(key);
        }
        let mut inner = digest.clone();
        let mut outer = digest;
        for byte in &mut *pad {
            *byte ^= 0x36;
        }
        inner.update(pad);
        for byte in &mut *pad {
            *byte ^= 0x36 ^ 0x5c;
        }
        outer.update(pad);
        for byte in pad {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
        Self { inner, outer }
    }

    pub fn output_size(&self) -> usize {
        self.inner.output_size
    }

    pub fn update(&mut self, data: &[u8]) {
        self.inner.update(data);
    }

    pub fn finish(mut self, output: &mut [u8]) {
        self.inner.finish(output);
        self.outer.update(output);
        self.outer.finish(output);
    }
}
