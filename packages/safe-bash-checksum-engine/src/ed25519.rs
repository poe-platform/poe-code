use crate::{Digest, SHA512, State, sha512_bytes};

const ED25519_P: [u64; 4] = [
    0xffffffffffffffedu64,
    0xffffffffffffffffu64,
    0xffffffffffffffffu64,
    0x7fffffffffffffffu64,
];
const ED25519_P_MINUS_2: [u64; 4] = [
    0xffffffffffffffebu64,
    0xffffffffffffffffu64,
    0xffffffffffffffffu64,
    0x7fffffffffffffffu64,
];
const ED25519_P_MINUS_5_DIV_8: [u64; 4] = [
    0xfffffffffffffffdu64,
    0xffffffffffffffffu64,
    0xffffffffffffffffu64,
    0x0fffffffffffffffu64,
];
const ED25519_L: [u64; 4] = [
    0x5812631a5cf5d3edu64,
    0x14def9dea2f79cd6u64,
    0x0000000000000000u64,
    0x1000000000000000u64,
];
const ED25519_D: [u64; 4] = [
    0x75eb4dca135978a3u64,
    0x00700a4d4141d8abu64,
    0x8cc740797779e898u64,
    0x52036cee2b6ffe73u64,
];
const ED25519_I: [u64; 4] = [
    0xc4ee1b274a0ea0b0u64,
    0x2f431806ad2fe478u64,
    0x2b4d00993dfbd7a7u64,
    0x2b8324804fc1df0bu64,
];
const ED25519_BX: [u64; 4] = [
    0xc9562d608f25d51au64,
    0x692cc7609525a7b2u64,
    0xc0a4e231fdd6dc5cu64,
    0x216936d3cd6e53feu64,
];
const ED25519_BY: [u64; 4] = [
    0x6666666666666658u64,
    0x6666666666666666u64,
    0x6666666666666666u64,
    0x6666666666666666u64,
];
const ED25519_BT: [u64; 4] = [
    0x6dde8ab3a5b7dda3u64,
    0x20f09f80775152f5u64,
    0x66ea4e8e64abe37du64,
    0x67875f0fd78b7665u64,
];

fn u256_ge(a: [u64; 4], b: [u64; 4]) -> bool {
    for i in (0..4).rev() {
        if a[i] != b[i] {
            return a[i] > b[i];
        }
    }
    true
}

fn u256_add_raw(a: [u64; 4], b: [u64; 4]) -> [u64; 4] {
    let mut out = [0u64; 4];
    let mut carry = 0u128;
    for i in 0..4 {
        let s = (a[i] as u128) + (b[i] as u128) + carry;
        out[i] = s as u64;
        carry = s >> 64;
    }
    out
}

fn u256_sub_raw(a: [u64; 4], b: [u64; 4]) -> [u64; 4] {
    let mut out = [0u64; 4];
    let mut borrow = 0i128;
    for i in 0..4 {
        let d = (a[i] as i128) - (b[i] as i128) - borrow;
        if d < 0 {
            out[i] = (d + (1i128 << 64)) as u64;
            borrow = 1;
        } else {
            out[i] = d as u64;
            borrow = 0;
        }
    }
    out
}

fn u256_add_mod(a: [u64; 4], b: [u64; 4], m: [u64; 4]) -> [u64; 4] {
    let s = u256_add_raw(a, b);
    if u256_ge(s, m) { u256_sub_raw(s, m) } else { s }
}

fn u256_sub_mod(a: [u64; 4], b: [u64; 4], m: [u64; 4]) -> [u64; 4] {
    if u256_ge(a, b) {
        u256_sub_raw(a, b)
    } else {
        u256_sub_raw(u256_add_raw(a, m), b)
    }
}

fn u256_bit_len(a: [u64; 4]) -> usize {
    for i in (0..4).rev() {
        if a[i] != 0 {
            return i * 64 + (64 - a[i].leading_zeros() as usize);
        }
    }
    0
}

