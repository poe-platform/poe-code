mod aes;
mod aes_gcm;
pub use aes::Aes;
pub use aes_gcm::GcmAuthentication;
mod ed25519;
pub use ed25519::{ed25519_pubkey_from_seed, ed25519_sign, ed25519_verify};
mod blowfish;
pub use blowfish::BlowfishCfb;
mod adler32;
pub use adler32::adler32;
mod crc32;
pub use crc32::crc32;
mod crc32_be;
pub use crc32_be::crc32_be;
mod zip_crypto;
pub use zip_crypto::ZipCrypto;
mod rc4;
pub use rc4::Rc4;
mod hmac;
mod ripemd;
mod murmur3;
mod pbkdf2;
mod crypt_password;
pub use crypt_password::CryptPassword;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;
pub use hmac::Hmac;
pub use pbkdf2::pbkdf2_block;

const SHA256: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const SHA224: [u32; 8] = [
    0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4,
];
const SHA384: [u64; 8] = [
    0xcbbb9d5dc1059ed8,
    0x629a292a367cd507,
    0x9159015a3070dd17,
    0x152fecd8f70e5939,
    0x67332667ffc00b31,
    0x8eb44a8768581511,
    0xdb0c2e0d64f98fa7,
    0x47b5481dbefa4fa4,
];
const SHA512: [u64; 8] = [
    0x6a09e667f3bcc908,
    0xbb67ae8584caa73b,
    0x3c6ef372fe94f82b,
    0xa54ff53a5f1d36f1,
    0x510e527fade682d1,
    0x9b05688c2b3e6c1f,
    0x1f83d9abfb41bd6b,
    0x5be0cd19137e2179,
];
const SHA512_224: [u64; 8] = [
    0x8c3d37c819544da2,
    0x73e1996689dcd4d6,
    0x1dfab7ae32ff9c82,
    0x679dd514582f9fcf,
    0x0f6d2b697bd44da8,
    0x77e36f7304c48942,
    0x3f9d85a86a1d36c8,
    0x1112e6ad91d692a1,
];
const SHA512_256: [u64; 8] = [
    0x22312194fc2bf72c,
    0x9f555fa3c84c64c2,
    0x2393b86b6f53b151,
    0x963877195940eabd,
    0x96283ee2a88effe3,
    0xbe5e1e2553863992,
    0x2b0199fc2c85b8aa,
    0x0eb72ddc81c52ca2,
];
const SM3: [u32; 8] = [
    0x7380_166f,
    0x4914_b2b9,
    0x1724_42d7,
    0xda8a_0600,
    0xa96f_30bc,
    0x1631_38aa,
    0xe38d_ee4d,
    0xb0fb_0e4e,
];
const MD5: [u32; 4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
const SHA1: [u32; 5] = [MD5[0], MD5[1], MD5[2], MD5[3], 0xc3d2e1f0];

#[derive(Clone)]
enum State {
    Md5([u32; 4]),
    Ripemd(ripemd::Ripemd),
    Murmur3(murmur3::Murmur3),
    Sha1([u32; 5]),
    Sha256([u32; 8]),
    Sha512([u64; 8]),
    Sm3([u32; 8]),
    Blake2b([u64; 8]),
    Sha3([u64; 25]),
    Crc(u32),
    Crc32b(u32),
    Bsd(u32),
    Sysv(u32),
}

impl State {
    fn compress(&mut self, block: &[u8], end: u64, last: bool) {
        match self {
            Self::Md5(h) => md5_block(h, block),
            Self::Ripemd(h) => h.compress(block),
            Self::Murmur3(h) => {
                if last {
                    h.finish(block, end);
                } else {
                    h.compress(block);
                }
            }
            Self::Sha1(h) => sha1_block(h, block),
            Self::Sha256(h) => sha256_block(h, block),
            Self::Sha512(h) => sha512_block(h, block),
            Self::Sm3(h) => sm3_block(h, block),
            Self::Blake2b(h) => blake2b_block(h, block, end, last),
            Self::Sha3(h) => sha3_block(h, block),
            Self::Crc(h) => {
                *h = crc32_be(block, *h);
            }
            Self::Crc32b(h) => {
                *h = !crc32(block, !*h);
            }
            Self::Bsd(h) => {
                for &byte in block {
                    *h = u32::from((*h as u16).rotate_right(1).wrapping_add(u16::from(byte)));
                }
            }
            Self::Sysv(h) => {
                for &byte in block {
                    *h = h.wrapping_add(u32::from(byte));
                }
            }
        }
    }
}

#[derive(Clone)]
pub struct Digest {
    state: State,
    tail: [u8; 144], // SHA3-224 has the largest block.
    size: usize,
    used: usize,
    compressed: u64,
    pub output_size: usize,
}

impl Digest {
    /// Wipe retained state before disposal. The digest must not be reused.
    pub fn clear(&mut self) {
        // Volatile writes keep cleanup from being removed before deallocation.
        match &mut self.state {
            crate::State::Crc(h)
            | crate::State::Crc32b(h)
            | crate::State::Bsd(h)
            | crate::State::Sysv(h) => unsafe { std::ptr::write_volatile(h, 0) },
            crate::State::Md5(h) => h
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Ripemd(h) => h
                .state
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Murmur3(h) => h
                .0
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Sha1(h) => h
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Sha256(h) | crate::State::Sm3(h) => h
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Sha512(h) | crate::State::Blake2b(h) => h
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
            crate::State::Sha3(h) => h
                .iter_mut()
                .for_each(|v| unsafe { std::ptr::write_volatile(v, 0) }),
        }
        for byte in &mut self.tail {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }

    fn new(state: State, output_size: usize) -> Self {
        let size = match state {
            State::Murmur3(_) => 16,
            State::Sha512(_) | State::Blake2b(_) => 128,
            State::Sha3(_) => 200 - 2 * output_size,
            _ => 64,
        };
        Self {
            state,
            tail: [0; 144],
            size,
            used: 0,
            compressed: 0,
            output_size,
        }
    }

    pub fn checksum(algo: &str, bits: usize) -> Option<Self> {
        let (state, size) = match algo {
            "crc" => (State::Crc(0), 4),
            "crc32b" => (State::Crc32b(u32::MAX), 4),
            "bsd" => (State::Bsd(0), 4),
            "sysv" => (State::Sysv(0), 4),
            "md5" => (State::Md5(MD5), 16),
            // FFmpeg's MurmurHash3 x64/128 uses this 64-bit seed for both words.
            "murmur3" => (State::Murmur3(murmur3::Murmur3([0x725acc55daddca55; 2])), 16),
            "ripemd128" => (State::Ripemd(ripemd::Ripemd::new(4)), 16),
            "ripemd160" => (State::Ripemd(ripemd::Ripemd::new(5)), 20),
            "ripemd256" => (State::Ripemd(ripemd::Ripemd::new(8)), 32),
            "ripemd320" => (State::Ripemd(ripemd::Ripemd::new(10)), 40),
            "sha1" => (State::Sha1(SHA1), 20),
            "sha224" => (State::Sha256(SHA224), 28),
            "sha256" => (State::Sha256(SHA256), 32),
            "sha384" => (State::Sha512(SHA384), 48),
            "sha512" => (State::Sha512(SHA512), 64),
            "sha512/224" => (State::Sha512(SHA512_224), 28),
            "sha512/256" => (State::Sha512(SHA512_256), 32),
            "sm3" => (State::Sm3(SM3), 32),
            "blake2b" if (8..=512).contains(&bits) && bits.is_multiple_of(8) => {
                let size = bits / 8;
                let mut h = SHA512;
                h[0] ^= 0x0101_0000 ^ size as u64;
                (State::Blake2b(h), size)
            }
            "sha3" if matches!(bits, 224 | 256 | 384 | 512) => (State::Sha3([0; 25]), bits / 8),
            _ => return None,
        };
        Some(Self::new(state, size))
    }

    pub fn update(&mut self, mut data: &[u8]) {
        if self.used != 0 {
            let copy = (self.size - self.used).min(data.len());
            self.tail[self.used..self.used + copy].copy_from_slice(&data[..copy]);
            self.used += copy;
            data = &data[copy..];
            if data.is_empty() {
                return;
            }
            self.compressed += self.size as u64;
            self.state
                .compress(&self.tail[..self.size], self.compressed, false);
        }
        // Keep the last block (even when full): BLAKE2b marks it during compression.
        while data.len() > self.size {
            let (block, rest) = data.split_at(self.size);
            self.compressed += self.size as u64;
            self.state.compress(block, self.compressed, false);
            data = rest;
        }
        self.tail[..data.len()].copy_from_slice(data);
        self.used = data.len();
    }

    pub fn finish(mut self, out: &mut [u8]) {
        let length = self.compressed + self.used as u64;
        let block = &mut self.tail[..self.size];
        block[self.used..].fill(0);
        if matches!(
            self.state,
            State::Crc(_) | State::Crc32b(_) | State::Bsd(_) | State::Sysv(_) | State::Murmur3(_)
        ) {
            self.state.compress(&block[..self.used], length, true);
        } else if matches!(self.state, State::Blake2b(_)) {
            self.state.compress(block, length, true);
        } else {
            if self.used == self.size {
                self.state.compress(block, length, false);
                self.used = 0;
                block.fill(0);
            }
            if matches!(self.state, State::Sha3(_)) {
                block[self.used] = 0x06;
                block[self.size - 1] |= 0x80;
            } else {
                block[self.used] = 0x80;
                let length_pos = self.size - self.size / 8;
                if self.used >= length_pos {
                    self.state.compress(block, length, false);
                    block.fill(0);
                }
                match self.state {
                    State::Md5(_) | State::Ripemd(_) => {
                        block[length_pos..].copy_from_slice(&length.wrapping_mul(8).to_le_bytes())
                    }
                    State::Sha512(_) => {
                        block[length_pos..].copy_from_slice(&(u128::from(length) * 8).to_be_bytes())
                    }
                    _ => block[length_pos..].copy_from_slice(&length.wrapping_mul(8).to_be_bytes()),
                }
            }
            self.state.compress(block, length, false);
        }
        let n = self.output_size;
        match self.state {
            State::Crc(mut crc) => {
                let mut size = length;
                while size != 0 {
                    crc = crc32_be(&[size as u8], crc);
                    size >>= 8;
                }
                out.copy_from_slice(&(!crc).to_be_bytes());
            }
            State::Crc32b(crc) => out.copy_from_slice(&(!crc).to_be_bytes()),
            State::Bsd(sum) => out.copy_from_slice(&sum.to_be_bytes()),
            State::Sysv(sum) => {
                let sum = (sum & 0xffff) + (sum >> 16);
                out.copy_from_slice(&((sum & 0xffff) + (sum >> 16)).to_be_bytes());
            }
            State::Md5(h) => out.copy_from_slice(h.map(u32::to_le_bytes).as_flattened()),
            State::Ripemd(h) => out.copy_from_slice(&h.state.map(u32::to_le_bytes).as_flattened()[..n]),
            State::Murmur3(h) => out.copy_from_slice(h.0.map(u64::to_le_bytes).as_flattened()),
            State::Sha1(h) => out.copy_from_slice(h.map(u32::to_be_bytes).as_flattened()),
            State::Sha256(h) | State::Sm3(h) => {
                out.copy_from_slice(&h.map(u32::to_be_bytes).as_flattened()[..n])
            }
            State::Sha512(h) => out.copy_from_slice(&h.map(u64::to_be_bytes).as_flattened()[..n]),
            State::Blake2b(h) => out.copy_from_slice(&h.map(u64::to_le_bytes).as_flattened()[..n]),
            State::Sha3(h) => out.copy_from_slice(&h.map(u64::to_le_bytes).as_flattened()[..n]),
        }
    }
}

fn hash_bytes<const N: usize>(state: State, data: &[u8]) -> [u8; N] {
    let mut digest = Digest::new(state, N);
    digest.update(data);
    let mut out = [0; N];
    digest.finish(&mut out);
    out
}
pub fn md5_bytes(data: &[u8]) -> [u8; 16] {
    hash_bytes(State::Md5(MD5), data)
}
pub fn sha1_bytes(data: &[u8]) -> [u8; 20] {
    hash_bytes(State::Sha1(SHA1), data)
}
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    hash_bytes(State::Sha256(SHA256), data)
}
pub fn sha384_bytes(data: &[u8]) -> [u8; 48] {
    hash_bytes(State::Sha512(SHA384), data)
}
pub fn sha512_bytes(data: &[u8]) -> [u8; 64] {
    hash_bytes(State::Sha512(SHA512), data)
}

fn md5_block(h: &mut [u32; 4], chunk: &[u8]) {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut m = [0u32; 16];
    for i in 0..16 {
        m[i] = u32::from_le_bytes([
            chunk[i * 4],
            chunk[i * 4 + 1],
            chunk[i * 4 + 2],
            chunk[i * 4 + 3],
        ]);
    }

    let mut a = h[0];
    let mut b = h[1];
    let mut c = h[2];
    let mut d = h[3];

    for i in 0..64 {
        let (f, g) = match i {
            0..=15 => ((b & c) | ((!b) & d), i),
            16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
            32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
            _ => (c ^ (b | (!d)), (7 * i) % 16),
        };
        let temp = d;
        d = c;
        c = b;
        b = b.wrapping_add(
            a.wrapping_add(f)
                .wrapping_add(K[i])
                .wrapping_add(m[g])
                .rotate_left(S[i]),
        );
        a = temp;
    }

    h[0] = h[0].wrapping_add(a);
    h[1] = h[1].wrapping_add(b);
    h[2] = h[2].wrapping_add(c);
    h[3] = h[3].wrapping_add(d);
}

fn sha1_block(h: &mut [u32; 5], chunk: &[u8]) {
    let mut w = [0u32; 80];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([
            chunk[i * 4],
            chunk[i * 4 + 1],
            chunk[i * 4 + 2],
            chunk[i * 4 + 3],
        ]);
    }
    for i in 16..80 {
        w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
    }

    let mut a = h[0];
    let mut b = h[1];
    let mut c = h[2];
    let mut d = h[3];
    let mut e = h[4];

    for (i, word) in w.iter().enumerate() {
        let (f, k) = match i {
            0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
            20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
            40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
            _ => (b ^ c ^ d, 0xca62c1d6u32),
        };
        let temp = a
            .rotate_left(5)
            .wrapping_add(f)
            .wrapping_add(e)
            .wrapping_add(k)
            .wrapping_add(*word);
        e = d;
        d = c;
        c = b.rotate_left(30);
        b = a;
        a = temp;
    }

    h[0] = h[0].wrapping_add(a);
    h[1] = h[1].wrapping_add(b);
    h[2] = h[2].wrapping_add(c);
    h[3] = h[3].wrapping_add(d);
    h[4] = h[4].wrapping_add(e);
}

