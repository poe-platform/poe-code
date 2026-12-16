use crate::{Verified, fingerprint, key_hash_input, packet, read_certificate, sign, take_packet};
use safe_bash_checksum_engine::{Aes, Digest, ed25519_pubkey_from_seed, sha1_bytes};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{Zeroize, Zeroizing};

const CURVE: &[u8] = &[18, 10, 0x2b, 6, 1, 4, 1, 0x97, 0x55, 1, 5, 1, 1, 7, 0x40];

pub struct EncryptionKey {
    pub public: [u8; 32],
    pub fingerprint: [u8; 20],
    hash: u8,
    wrap: u8,
    pub expires: Option<u64>,
}

pub(crate) fn read_subkey(body: &[u8], binding: &Verified) -> Option<EncryptionKey> {
    if body.first() != Some(&4) || !binding.flags.is_some_and(|flags| flags & 12 != 0) {
        return None;
    }
    let tail = body.get(5..)?.strip_prefix(CURVE)?;
    let (public, kdf) = tail.split_at_checked(32)?;
    if kdf.len() != 4 || kdf[..2] != [3, 1] || !matches!(kdf[2], 8..=10) || !matches!(kdf[3], 7..=9)
    {
        return None;
    }
    let created = u32::from_be_bytes(body.get(1..5)?.try_into().ok()?);
    if binding.time < created {
        return None;
    }
    Some(EncryptionKey {
        public: public.try_into().ok()?,
        fingerprint: fingerprint(body),
        hash: kdf[2],
        wrap: kdf[3],
        expires: (binding.key_lifetime != 0)
            .then_some(u64::from(created) + u64::from(binding.key_lifetime)),
    })
}

pub fn add_subkey(bytes: &[u8], seed: &[u8; 32], secret: &[u8; 32], time: u32) -> Option<Vec<u8>> {
    let mut rest = bytes;
    let cert = read_certificate(&mut rest)?;
    if !rest.is_empty()
        || cert.encryption.is_some()
        || cert.public != ed25519_pubkey_from_seed(seed)
    {
        return None;
    }
    let primary = take_packet(&mut &*bytes, 6)?;
    let public = PublicKey::from(&StaticSecret::from(*secret));
    let body = [
        &[4],
        &time.to_be_bytes()[..],
        CURVE,
        public.as_bytes(),
        &[3, 1, 8, 7],
    ]
    .concat();
    let mut result = bytes.to_vec();
    packet(&mut result, 14, &body);
    result.extend(sign(0x18, &cert.fingerprint, time, seed, |hash| {
        hash.update(&key_hash_input(primary));
        hash.update(&key_hash_input(&body));
    }));
    Some(result)
}

fn kek(key: &EncryptionKey, secret: &[u8; 32], public: &[u8; 32]) -> Option<Zeroizing<Vec<u8>>> {
    let shared = StaticSecret::from(*secret).diffie_hellman(&PublicKey::from(*public));
    if !shared.was_contributory() {
        return None;
    }
    let mut hash = Digest::checksum(
        match key.hash {
            8 => "sha256",
            9 => "sha384",
            10 => "sha512",
            _ => return None,
        },
        512,
    )?;
    hash.update(&[0, 0, 0, 1]);
    hash.update(shared.as_bytes());
    hash.update(&CURVE[1..12]);
    hash.update(&[18, 3, 1, key.hash, key.wrap]);
    hash.update(b"Anonymous Sender    ");
    hash.update(&key.fingerprint);
    let mut result = Zeroizing::new(vec![0; hash.output_size]);
    hash.finish(&mut result);
    result.truncate(match key.wrap {
        7 => 16,
        8 => 24,
        9 => 32,
        _ => return None,
    });
    Some(result)
}

fn wrap(kek: &[u8], input: &[u8], encrypt: bool) -> Option<Vec<u8>> {
    macro_rules! apply {
        ($size:ty) => {{
            let key = <$size>::try_from(kek).ok()?;
            if encrypt {
                key.wrap_vec(input).ok()
            } else {
                key.unwrap_vec(input).ok()
            }
        }};
    }
    match kek.len() {
        16 => apply!(aes_kw::KekAes128),
        24 => apply!(aes_kw::KekAes192),
        32 => apply!(aes_kw::KekAes256),
        _ => None,
    }
}

fn cfb(bytes: &mut [u8], key: &[u8], encrypt: bool) -> Option<()> {
    let aes = Aes::new(key)?;
    let mut feedback = [0; 16];
    for chunk in bytes.chunks_mut(16) {
        let mask = aes.encrypt_block(&feedback);
        for (i, byte) in chunk.iter_mut().enumerate() {
            let input = *byte;
            *byte ^= mask[i];
            feedback[i] = if encrypt { *byte } else { input };
        }
    }
    feedback.zeroize();
    Some(())
}

