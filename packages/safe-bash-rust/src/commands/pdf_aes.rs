// ISO 32000-2 algorithms 2.A/2.B: validate the password, then unwrap the file key.
use super::Value;
#[path = "pdf_password.rs"]
mod pdf_password;
use crate::commands::archive::{
    aes_decrypt_block, aes_encrypt_block, aes_expand_key, sha256_bytes, sha384_bytes, sha512_bytes,
};

fn decrypt_blocks(key: &[u8], mut iv: [u8; 16], bytes: &mut [u8]) {
    let (rounds, n) = aes_expand_key(key);
    for chunk in bytes.as_chunks_mut::<16>().0 {
        let block: [u8; 16] = chunk[..].try_into().unwrap();
        let plain = aes_decrypt_block(&block, &rounds, n);
        for ((out, x), y) in chunk.iter_mut().zip(plain).zip(iv) {
            *out = x ^ y;
        }
        iv = block;
    }
}
pub(super) fn decrypt(key: &[u8], data: &mut Vec<u8>) {
    if data.len() < 16 {
        data.clear();
        return;
    }
    let iv = data[..16].try_into().unwrap();
    let end = data.len() / 16 * 16;
    data.copy_within(16..end, 0);
    data.truncate(end - 16);
    decrypt_blocks(key, iv, data);
    if let Some(&n) = data.last()
        && n <= 16
        && data[data.len() - usize::from(n)..].iter().all(|b| *b == n)
    {
        data.truncate(data.len() - usize::from(n));
    }
}
fn hash(pw: &[u8], salt: &[u8], user: &[u8], r: usize) -> [u8; 32] {
    let initial = sha256_bytes(&[pw, salt, user].concat());
    if r == 5 {
        return initial;
    }
    let mut k = initial.to_vec();
    for i in 1..=288 {
        let combined = [pw, &k, user].concat();
        let mut blocks = combined.repeat(64);
        let last = encrypt_blocks(&k[..16], k[16..32].try_into().unwrap(), &mut blocks);
        k = match blocks[..16].iter().map(|&b| usize::from(b)).sum::<usize>() % 3 {
            0 => sha256_bytes(&blocks).to_vec(),
            1 => sha384_bytes(&blocks).to_vec(),
            _ => sha512_bytes(&blocks).to_vec(),
        };
        if i >= 64 && usize::from(last[15]) + 32 <= i {
            break;
        }
    }
    k[..32].try_into().unwrap()
}
pub(super) fn file_key(dict: &Value<'_>, password: &str, r: usize) -> Option<(Vec<u8>, bool, bool, String)> {
    let string = |name: &[u8]| match dict.get(name)? {
        Value::String { bytes, .. } => Some(bytes.as_slice()),
        _ => None,
    };
    let raw = &password.as_bytes()[..password.len().min(127)];
    let u = string(b"U")?.get(..48)?;
    let o = string(b"O")?.get(..48)?;
    let authenticate = |pw: &[u8]| {
        let user = hash(pw, &u[32..40], &[], r) == u[..32];
        let owner = (!pw.is_empty() || user) && hash(pw, &o[32..40], u, r) == o[..32];
        let (stored, salt, wrapped) = if user { (u, &[][..], b"UE") }
            else if owner { (o, u, b"OE") } else { return None; };
        let mut file = string(wrapped)?.get(..32)?.to_vec();
        decrypt_blocks(&hash(pw, &stored[40..48], salt, r), [0; 16], &mut file);
        Some((file, user, owner, if user { String::from_utf8_lossy(pw).into_owned() } else { String::new() }))
    };
    if password.is_ascii() {
        return authenticate(raw);
    }
    if r == 5
        && let Some(key) = authenticate(raw)
    {
        return Some(key);
    }
    let prepared = pdf_password::prepared(password);
    if r == 5 {
        (prepared != raw).then(|| authenticate(&prepared)).flatten()
    } else {
        authenticate(&prepared).or_else(|| (prepared != raw).then(|| authenticate(raw)).flatten())
    }
}

fn encrypt_blocks(key: &[u8], mut iv: [u8; 16], bytes: &mut [u8]) -> [u8; 16] {
    let (rounds, n) = aes_expand_key(key);
    for block in bytes.as_chunks_mut::<16>().0 {
        for (v, b) in iv.iter_mut().zip(block.iter()) {
            *v ^= *b;
        }
        iv = aes_encrypt_block(&iv, &rounds, n);
        block.copy_from_slice(&iv);
    }
    iv
}

pub(in super::super) fn encryption(
    user: &str,
    owner: &str,
    permissions: i32,
) -> Result<([u8; 32], Value<'static>), String> {
    use crate::vfs::memory::fill_random;
    let mut key = [0; 32];
    fill_random(&mut key)?;
    let entry = |password: &str, user: &[u8]| -> Result<_, String> {
        let mut salt = [0; 16];
        fill_random(&mut salt)?;
        let pw = pdf_password::prepared(password);
        let validation = hash(&pw, &salt[..8], user, 6);
        let mut wrapped = key;
        encrypt_blocks(&hash(&pw, &salt[8..], user, 6), [0; 16], &mut wrapped);
        Ok(([validation.as_slice(), &salt].concat(), wrapped))
    };
    let (u, ue) = entry(user, &[])?;
    let (o, oe) = entry(owner, &u)?;
    let mut perms = [0xff; 16];
    perms[..4].copy_from_slice(&permissions.to_le_bytes());
    perms[8..12].copy_from_slice(b"Tadb");
    fill_random(&mut perms[12..])?;
    encrypt_blocks(&key, [0; 16], &mut perms);
    let word = |s: &'static [u8]| Value::Word(s.into());
    let hex = |bytes| Value::String { bytes, hex: true };
    let cf = Value::Dict(vec![(
        b"StdCF".into(),
        Value::Dict(vec![
            (b"CFM".into(), word(b"/AESV3")),
            (b"AuthEvent".into(), word(b"/DocOpen")),
            (b"Length".into(), word(b"32")),
        ]),
    )]);
    Ok((
        key,
        Value::Dict(vec![
            (b"Filter".into(), word(b"/Standard")),
            (b"V".into(), word(b"5")),
            (b"R".into(), word(b"6")),
            (b"Length".into(), word(b"256")),
            (
                b"P".into(),
                Value::Word(permissions.to_string().into_bytes().into()),
            ),
            (b"EncryptMetadata".into(), word(b"true")),
            (b"U".into(), hex(u)),
            (b"O".into(), hex(o)),
            (b"UE".into(), hex(ue.to_vec())),
            (b"OE".into(), hex(oe.to_vec())),
            (b"Perms".into(), hex(perms.to_vec())),
            (b"CF".into(), cf),
            (b"StmF".into(), word(b"/StdCF")),
            (b"StrF".into(), word(b"/StdCF")),
        ]),
    ))
}

pub(in super::super) fn encrypt(
    key: &[u8; 32],
    data: &[u8],
    limit: usize,
) -> Result<Vec<u8>, String> {
    let padding = 16 - data.len() % 16;
    let size = data
        .len()
        .checked_add(padding + 16)
        .filter(|n| *n <= limit)
        .ok_or("PDF output byte limit exceeded")?;
    let mut iv = [0; 16];
    crate::vfs::memory::fill_random(&mut iv)?;
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&iv);
    out.extend_from_slice(data);
    out.resize(size, padding as u8);
    encrypt_blocks(key, iv, &mut out[16..]);
    Ok(out)
}