fn sha256_block(h: &mut [u32; 8], chunk: &[u8]) {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut w = [0u32; 16];
    for (word, bytes) in w.iter_mut().zip(chunk.chunks_exact(4)) {
        *word = u32::from_be_bytes(bytes.try_into().unwrap());
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;

    // Expand rounds with constant schedule indices. The 16-word ring keeps the
    // schedule in registers where possible; rotating arguments avoids moving
    // all eight working words after every round. This is portable to WASM.
    macro_rules! round {
        ($a:ident, $b:ident, $c:ident, $d:ident, $e:ident, $f:ident, $g:ident, $h:ident, $i:expr) => {{
            if $i >= 16 {
                let x = w[($i + 1) & 15];
                let y = w[($i + 14) & 15];
                let s0 = x.rotate_right(7) ^ x.rotate_right(18) ^ (x >> 3);
                let s1 = y.rotate_right(17) ^ y.rotate_right(19) ^ (y >> 10);
                w[$i & 15] = w[$i & 15]
                    .wrapping_add(s0)
                    .wrapping_add(w[($i + 9) & 15])
                    .wrapping_add(s1);
            }
            let s1 = $e.rotate_right(6) ^ $e.rotate_right(11) ^ $e.rotate_right(25);
            let ch = ($e & $f) ^ ((!$e) & $g);
            let t = $h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[$i])
                .wrapping_add(w[$i & 15]);
            let s0 = $a.rotate_right(2) ^ $a.rotate_right(13) ^ $a.rotate_right(22);
            let maj = ($a & $b) ^ ($a & $c) ^ ($b & $c);
            $d = $d.wrapping_add(t);
            $h = t.wrapping_add(s0).wrapping_add(maj);
        }};
    }
    macro_rules! rounds {
        ($base:expr) => {
            round!(a, b, c, d, e, f, g, hh, $base + 0);
            round!(hh, a, b, c, d, e, f, g, $base + 1);
            round!(g, hh, a, b, c, d, e, f, $base + 2);
            round!(f, g, hh, a, b, c, d, e, $base + 3);
            round!(e, f, g, hh, a, b, c, d, $base + 4);
            round!(d, e, f, g, hh, a, b, c, $base + 5);
            round!(c, d, e, f, g, hh, a, b, $base + 6);
            round!(b, c, d, e, f, g, hh, a, $base + 7);
            round!(a, b, c, d, e, f, g, hh, $base + 8);
            round!(hh, a, b, c, d, e, f, g, $base + 9);
            round!(g, hh, a, b, c, d, e, f, $base + 10);
            round!(f, g, hh, a, b, c, d, e, $base + 11);
            round!(e, f, g, hh, a, b, c, d, $base + 12);
            round!(d, e, f, g, hh, a, b, c, $base + 13);
            round!(c, d, e, f, g, hh, a, b, $base + 14);
            round!(b, c, d, e, f, g, hh, a, $base + 15);
        };
    }
    rounds!(0);
    rounds!(16);
    rounds!(32);
    rounds!(48);

    for (state, word) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
        *state = state.wrapping_add(word);
    }
}

