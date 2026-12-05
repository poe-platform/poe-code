use crate::Aes;
use ghash::{
    GHash,
    universal_hash::{KeyInit, UniversalHash},
};

/// Incremental authentication for AES-GCM with no additional data.
pub struct GcmAuthentication {
    hash: GHash,
    mask: [u8; 16],
    tail: [u8; 16],
    used: usize,
    length: u64,
}

impl GcmAuthentication {
    /// Reject counter exhaustion before changing the authentication state.
    pub fn update(&mut self, mut bytes: &[u8]) -> bool {
        if bytes.len() as u64 > (1u64 << 36) - 32 - self.length {
            return false;
        }
        self.length += bytes.len() as u64;
        if self.used != 0 {
            let count = bytes.len().min(16 - self.used);
            self.tail[self.used..self.used + count].copy_from_slice(&bytes[..count]);
            self.used += count;
            bytes = &bytes[count..];
            if self.used < 16 {
                return true;
            }
            self.hash.update(&[self.tail.into()]);
            self.used = 0;
        }
        let complete = bytes.len() / 16 * 16;
        self.hash.update_padded(&bytes[..complete]);
        self.tail[..bytes.len() - complete].copy_from_slice(&bytes[complete..]);
        self.used = bytes.len() - complete;
        true
    }

    fn finish(&self) -> GHash {
        let mut hash = self.hash.clone();
        hash.update_padded(&self.tail[..self.used]);
        let mut lengths = [0; 16];
        lengths[8..].copy_from_slice(&(self.length * 8).to_be_bytes());
        hash.update(&[lengths.into()]);
        hash
    }

    pub fn tag(&self) -> [u8; 16] {
        let mut tag = self.mask;
        for (value, hashed) in tag.iter_mut().zip(self.finish().finalize()) {
            *value ^= hashed;
        }
        tag
    }

    pub fn verify(&self, tag: &[u8; 16]) -> bool {
        let mut expected = self.mask;
        for (value, supplied) in expected.iter_mut().zip(tag) {
            *value ^= supplied;
        }
        // RustCrypto's comparison is constant-time.
        self.finish().verify((&expected).into()).is_ok()
    }
}

impl Drop for GcmAuthentication {
    fn drop(&mut self) {
        // GHash wipes its key through its zeroize feature.
        for byte in &mut self.mask {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

impl Aes {
    /// AES-GCM with a 96-bit nonce, a 128-bit tag and no additional data.
    /// The caller must use a fresh nonce for each encryption under a key.
    pub fn encrypt_gcm(&self, bytes: &mut [u8], nonce: &[u8; 12]) -> [u8; 16] {
        assert!(bytes.len() as u64 <= (1u64 << 36) - 32);
        self.xor_ctr(bytes, &mut gcm_counter(nonce));
        let mut authentication = self.gcm_authentication(nonce);
        assert!(authentication.update(bytes));
        authentication.tag()
    }

    /// Authenticate before decrypting; invalid tags leave ciphertext untouched.
    pub fn decrypt_gcm(&self, bytes: &mut [u8], nonce: &[u8; 12], tag: &[u8; 16]) -> bool {
        let mut authentication = self.gcm_authentication(nonce);
        if !authentication.update(bytes) || !authentication.verify(tag) {
            return false;
        }
        self.xor_ctr(bytes, &mut gcm_counter(nonce));
        true
    }

    pub fn gcm_authentication(&self, nonce: &[u8; 12]) -> GcmAuthentication {
        let mut initial = gcm_counter(nonce);
        initial[15] = 1;
        GcmAuthentication {
            hash: GHash::new((&self.encrypt_block(&[0; 16])).into()),
            mask: self.encrypt_block(&initial),
            tail: [0; 16],
            used: 0,
            length: 0,
        }
    }
}

fn gcm_counter(nonce: &[u8; 12]) -> [u8; 16] {
    let mut counter = [0; 16];
    counter[..12].copy_from_slice(nonce);
    counter[15] = 2;
    // The GCM input bound prevents carry into the nonce in the shared CTR loop.
    counter
}