fn u256_mul_mod(mut a: [u64; 4], b: [u64; 4], m: [u64; 4]) -> [u64; 4] {
    if m == ED25519_P {
        let mut c = [0u64; 8];
        for i in 0..4 {
            let mut carry = 0u128;
            for j in 0..4 {
                let prod = (a[i] as u128) * (b[j] as u128) + (c[i + j] as u128) + carry;
                c[i + j] = prod as u64;
                carry = prod >> 64;
            }
            c[i + 4] = carry as u64;
        }
        let l0 = [c[0], c[1], c[2], c[3] & 0x7fffffffffffffff];
        let h0 = [
            (c[3] >> 63) | (c[4] << 1),
            (c[4] >> 63) | (c[5] << 1),
            (c[5] >> 63) | (c[6] << 1),
            (c[6] >> 63) | (c[7] << 1),
        ];
        let mut d = [0u64; 5];
        let mut carry = 0u128;
        for i in 0..4 {
            let v = (l0[i] as u128) + 19u128 * (h0[i] as u128) + carry;
            d[i] = v as u64;
            carry = v >> 64;
        }
        d[4] = carry as u64;
        let l1 = [d[0], d[1], d[2], d[3] & 0x7fffffffffffffff];
        let h1 = ((d[3] >> 63) | (d[4] << 1)) as u128;
        let mut res = [0u64; 4];
        let mut c2 = 19u128 * h1;
        for i in 0..4 {
            let v = (l1[i] as u128) + c2;
            res[i] = v as u64;
            c2 = v >> 64;
        }
        if u256_ge(res, ED25519_P) {
            res = u256_sub_raw(res, ED25519_P);
        }
        return res;
    }
    let mut res = [0u64; 4];
    let bits = u256_bit_len(b);
    for i in 0..bits {
        if ((b[i / 64] >> (i % 64)) & 1) == 1 {
            res = u256_add_mod(res, a, m);
        }
        a = u256_add_mod(a, a, m);
    }
    res
}

fn u256_pow_mod(mut base: [u64; 4], exp: [u64; 4], m: [u64; 4]) -> [u64; 4] {
    let mut res = [1u64, 0, 0, 0];
    let bits = u256_bit_len(exp);
    for i in 0..bits {
        if ((exp[i / 64] >> (i % 64)) & 1) == 1 {
            res = u256_mul_mod(res, base, m);
        }
        base = u256_mul_mod(base, base, m);
    }
    res
}

fn ed_bytes_le_mod(bytes: &[u8], m: [u64; 4]) -> [u64; 4] {
    let mut rem = [0u64; 4];
    for i in (0..(bytes.len() * 8)).rev() {
        rem = u256_add_mod(rem, rem, m);
        if ((bytes[i / 8] >> (i % 8)) & 1) == 1 {
            rem = u256_add_mod(rem, [1, 0, 0, 0], m);
        }
    }
    rem
}

fn ed_num_to_32le(v: [u64; 4]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..(i + 1) * 8].copy_from_slice(&v[i].to_le_bytes());
    }
    out
}

type EdPt = ([u64; 4], [u64; 4], [u64; 4], [u64; 4]);

fn ed_pt_add(p: EdPt, q: EdPt) -> EdPt {
    let (x1, y1, z1, t1) = p;
    let (x2, y2, z2, t2) = q;
    let a = u256_mul_mod(
        u256_sub_mod(y1, x1, ED25519_P),
        u256_sub_mod(y2, x2, ED25519_P),
        ED25519_P,
    );
    let b = u256_mul_mod(
        u256_add_mod(y1, x1, ED25519_P),
        u256_add_mod(y2, x2, ED25519_P),
        ED25519_P,
    );
    let two_d = u256_add_mod(ED25519_D, ED25519_D, ED25519_P);
    let c = u256_mul_mod(u256_mul_mod(t1, two_d, ED25519_P), t2, ED25519_P);
    let z1_2 = u256_add_mod(z1, z1, ED25519_P);
    let d = u256_mul_mod(z1_2, z2, ED25519_P);
    let e = u256_sub_mod(b, a, ED25519_P);
    let f = u256_sub_mod(d, c, ED25519_P);
    let g = u256_add_mod(d, c, ED25519_P);
    let h = u256_add_mod(b, a, ED25519_P);
    (
        u256_mul_mod(e, f, ED25519_P),
        u256_mul_mod(g, h, ED25519_P),
        u256_mul_mod(f, g, ED25519_P),
        u256_mul_mod(e, h, ED25519_P),
    )
}

fn ed_pt_mul(mut t: EdPt, n: [u64; 4]) -> EdPt {
    let mut r: EdPt = ([0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0]);
    let bits = u256_bit_len(n);
    for i in 0..bits {
        if ((n[i / 64] >> (i % 64)) & 1) == 1 {
            r = ed_pt_add(r, t);
        }
        t = ed_pt_add(t, t);
    }
    r
}