fn sha512_block(h: &mut [u64; 8], chunk: &[u8]) {
    const K: [u64; 80] = [
        0x428a2f98d728ae22,
        0x7137449123ef65cd,
        0xb5c0fbcfec4d3b2f,
        0xe9b5dba58189dbbc,
        0x3956c25bf348b538,
        0x59f111f1b605d019,
        0x923f82a4af194f9b,
        0xab1c5ed5da6d8118,
        0xd807aa98a3030242,
        0x12835b0145706fbe,
        0x243185be4ee4b28c,
        0x550c7dc3d5ffb4e2,
        0x72be5d74f27b896f,
        0x80deb1fe3b1696b1,
        0x9bdc06a725c71235,
        0xc19bf174cf692694,
        0xe49b69c19ef14ad2,
        0xefbe4786384f25e3,
        0x0fc19dc68b8cd5b5,
        0x240ca1cc77ac9c65,
        0x2de92c6f592b0275,
        0x4a7484aa6ea6e483,
        0x5cb0a9dcbd41fbd4,
        0x76f988da831153b5,
        0x983e5152ee66dfab,
        0xa831c66d2db43210,
        0xb00327c898fb213f,
        0xbf597fc7beef0ee4,
        0xc6e00bf33da88fc2,
        0xd5a79147930aa725,
        0x06ca6351e003826f,
        0x142929670a0e6e70,
        0x27b70a8546d22ffc,
        0x2e1b21385c26c926,
        0x4d2c6dfc5ac42aed,
        0x53380d139d95b3df,
        0x650a73548baf63de,
        0x766a0abb3c77b2a8,
        0x81c2c92e47edaee6,
        0x92722c851482353b,
        0xa2bfe8a14cf10364,
        0xa81a664bbc423001,
        0xc24b8b70d0f89791,
        0xc76c51a30654be30,
        0xd192e819d6ef5218,
        0xd69906245565a910,
        0xf40e35855771202a,
        0x106aa07032bbd1b8,
        0x19a4c116b8d2d0c8,
        0x1e376c085141ab53,
        0x2748774cdf8eeb99,
        0x34b0bcb5e19b48a8,
        0x391c0cb3c5c95a63,
        0x4ed8aa4ae3418acb,
        0x5b9cca4f7763e373,
        0x682e6ff3d6b2b8a3,
        0x748f82ee5defb2fc,
        0x78a5636f43172f60,
        0x84c87814a1f0ab72,
        0x8cc702081a6439ec,
        0x90befffa23631e28,
        0xa4506cebde82bde9,
        0xbef9a3f7b2c67915,
        0xc67178f2e372532b,
        0xca273eceea26619c,
        0xd186b8c721c0c207,
        0xeada7dd6cde0eb1e,
        0xf57d4f7fee6ed178,
        0x06f067aa72176fba,
        0x0a637dc5a2c898a6,
        0x113f9804bef90dae,
        0x1b710b35131c471b,
        0x28db77f523047d84,
        0x32caab7b40c72493,
        0x3c9ebe0a15c9bebc,
        0x431d67c49c100d4c,
        0x4cc5d4becb3e42b6,
        0x597f299cfc657e2a,
        0x5fcb6fab3ad6faec,
        0x6c44198c4a475817,
    ];
    let mut w = [0u64; 80];
    for i in 0..16 {
        w[i] = u64::from_be_bytes(chunk[i * 8..i * 8 + 8].try_into().unwrap());
    }
    for i in 16..80 {
        let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
        let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let mut a = h[0];
    let mut b = h[1];
    let mut c = h[2];
    let mut d = h[3];
    let mut e = h[4];
    let mut f = h[5];
    let mut g = h[6];
    let mut hh = h[7];

    for i in 0..80 {
        let s1 = e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = hh
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        hh = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    h[0] = h[0].wrapping_add(a);
    h[1] = h[1].wrapping_add(b);
    h[2] = h[2].wrapping_add(c);
    h[3] = h[3].wrapping_add(d);
    h[4] = h[4].wrapping_add(e);
    h[5] = h[5].wrapping_add(f);
    h[6] = h[6].wrapping_add(g);
    h[7] = h[7].wrapping_add(hh);
}

fn sm3_block(state: &mut [u32; 8], chunk: &[u8]) {
    let p0 = |x: u32| x ^ x.rotate_left(9) ^ x.rotate_left(17);
    let p1 = |x: u32| x ^ x.rotate_left(15) ^ x.rotate_left(23);

    let mut w = [0u32; 68];
    for i in 0..16 {
        w[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap());
    }
    for i in 16..68 {
        w[i] = p1(w[i - 16] ^ w[i - 9] ^ w[i - 3].rotate_left(15))
            ^ w[i - 13].rotate_left(7)
            ^ w[i - 6];
    }
    let mut a = state[0];
    let mut b = state[1];
    let mut c = state[2];
    let mut d = state[3];
    let mut e = state[4];
    let mut f = state[5];
    let mut g = state[6];
    let mut h = state[7];
    for i in 0..64 {
        let a12 = a.rotate_left(12);
        let tj = if i < 16 {
            0x79cc_4519u32
        } else {
            0x7a87_9d8au32
        };
        let ss1 = a12
            .wrapping_add(e)
            .wrapping_add(tj.rotate_left((i % 32) as u32))
            .rotate_left(7);
        let ff = if i < 16 {
            a ^ b ^ c
        } else {
            (a & b) | (a & c) | (b & c)
        };
        let gg = if i < 16 {
            e ^ f ^ g
        } else {
            (e & f) | ((!e) & g)
        };
        let tt1 = ff
            .wrapping_add(d)
            .wrapping_add(ss1 ^ a12)
            .wrapping_add(w[i] ^ w[i + 4]);
        let tt2 = gg.wrapping_add(h).wrapping_add(ss1).wrapping_add(w[i]);
        d = c;
        c = b.rotate_left(9);
        b = a;
        a = tt1;
        h = g;
        g = f.rotate_left(19);
        f = e;
        e = p0(tt2);
    }
    state[0] ^= a;
    state[1] ^= b;
    state[2] ^= c;
    state[3] ^= d;
    state[4] ^= e;
    state[5] ^= f;
    state[6] ^= g;
    state[7] ^= h;
}

fn blake2b_block(h: &mut [u64; 8], block: &[u8], end: u64, last: bool) {
    const SIGMA: [[usize; 16]; 12] = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
        [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
        [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
        [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
        [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
        [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
        [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
        [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
        [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    ];
    let mut v = [0u64; 16];
    v[..8].copy_from_slice(h);
    v[8..16].copy_from_slice(&SHA512);
    v[12] ^= end;
    if last {
        v[14] = !v[14];
    }
    let mut m = [0u64; 16];
    for i in 0..16 {
        m[i] = u64::from_le_bytes(block[i * 8..i * 8 + 8].try_into().unwrap());
    }
    let g = |v: &mut [u64; 16], a: usize, b: usize, c: usize, d: usize, x: u64, y: u64| {
        v[a] = v[a].wrapping_add(v[b]).wrapping_add(x);
        v[d] = (v[d] ^ v[a]).rotate_right(32);
        v[c] = v[c].wrapping_add(v[d]);
        v[b] = (v[b] ^ v[c]).rotate_right(24);
        v[a] = v[a].wrapping_add(v[b]).wrapping_add(y);
        v[d] = (v[d] ^ v[a]).rotate_right(16);
        v[c] = v[c].wrapping_add(v[d]);
        v[b] = (v[b] ^ v[c]).rotate_right(63);
    };
    for s in &SIGMA {
        g(&mut v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
        g(&mut v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
        g(&mut v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
        g(&mut v, 3, 7, 11, 15, m[s[6]], m[s[7]]);
        g(&mut v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
        g(&mut v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
        g(&mut v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
        g(&mut v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for i in 0..8 {
        h[i] ^= v[i] ^ v[i + 8];
    }
}

fn sha3_block(st: &mut [u64; 25], block: &[u8]) {
    const RC: [u64; 24] = [
        0x0000000000000001,
        0x0000000000008082,
        0x800000000000808a,
        0x8000000080008000,
        0x000000000000808b,
        0x0000000080000001,
        0x8000000080008081,
        0x8000000000008009,
        0x000000000000008a,
        0x0000000000000088,
        0x0000000080008009,
        0x000000008000000a,
        0x000000008000808b,
        0x800000000000008b,
        0x8000000000008089,
        0x8000000000008003,
        0x8000000000008002,
        0x8000000000000080,
        0x000000000000800a,
        0x800000008000000a,
        0x8000000080008081,
        0x8000000000008080,
        0x0000000080000001,
        0x8000000080008008,
    ];
    const ROTC: [u32; 24] = [
        1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
    ];
    const PILN: [usize; 24] = [
        10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
    ];
    for (i, w) in block.as_chunks::<8>().0.iter().enumerate() {
        st[i] ^= u64::from_le_bytes(*w);
    }
    for &rc in &RC {
        let mut bc = [0u64; 5];
        for i in 0..5 {
            bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
        }
        for i in 0..5 {
            let t = bc[(i + 4) % 5] ^ bc[(i + 1) % 5].rotate_left(1);
            for j in (0..25).step_by(5) {
                st[j + i] ^= t;
            }
        }
        let mut t = st[1];
        for i in 0..24 {
            let j = PILN[i];
            let tmp = st[j];
            st[j] = t.rotate_left(ROTC[i]);
            t = tmp;
        }
        for j in (0..25).step_by(5) {
            let row = [st[j], st[j + 1], st[j + 2], st[j + 3], st[j + 4]];
            for i in 0..5 {
                st[j + i] ^= (!row[(i + 1) % 5]) & row[(i + 2) % 5];
            }
        }
        st[0] ^= rc;
    }
}