pub fn encrypt(
    certificates: &[u8],
    payload: &[u8],
    random: &[u8; 80],
    time: u32,
) -> Option<Vec<u8>> {
    let ephemeral: &[u8; 32] = random[..32].try_into().ok()?;
    let session = &random[32..64];
    let public = PublicKey::from(&StaticSecret::from(*ephemeral));
    let mut session_info = Zeroizing::new(vec![9]); // AES-256
    session_info.extend_from_slice(session);
    session_info.extend_from_slice(
        &session
            .iter()
            .map(|b| u16::from(*b))
            .sum::<u16>()
            .to_be_bytes(),
    );
    session_info.extend_from_slice(&[5; 5]);
    let mut rest = certificates;
    let mut out = Vec::new();
    while !rest.is_empty() {
        let cert = read_certificate(&mut rest)?;
        let key = cert.encryption?;
        if cert.revoked
            || cert.expires.is_some_and(|end| end <= u64::from(time))
            || key.expires.is_some_and(|end| end <= u64::from(time))
        {
            return None;
        }
        let wrapped = wrap(&kek(&key, ephemeral, &key.public)?, &session_info, true)?;
        let body = [
            &[3],
            &key.fingerprint[12..],
            &[18, 1, 7, 0x40],
            public.as_bytes(),
            &[wrapped.len() as u8],
            &wrapped,
        ]
        .concat();
        packet(&mut out, 1, &body);
    }
    if out.is_empty() {
        return None;
    }
    let mut plaintext = Zeroizing::new(random[64..].to_vec());
    plaintext.extend_from_slice(&random[78..]);
    let mut literal = Zeroizing::new(vec![b'b', 0]);
    literal.extend_from_slice(&time.to_be_bytes());
    literal.extend_from_slice(payload);
    packet(&mut plaintext, 11, &literal);
    plaintext.extend_from_slice(&[0xd3, 0x14]);
    let mdc = sha1_bytes(&plaintext);
    plaintext.extend_from_slice(&mdc);
    cfb(&mut plaintext, session, true)?;
    let mut body = vec![1];
    body.extend_from_slice(&plaintext);
    packet(&mut out, 18, &body);
    Some(out)
}

// GnuPG streams packets with partial lengths. Coalesce only bytes already present
// in the bounded input, and reject an unfinished final chunk.
pub(crate) fn message_packet(rest: &mut &[u8]) -> Option<(u8, Vec<u8>)> {
    let (&ctb, mut tail) = rest.split_first()?;
    if ctb & 0x80 == 0 {
        return None;
    }
    if ctb & 0x40 == 0 {
        let tag = ctb >> 2 & 15;
        if ctb & 3 == 3 {
            *rest = &[];
            return Some((tag, tail.to_vec()));
        }
        let body = take_packet(rest, tag)?.to_vec();
        return Some((tag, body));
    }
    let mut body = Vec::new();
    loop {
        let (&length, next) = tail.split_first()?;
        tail = next;
        let (length, partial) = match length {
            0..=191 => (usize::from(length), false),
            192..=223 => {
                let (&second, next) = tail.split_first()?;
                tail = next;
                (
                    ((usize::from(length) - 192) << 8) + usize::from(second) + 192,
                    false,
                )
            }
            224..=254 => (1usize.checked_shl(u32::from(length & 31))?, true),
            255 => {
                let (n, next) = tail.split_at_checked(4)?;
                tail = next;
                (u32::from_be_bytes(n.try_into().ok()?) as usize, false)
            }
        };
        let (chunk, next) = tail.split_at_checked(length)?;
        body.extend_from_slice(chunk);
        tail = next;
        if !partial {
            *rest = tail;
            return Some((ctb & 63, body));
        }
    }
}

fn literal(mut data: &[u8], limit: usize, depth: usize) -> Option<Vec<u8>> {
    let (tag, body) = message_packet(&mut data)?;
    let body = Zeroizing::new(body);
    if !data.is_empty() {
        return None;
    }
    if tag == 8 && depth < 4 {
        let (&algorithm, data) = body.split_first()?;
        let inflated = Zeroizing::new(match algorithm {
            0 if data.len() <= limit.saturating_add(512) => data.to_vec(),
            1 => {
                miniz_oxide::inflate::decompress_to_vec_with_limit(data, limit.saturating_add(512))
                    .ok()?
            }
            2 => miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(
                data,
                limit.saturating_add(512),
            )
            .ok()?,
            _ => return None,
        });
        return literal(&inflated, limit, depth + 1);
    }
    if tag != 11 || !matches!(body.first()?, b'b' | b't' | b'u') {
        return None;
    }
    let payload = body.get(6 + usize::from(*body.get(1)?)..)?;
    (payload.len() <= limit).then(|| payload.to_vec())
}