fn ed_encode_pt(p: EdPt) -> [u8; 32] {
    let z_inv = u256_pow_mod(p.2, ED25519_P_MINUS_2, ED25519_P);
    let x = u256_mul_mod(p.0, z_inv, ED25519_P);
    let y = u256_mul_mod(p.1, z_inv, ED25519_P);
    let mut out = ed_num_to_32le(y);
    out[31] |= ((x[0] & 1) as u8) << 7;
    out
}

fn ed_decode_pt(b: &[u8]) -> Option<EdPt> {
    if b.len() != 32 {
        return None;
    }
    let mut y_bytes = [0u8; 32];
    y_bytes.copy_from_slice(b);
    let sign = (y_bytes[31] >> 7) & 1;
    y_bytes[31] &= 0x7f;
    let mut y = [0u64; 4];
    for i in 0..4 {
        y[i] = u64::from_le_bytes(y_bytes[i * 8..(i + 1) * 8].try_into().unwrap());
    }
    if u256_ge(y, ED25519_P) {
        return None;
    }
    let y2 = u256_mul_mod(y, y, ED25519_P);
    let u = u256_sub_mod(y2, [1, 0, 0, 0], ED25519_P);
    let v = u256_add_mod(
        u256_mul_mod(ED25519_D, y2, ED25519_P),
        [1, 0, 0, 0],
        ED25519_P,
    );
    let v3 = u256_mul_mod(u256_mul_mod(v, v, ED25519_P), v, ED25519_P);
    let v7 = u256_mul_mod(u256_mul_mod(v3, v3, ED25519_P), v, ED25519_P);
    let uv7 = u256_mul_mod(u, v7, ED25519_P);
    let mut x = u256_mul_mod(
        u256_mul_mod(u, v3, ED25519_P),
        u256_pow_mod(uv7, ED25519_P_MINUS_5_DIV_8, ED25519_P),
        ED25519_P,
    );
    let vx2 = u256_mul_mod(v, u256_mul_mod(x, x, ED25519_P), ED25519_P);
    let neg_u = u256_sub_mod([0, 0, 0, 0], u, ED25519_P);
    if vx2 == neg_u {
        x = u256_mul_mod(x, ED25519_I, ED25519_P);
    }
    let vx2_check = u256_mul_mod(v, u256_mul_mod(x, x, ED25519_P), ED25519_P);
    if vx2_check != u {
        return None;
    }
    if x == [0, 0, 0, 0] && sign == 1 {
        return None;
    }
    if ((x[0] & 1) as u8) != sign {
        x = u256_sub_mod(ED25519_P, x, ED25519_P);
    }
    Some((x, y, [1, 0, 0, 0], u256_mul_mod(x, y, ED25519_P)))
}

pub fn ed25519_pubkey_from_seed(seed: &[u8; 32]) -> [u8; 32] {
    let h = sha512_bytes(seed);
    let mut s_bytes = [0u8; 32];
    s_bytes.copy_from_slice(&h[0..32]);
    s_bytes[0] &= 248;
    s_bytes[31] &= 127;
    s_bytes[31] |= 64;
    let a = ed_bytes_le_mod(&s_bytes, ED25519_P);
    let b_pt: EdPt = (ED25519_BX, ED25519_BY, [1, 0, 0, 0], ED25519_BT);
    ed_encode_pt(ed_pt_mul(b_pt, a))
}

pub fn ed25519_sign(msg: &[u8], seed: &[u8; 32]) -> [u8; 64] {
    let mut signer = Signer::new(seed);
    signer.hash.update(msg);
    signer.start_challenge();
    signer.hash.update(msg);
    signer.finish()
}

pub(crate) struct Signer {
    scalar: [u64; 4],
    nonce: [u64; 4],
    public_key: [u8; 32],
    commitment: [u8; 32],
    pub(crate) hash: Digest,
}

