const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

fn aes_xtime(x: u8) -> u8 {
    (x << 1) ^ (if (x & 0x80) != 0 { 0x1b } else { 0 })
}

fn mix_column(column: &mut [u8; 4]) {
    let [a, b, c, d] = *column;
    let sum = a ^ b ^ c ^ d;
    *column = [
        a ^ sum ^ aes_xtime(a ^ b),
        b ^ sum ^ aes_xtime(b ^ c),
        c ^ sum ^ aes_xtime(c ^ d),
        d ^ sum ^ aes_xtime(d ^ a),
    ];
}

/// AES key schedule shared by native commands and portable WASM consumers.
pub struct Aes {
    round_keys: Vec<[u8; 16]>,
}

impl Aes {
    pub fn new(key: &[u8]) -> Option<Self> {
        if ![16, 24, 32].contains(&key.len()) {
            return None;
        }
        let nk = key.len() / 4;
        let nr = nk + 6;
        let nb_words = 4 * (nr + 1);
        let mut w = vec![[0u8; 4]; nb_words];
        for i in 0..nk {
            w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]];
        }
        let rcon: [u8; 11] = [
            0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36,
        ];
        for i in nk..nb_words {
            let mut temp = w[i - 1];
            if i % nk == 0 {
                temp = [
                    AES_SBOX[temp[1] as usize] ^ rcon[i / nk],
                    AES_SBOX[temp[2] as usize],
                    AES_SBOX[temp[3] as usize],
                    AES_SBOX[temp[0] as usize],
                ];
            } else if nk > 6 && i % nk == 4 {
                temp = [
                    AES_SBOX[temp[0] as usize],
                    AES_SBOX[temp[1] as usize],
                    AES_SBOX[temp[2] as usize],
                    AES_SBOX[temp[3] as usize],
                ];
            }
            let prev = w[i - nk];
            w[i] = [
                prev[0] ^ temp[0],
                prev[1] ^ temp[1],
                prev[2] ^ temp[2],
                prev[3] ^ temp[3],
            ];
        }
        let mut round_keys = Vec::with_capacity(nr + 1);
        for r in 0..=nr {
            let mut rk = [0u8; 16];
            for c in 0..4 {
                rk[4 * c..4 * c + 4].copy_from_slice(&w[4 * r + c]);
            }
            round_keys.push(rk);
        }
        for word in &mut w {
            for byte in word {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
        }
        Some(Self { round_keys })
    }

    pub fn encrypt_block(&self, block: &[u8; 16]) -> [u8; 16] {
        let round_keys = &self.round_keys;
        let nr = round_keys.len() - 1;
        let mut s = *block;
        for i in 0..16 {
            s[i] ^= round_keys[0][i];
        }
        for (round, key) in round_keys.iter().enumerate().skip(1) {
            for i in 0..16 {
                s[i] = AES_SBOX[s[i] as usize];
            }
            let t = s;
            s[1] = t[5];
            s[5] = t[9];
            s[9] = t[13];
            s[13] = t[1];
            s[2] = t[10];
            s[6] = t[14];
            s[10] = t[2];
            s[14] = t[6];
            s[3] = t[15];
            s[7] = t[3];
            s[11] = t[7];
            s[15] = t[11];
            if round < nr {
                for column in s.as_chunks_mut::<4>().0 {
                    mix_column(column);
                }
            }
            for i in 0..16 {
                s[i] ^= key[i];
            }
        }
        s
    }

    pub fn decrypt_block(&self, block: &[u8; 16]) -> [u8; 16] {
        let round_keys = &self.round_keys;
        let nr = round_keys.len() - 1;
        let mut s = *block;
        for i in 0..16 {
            s[i] ^= round_keys[nr][i];
        }
        for round in (1..=nr).rev() {
            let t = s;
            s[1] = t[13];
            s[5] = t[1];
            s[9] = t[5];
            s[13] = t[9];
            s[2] = t[10];
            s[6] = t[14];
            s[10] = t[2];
            s[14] = t[6];
            s[3] = t[7];
            s[7] = t[11];
            s[11] = t[15];
            s[15] = t[3];
            for i in 0..16 {
                s[i] = AES_INV_SBOX[s[i] as usize];
            }
            for i in 0..16 {
                s[i] ^= round_keys[round - 1][i];
            }
            if round > 1 {
                for column in s.as_chunks_mut::<4>().0 {
                    let u = aes_xtime(aes_xtime(column[0] ^ column[2]));
                    let v = aes_xtime(aes_xtime(column[1] ^ column[3]));
                    column[0] ^= u;
                    column[1] ^= v;
                    column[2] ^= u;
                    column[3] ^= v;
                    mix_column(column);
                }
            }
        }
        s
    }

    /// Encrypt complete CBC blocks in place, updating the IV for the next chunk.
    pub fn encrypt_cbc(&self, bytes: &mut [u8], iv: &mut [u8; 16]) {
        assert!(bytes.len().is_multiple_of(16));
        for block in bytes.as_chunks_mut::<16>().0 {
            for (value, previous) in block.iter_mut().zip(iv.iter()) {
                *value ^= *previous;
            }
            *block = self.encrypt_block(block);
            *iv = *block;
        }
    }

    /// Decrypt complete CBC blocks in place, updating the IV for the next chunk.
    pub fn decrypt_cbc(&self, bytes: &mut [u8], iv: &mut [u8; 16]) {
        assert!(bytes.len().is_multiple_of(16));
        for block in bytes.as_chunks_mut::<16>().0 {
            let encrypted = *block;
            *block = self.decrypt_block(block);
            for (value, previous) in block.iter_mut().zip(iv.iter()) {
                *value ^= *previous;
            }
            *iv = encrypted;
        }
    }

    /// Big-endian AES-CTR, advancing the counter past every consumed block.
    /// A partial final block discards its unused keystream bytes.
    pub fn xor_ctr(&self, bytes: &mut [u8], counter: &mut [u8; 16]) {
        for chunk in bytes.chunks_mut(16) {
            let mut stream = self.encrypt_block(counter);
            for (byte, key) in chunk.iter_mut().zip(&stream) {
                *byte ^= key;
            }
            for byte in &mut stream {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
            *counter = u128::from_be_bytes(*counter).wrapping_add(1).to_be_bytes();
        }
    }

    /// WinZip AES: a little-endian 128-bit counter starting at one.
    pub fn xor_zip_ctr(&self, bytes: &mut [u8], position: u64) {
        let mut counter = u128::from(position / 16) + 1;
        let mut skip = (position % 16) as usize;
        let mut offset = 0;
        while offset < bytes.len() {
            let mut stream = self.encrypt_block(&counter.to_le_bytes());
            let length = (16 - skip).min(bytes.len() - offset);
            for (byte, key) in bytes[offset..offset + length]
                .iter_mut()
                .zip(&stream[skip..])
            {
                *byte ^= key;
            }
            for byte in &mut stream {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
            counter += 1;
            offset += length;
            skip = 0;
        }
    }
}

impl Drop for Aes {
    fn drop(&mut self) {
        for key in &mut self.round_keys {
            for byte in key {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
        }
    }
}