// GnuPG's v1 AEAD packet (tag 20) uses OCB, including a final authentication
// tag over the total plaintext length. Never expose individually decrypted chunks.
fn decrypt_ocb(body: &[u8], session: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    use ocb3::{AeadInPlace, KeyInit, Ocb3, consts::U15};
    if body.len() < 35 || body[0] != 1 || body[2] != 2 {
        return None;
    }
    let key_length = match body[1] {
        7 => 16,
        8 => 24,
        9 => 32,
        _ => return None,
    };
    if session.len() != key_length {
        return None;
    }
    let chunk_size = 1usize.checked_shl(u32::from(body[3]) + 6)?;
    let nonce: [u8; 15] = body[4..19].try_into().ok()?;
    let mut input = &body[19..];
    let mut plaintext = Zeroizing::new(Vec::new());
    let mut index = 0u64;
    let mut decrypt = |data: &mut [u8], tag: &[u8], final_chunk: bool| -> Option<()> {
        let mut iv = nonce;
        for (byte, count) in iv[7..].iter_mut().zip(index.to_be_bytes()) {
            *byte ^= count;
        }
        let mut ad = [vec![0xd4], body[..4].to_vec(), index.to_be_bytes().to_vec()].concat();
        if final_chunk {
            ad.extend_from_slice(&(plaintext.len() as u64).to_be_bytes());
        }
        macro_rules! apply {
            ($aes:ty) => {
                Ocb3::<$aes, U15>::new_from_slice(session)
                    .ok()?
                    .decrypt_in_place_detached((&iv).into(), &ad, data, tag.into())
                    .ok()?
            };
        }
        match session.len() {
            16 => apply!(aes::Aes128),
            24 => apply!(aes::Aes192),
            32 => apply!(aes::Aes256),
            _ => return None,
        }
        if !final_chunk {
            plaintext.extend_from_slice(data);
            index += 1;
        }
        Some(())
    };
    while input.len() > 16 {
        let length = chunk_size.min(input.len().checked_sub(32)?);
        let mut chunk = Zeroizing::new(input[..length].to_vec());
        decrypt(&mut chunk, &input[length..length + 16], false)?;
        input = &input[length + 16..];
    }
    if input.len() != 16 {
        return None;
    }
    decrypt(&mut [], input, true)?;
    Some(plaintext)
}

pub fn decrypt(
    cert_bytes: &[u8],
    secret: &[u8; 32],
    mut input: &[u8],
    limit: usize,
) -> Option<Vec<u8>> {
    let cert = read_certificate(&mut &*cert_bytes)?;
    let key = cert.encryption?;
    if PublicKey::from(&StaticSecret::from(*secret)).as_bytes() != &key.public {
        return None;
    }
    let mut session = None;
    while !input.is_empty() {
        let (tag, body) = message_packet(&mut input)?;
        if tag == 1 {
            if body.len() < 46
                || body[0] != 3
                || (body[1..9] != key.fingerprint[12..] && body[1..9] != [0; 8])
            {
                continue;
            }
            if body[9..13] != [18, 1, 7, 0x40] {
                return None;
            }
            let public = body[13..45].try_into().ok()?;
            if usize::from(body[45]) != body.len() - 46 {
                return None;
            }
            let unwrapped = Zeroizing::new(wrap(&kek(&key, secret, public)?, &body[46..], false)?);
            let padding = usize::from(*unwrapped.last()?);
            if padding == 0
                || padding > 8
                || unwrapped.len() < padding
                || !unwrapped[unwrapped.len() - padding..]
                    .iter()
                    .all(|b| usize::from(*b) == padding)
            {
                return None;
            }
            let raw = &unwrapped[..unwrapped.len() - padding];
            let length = match raw.first()? {
                7 => 16,
                8 => 24,
                9 => 32,
                _ => return None,
            };
            if raw.len() != length + 3 {
                return None;
            }
            let bytes = &raw[1..1 + length];
            let checksum = bytes.iter().map(|b| u16::from(*b)).sum::<u16>();
            if raw[1 + length..] != checksum.to_be_bytes() {
                return None;
            }
            session = Some(Zeroizing::new(bytes.to_vec()));
        } else if tag == 20 {
            if !input.is_empty() {
                return None;
            }
            return literal(&decrypt_ocb(&body, &session?)?, limit, 0);
        } else if tag == 18 {
            if !input.is_empty() || body.first() != Some(&1) {
                return None;
            }
            let mut plaintext = Zeroizing::new(body.get(1..)?.to_vec());
            cfb(&mut plaintext, &session?, false)?;
            if plaintext.len() < 40 || plaintext[14..16] != plaintext[16..18] {
                return None;
            }
            let end = plaintext.len() - 20;
            if plaintext[end - 2..end] != [0xd3, 0x14] {
                return None;
            }
            let digest = sha1_bytes(&plaintext[..end]);
            if digest
                .iter()
                .zip(&plaintext[end..])
                .fold(0, |diff, (a, b)| diff | (a ^ b))
                != 0
            {
                return None;
            }
            return literal(&plaintext[18..end - 2], limit, 0);
        } else {
            return None;
        }
    }
    None
}