impl Signer {
    pub(crate) fn new(seed: &[u8; 32]) -> Self {
        let h = sha512_bytes(seed);
        let mut s_bytes = [0u8; 32];
        s_bytes.copy_from_slice(&h[..32]);
        s_bytes[0] &= 248;
        s_bytes[31] &= 127;
        s_bytes[31] |= 64;
        let b_pt: EdPt = (ED25519_BX, ED25519_BY, [1, 0, 0, 0], ED25519_BT);
        let public_key = ed_encode_pt(ed_pt_mul(b_pt, ed_bytes_le_mod(&s_bytes, ED25519_P)));
        let mut hash = Digest::new(State::Sha512(SHA512), 64);
        hash.update(&h[32..]);
        Self {
            scalar: ed_bytes_le_mod(&s_bytes, ED25519_L),
            nonce: [0; 4],
            public_key,
            commitment: [0; 32],
            hash,
        }
    }

    pub(crate) fn start_challenge(&mut self) {
        // Ed25519 hashes the message twice: first for the deterministic nonce,
        // then for the challenge. The caller replays bytes without retaining them.
        let mut hash = [0; 64];
        self.hash.clone().finish(&mut hash);
        self.nonce = ed_bytes_le_mod(&hash, ED25519_L);
        let b_pt: EdPt = (ED25519_BX, ED25519_BY, [1, 0, 0, 0], ED25519_BT);
        self.commitment = ed_encode_pt(ed_pt_mul(b_pt, self.nonce));
        self.hash = Digest::new(State::Sha512(SHA512), 64);
        self.hash.update(&self.commitment);
        self.hash.update(&self.public_key);
    }

    pub(crate) fn finish(&self) -> [u8; 64] {
        let mut hash = [0; 64];
        self.hash.clone().finish(&mut hash);
        let challenge = ed_bytes_le_mod(&hash, ED25519_L);
        let scalar = u256_add_mod(self.nonce, u256_mul_mod(challenge, self.scalar, ED25519_L), ED25519_L);
        let mut signature = [0; 64];
        signature[..32].copy_from_slice(&self.commitment);
        signature[32..].copy_from_slice(&ed_num_to_32le(scalar));
        signature
    }
}

impl Drop for Signer {
    fn drop(&mut self) {
        for value in self.scalar.iter_mut().chain(self.nonce.iter_mut()) {
            unsafe { std::ptr::write_volatile(value, 0) };
        }
    }
}

pub fn ed25519_verify(sig: &[u8], msg: &[u8], pub_key: &[u8]) -> bool {
    let Some(mut verifier) = Verifier::new(sig, pub_key) else {
        return false;
    };
    verifier.hash.update(msg);
    verifier.finish()
}

pub(crate) struct Verifier {
    r_pt: EdPt,
    a_pt: EdPt,
    scalar: [u64; 4],
    pub(crate) hash: Digest,
}

impl Verifier {
    pub(crate) fn new(sig: &[u8], pub_key: &[u8]) -> Option<Self> {
        if sig.len() != 64 || pub_key.len() != 32 {
            return None;
        }
        let r_pt = ed_decode_pt(&sig[0..32])?;
        let a_pt = ed_decode_pt(pub_key)?;
        // A low-order public key (in particular the identity) can satisfy the
        // verification equation without knowing any signing secret.
        for point in [a_pt, r_pt] {
            let p = ed_pt_mul(point, [8, 0, 0, 0]);
            if p.0 == [0; 4] && p.1 == p.2 {
                return None;
            }
        }
        let mut scalar = [0u64; 4];
        for (i, limb) in scalar.iter_mut().enumerate() {
            *limb = u64::from_le_bytes(sig[32 + i * 8..40 + i * 8].try_into().unwrap());
        }
        if u256_ge(scalar, ED25519_L) {
            return None;
        }
        let mut hash = Digest::new(State::Sha512(SHA512), 64);
        hash.update(&sig[..32]);
        hash.update(pub_key);
        Some(Self {
            r_pt,
            a_pt,
            scalar,
            hash,
        })
    }

    pub(crate) fn finish(&self) -> bool {
        let mut k_hash = [0; 64];
        self.hash.clone().finish(&mut k_hash);
        let k_l = ed_bytes_le_mod(&k_hash, ED25519_L);
        let b_pt: EdPt = (ED25519_BX, ED25519_BY, [1, 0, 0, 0], ED25519_BT);
        let lhs = ed_encode_pt(ed_pt_mul(b_pt, self.scalar));
        let rhs = ed_encode_pt(ed_pt_add(self.r_pt, ed_pt_mul(self.a_pt, k_l)));
        lhs == rhs
    }
}
