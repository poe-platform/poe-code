// OpenPGP v4 certificates and document signatures.
use safe_bash_checksum_engine::{Digest, ed25519_sign, ed25519_verify};
mod certificate;
pub mod encryption;
mod keys;
pub mod signed_message;
pub use certificate::{Certificate, merge_certificates, read_certificate};
pub use keys::import_secret;

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

const CURVE: &[u8] = &[22, 9, 0x2b, 6, 1, 4, 1, 0xda, 0x47, 0x0f, 1, 1, 7, 0x40];

fn packet(out: &mut Vec<u8>, tag: u8, body: &[u8]) {
    out.push(0xc0 | tag);
    if body.len() < 192 {
        out.push(body.len() as u8);
    } else {
        out.push(255);
        out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    }
    out.extend_from_slice(body);
}

/// Consume one packet of the requested tag, leaving subsequent packets unread.
pub fn take_packet<'a>(rest: &mut &'a [u8], tag: u8) -> Option<&'a [u8]> {
    let (&ctb, tail) = rest.split_first()?;
    let (len, tail) = if ctb == 0xc0 | tag {
        let (&first, tail) = tail.split_first()?;
        match first {
            0..=191 => (first as usize, tail),
            192..=223 => (
                ((first as usize - 192) << 8) + *tail.first()? as usize + 192,
                &tail[1..],
            ),
            255 => (
                u32::from_be_bytes(tail.get(..4)?.try_into().ok()?) as usize,
                &tail[4..],
            ),
            _ => return None,
        }
    } else if ctb & 0xfc == 0x80 | tag << 2 && ctb & 3 != 3 {
        let (len, tail) = tail.split_at_checked(1 << (ctb & 3))?;
        (len.iter().fold(0usize, |n, b| n << 8 | *b as usize), tail)
    } else {
        return None;
    };
    let (body, remaining) = tail.split_at_checked(len)?;
    *rest = remaining;
    Some(body)
}

fn key_body(public: &[u8; 32], time: u32) -> Vec<u8> {
    [&[4], &time.to_be_bytes()[..], CURVE, public].concat()
}

fn key_hash_input(body: &[u8]) -> Vec<u8> {
    [&[0x99], &(body.len() as u16).to_be_bytes()[..], body].concat()
}

fn certification_input(body: &[u8], uid: &[u8]) -> Vec<u8> {
    let mut out = key_hash_input(body);
    out.push(0xb4);
    out.extend_from_slice(&(uid.len() as u32).to_be_bytes());
    out.extend_from_slice(uid);
    out
}

fn header(class: u8, fp: &[u8; 20], time: u32) -> Vec<u8> {
    let mut hashed = vec![5, 2];
    hashed.extend_from_slice(&time.to_be_bytes());
    hashed.extend_from_slice(&[22, 33, 4]);
    hashed.extend_from_slice(fp);
    if class == 0x13 {
        hashed.extend_from_slice(&[2, 27, 3]); // certify and sign
    } else if class == 0x18 {
        hashed.extend_from_slice(&[2, 27, 12]); // encrypt communications and storage
    }
    [
        &[4, class, 22, 8],
        &(hashed.len() as u16).to_be_bytes()[..],
        &hashed,
    ]
    .concat()
}

fn signature_hash(head: &[u8]) -> Option<Digest> {
    let algorithm = match head.get(3)? {
        2 => "sha1",
        11 => "sha224",
        8 => "sha256",
        9 => "sha384",
        10 => "sha512",
        _ => return None,
    };
    Digest::checksum(algorithm, 512)
}

fn digest(input: impl FnOnce(&mut Digest), head: &[u8]) -> Option<Vec<u8>> {
    let mut hash = signature_hash(head)?;
    input(&mut hash);
    hash.update(head);
    hash.update(&[4, 255]);
    hash.update(&(head.len() as u32).to_be_bytes());
    let mut result = vec![0; hash.output_size];
    hash.finish(&mut result);
    Some(result)
}

fn fingerprint(body: &[u8]) -> [u8; 20] {
    let mut hash = Digest::checksum("sha1", 160).unwrap();
    hash.update(&key_hash_input(body));
    let mut output = [0; 20];
    hash.finish(&mut output);
    output
}

