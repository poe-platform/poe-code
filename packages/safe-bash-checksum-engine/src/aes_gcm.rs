use crate::Aes;
use ghash::{
    GHash,
    universal_hash::{KeyInit, UniversalHash},
};

impl Aes {
    /// AES-GCM with a 96-bit nonce, a 128-bit tag and no additional data.
    /// The caller must use a fresh nonce for each encryption under a key.
    pub fn encrypt_gcm(&self, bytes: &mut [u8], nonce: &[u8; 12]) -> [u8; 16] {
        assert!(bytes.len() as u64 <= (1u64 << 36) - 32);
        self.xor_ctr(bytes, &mut gcm_counter(nonce));
        let (hash, mut tag) = self.gcm_authentication(bytes, nonce);
        for (value, hashed) in tag.iter_mut().zip(hash.finalize()) {
            *value ^= hashed;
        }
        tag
    }

    /// Authenticate before decrypting; invalid tags leave ciphertext untouched.
    pub fn decrypt_gcm(&self, bytes: &mut [u8], nonce: &[u8; 12], tag: &[u8; 16]) -> bool {
        if bytes.len() as u64 > (1u64 << 36) - 32 {
            return false;
        }
        let (hash, mut expected) = self.gcm_authentication(bytes, nonce);
        for (value, supplied) in expected.iter_mut().zip(tag) {
            *value ^= supplied;
        }
        // RustCrypto's comparison is constant-time.
        if hash.verify((&expected).into()).is_err() {
            return false;
        }
        self.xor_ctr(bytes, &mut gcm_counter(nonce));
        true
    }

    fn gcm_authentication(&self, bytes: &[u8], nonce: &[u8; 12]) -> (GHash, [u8; 16]) {
        let mut hash = GHash::new((&self.encrypt_block(&[0; 16])).into());
        hash.update_padded(bytes);
        let mut lengths = [0; 16];
        lengths[8..].copy_from_slice(&(bytes.len() as u64 * 8).to_be_bytes());
        hash.update(&[lengths.into()]);
        let mut initial = gcm_counter(nonce);
        initial[15] = 1;
        (hash, self.encrypt_block(&initial))
    }
}

fn gcm_counter(nonce: &[u8; 12]) -> [u8; 16] {
    let mut counter = [0; 16];
    counter[..12].copy_from_slice(nonce);
    counter[15] = 2;
    // The GCM input bound prevents carry into the nonce in the shared CTR loop.
    counter
}