fn put_mpi(out: &mut Vec<u8>, bytes: &[u8]) {
    let bytes = &bytes[bytes.iter().take_while(|&&b| b == 0).count()..];
    let bits = bytes.len() * 8 - bytes.first().map_or(0, |b| b.leading_zeros() as usize);
    out.extend_from_slice(&(bits as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}

fn read_mpi(rest: &mut &[u8]) -> Option<[u8; 32]> {
    let (bits, tail) = rest.split_at_checked(2)?;
    let bits = u16::from_be_bytes(bits.try_into().ok()?) as usize;
    let (bytes, tail) = tail.split_at_checked(bits.div_ceil(8))?;
    if bytes.len() > 32
        || bytes.len() * 8 - bytes.first().map_or(0, |b| b.leading_zeros() as usize) != bits
    {
        return None;
    }
    let mut out = [0; 32];
    out[32 - bytes.len()..].copy_from_slice(bytes);
    *rest = tail;
    Some(out)
}

pub fn sign(
    class: u8,
    fp: &[u8; 20],
    time: u32,
    seed: &[u8; 32],
    input: impl FnOnce(&mut Digest),
) -> Vec<u8> {
    let mut body = header(class, fp, time);
    let hash = digest(input, &body).expect("signature header specifies SHA-256");
    let sig = ed25519_sign(&hash, seed);
    body.extend_from_slice(&[0, 10, 9, 16]);
    body.extend_from_slice(&fp[12..]);
    body.extend_from_slice(&hash[..2]);
    put_mpi(&mut body, &sig[..32]);
    put_mpi(&mut body, &sig[32..]);
    let mut packet_bytes = Vec::new();
    packet(&mut packet_bytes, 2, &body);
    packet_bytes
}

pub fn certify(uid: &str, public: &[u8; 32], seed: &[u8; 32], time: u32) -> ([u8; 20], Vec<u8>) {
    let body = key_body(public, time);
    let fp = fingerprint(&body);
    let mut out = Vec::new();
    packet(&mut out, 6, &body);
    packet(&mut out, 13, uid.as_bytes());
    out.extend(sign(0x13, &fp, time, seed, |hash| {
        hash.update(&certification_input(&body, uid.as_bytes()))
    }));
    (fp, out)
}

pub struct Verified {
    pub time: u32,
    pub hash: u8,
    key_lifetime: u32,
    pub(crate) flags: Option<u8>,
    pub(crate) embedded: Vec<Vec<u8>>,
}

fn subpackets(mut bytes: &[u8]) -> Option<Vec<(u8, &[u8])>> {
    let mut result = Vec::new();
    while let Some((&first, tail)) = bytes.split_first() {
        let (len, tail) = match first {
            0..=191 => (usize::from(first), tail),
            192..=254 => (
                ((usize::from(first) - 192) << 8) + usize::from(*tail.first()?) + 192,
                &tail[1..],
            ),
            255 => (
                u32::from_be_bytes(tail.get(..4)?.try_into().ok()?) as usize,
                &tail[4..],
            ),
        };
        let (sub, tail) = tail.split_at_checked(len)?;
        let (&tag, data) = sub.split_first()?;
        result.push((tag, data));
        bytes = tail;
    }
    Some(result)
}

fn verify(
    body: &[u8],
    class: u8,
    fp: &[u8; 20],
    public: &[u8],
    input: impl FnOnce(&mut Digest),
) -> Option<Verified> {
    if body.get(..3)? != [4, class, keys::algorithm(public)] {
        return None;
    }
    let len = usize::from(u16::from_be_bytes(body.get(4..6)?.try_into().ok()?));
    let (head, tail) = body.split_at_checked(6 + len)?;
    let (length, tail) = tail.split_at_checked(2)?;
    let (unhashed, tail) =
        tail.split_at_checked(usize::from(u16::from_be_bytes(length.try_into().ok()?)))?;
    let mut verified = Verified {
        time: 0,
        hash: head[3],
        key_lifetime: 0,
        flags: None,
        embedded: Vec::new(),
    };
    let mut time = None;
    for (hashed, subs) in [(true, &head[6..]), (false, unhashed)] {
        for (tag, data) in subpackets(subs)? {
            match tag & 127 {
                2 if hashed => time = Some(u32::from_be_bytes(data.try_into().ok()?)),
                9 if hashed => verified.key_lifetime = u32::from_be_bytes(data.try_into().ok()?),
                16 => {
                    if data != &fp[12..] {
                        return None;
                    }
                }
                33 => {
                    if data.strip_prefix(&[4])? != fp {
                        return None;
                    }
                }
                27 if hashed => verified.flags = Some(*data.first()?),
                32 => verified.embedded.push(data.to_vec()),
                // These defined subpackets do not change verification authority.
                3 | 4 | 5 | 6 | 7 | 11 | 12 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 28 | 29 | 30
                | 31 | 34
                    if tag < 128 => {}
                _ if tag < 128 => (), // RFC 9580: unknown noncritical subpackets are ignored.
                _ => return None,
            }
        }
    }
    verified.time = time?;
    let hash = digest(input, head)?;
    let signature = tail.strip_prefix(&hash[..2])?;
    keys::verify(public, head[3], &hash, signature)?;
    Some(verified)
}

pub struct SignatureInfo {
    pub key_id: [u8; 8],
    pub fingerprint: Vec<u8>,
    pub time: u32,
    pub class: u8,
    pub algorithm: u8,
    pub hash: u8,
}

// Issuer metadata identifies a candidate key; it never establishes validity.
pub fn signature_info(signature: &[u8]) -> Option<SignatureInfo> {
    let mut rest = signature;
    let body = crate::take_packet(&mut rest, 2)?;
    if !rest.is_empty() || body.first() != Some(&4) || *body.get(1)? > 1 {
        return None;
    }
    let length = usize::from(u16::from_be_bytes(body.get(4..6)?.try_into().ok()?));
    let (head, tail) = body.split_at_checked(6 + length)?;
    let (length, tail) = tail.split_at_checked(2)?;
    let (unhashed, tail) =
        tail.split_at_checked(usize::from(u16::from_be_bytes(length.try_into().ok()?)))?;
    tail.get(..2)?;
    let mut time = 0;
    let mut key_id = [0; 8];
    let mut fingerprint = Vec::new();
    // Hashed issuer metadata takes precedence, but never establishes validity.
    for (hashed, subs) in [(false, unhashed), (true, &head[6..])] {
        for (tag, data) in crate::subpackets(subs)? {
            match tag & 127 {
                2 if hashed => time = u32::from_be_bytes(data.try_into().ok()?),
                16 => key_id.copy_from_slice(<&[u8; 8]>::try_from(data).ok()?),
                33 if data.len() == 21 && data[0] == 4 => fingerprint = data[1..].to_vec(),
                _ => {}
            }
        }
    }
    if !fingerprint.is_empty() {
        key_id.copy_from_slice(&fingerprint[12..]);
    }
    Some(SignatureInfo {
        key_id,
        fingerprint,
        time,
        class: head[1],
        algorithm: head[2],
        hash: head[3],
    })
}

pub fn verify_message(
    mut signature: &[u8],
    fingerprint: &[u8; 20],
    public: &[u8],
    input: impl FnOnce(&mut Digest),
) -> Option<Verified> {
    let body = take_packet(&mut signature, 2)?;
    if !signature.is_empty() {
        return None;
    }
    let class = *body.get(1)?;
    if class > 1 {
        return None;
    }
    verify(body, class, fingerprint, public, input)
}

pub fn sign_imported(
    class: u8,
    fp: &[u8; 20],
    time: u32,
    public: &[u8],
    secret: &[u8],
    entropy: &[u8; 32],
    input: impl FnOnce(&mut Digest),
) -> Option<Vec<u8>> {
    let mut head = header(class, fp, time);
    head[2] = keys::algorithm(public);
    head[3] = keys::signing_hash(public);
    let hash = digest(input, &head)?;
    let sig = keys::sign(public, secret, &hash, entropy)?;
    head.extend_from_slice(&[0, 10, 9, 16]);
    head.extend_from_slice(&fp[12..]);
    head.extend_from_slice(&hash[..2]);
    head.extend_from_slice(&sig);
    let mut out = Vec::new();
    packet(&mut out, 2, &head);
    Some(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn identity_is_not_an_ed25519_signer() {
        let mut public = [0; 32];
        public[0] = 1;
        let mut signature = [0; 64];
        signature[0] = 1;
        assert!(!super::ed25519_verify(&signature, b"unsigned", &public));
    }
}
