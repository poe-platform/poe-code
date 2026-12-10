use safe_bash_checksum_engine::Aes;
// ISO 32000-2 algorithms 2.A/2.B: validate the password, then unwrap the file key.
use super::Value;
#[path = "pdf_password.rs"]
mod pdf_password;
use crate::commands::archive::{sha256_bytes, sha384_bytes, sha512_bytes};

pub(super) fn decrypt(key: &[u8], data: &mut Vec<u8>) {
    if data.len() < 16 {
        data.clear();
        return;
    }
    let mut iv = data[..16].try_into().unwrap();
    let end = data.len().next_multiple_of(16);
    data.resize(end, 0);
    data.copy_within(16..end, 0);
    data.truncate(end - 16);
    Aes::new(key).unwrap().decrypt_cbc(data, &mut iv);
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
        let mut last = k[16..32].try_into().unwrap();
        Aes::new(&k[..16]).unwrap().encrypt_cbc(&mut blocks, &mut last);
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
pub(super) fn file_key(dict: &Value<'_>, password: &[u8], r: usize) -> Option<(Vec<u8>, bool, bool, Vec<u8>)> {
    let string = |name: &[u8]| match dict.get(name)? {
        Value::String { bytes, .. } => Some(bytes.as_slice()),
        _ => None,
    };
    let raw = &password[..password.len().min(127)];
    let u = string(b"U")?.get(..48)?;
    let o = string(b"O")?.get(..48)?;
    let authenticate = |pw: &[u8]| {
        let user = hash(pw, &u[32..40], &[], r) == u[..32];
        let owner = (!pw.is_empty() || user) && hash(pw, &o[32..40], u, r) == o[..32];
        let (stored, salt, wrapped) = if user { (u, &[][..], b"UE") }
            else if owner { (o, u, b"OE") } else { return None; };
        let mut file = string(wrapped)?.get(..32)?.to_vec();
        Aes::new(&hash(pw, &stored[40..48], salt, r)).unwrap().decrypt_cbc(&mut file, &mut [0; 16]);
        Some((file, user, owner, if user { pw.to_vec() } else { Vec::new() }))
    };
    if password.is_ascii() {
        return authenticate(raw);
    }
    if r == 5
        && let Some(key) = authenticate(raw)
    {
        return Some(key);
    }
    let Ok(text) = std::str::from_utf8(password) else { return authenticate(raw); };
    let prepared = pdf_password::prepared(text);
    if r == 5 {
        (prepared != raw).then(|| authenticate(&prepared)).flatten()
    } else {
        authenticate(&prepared).or_else(|| (prepared != raw).then(|| authenticate(raw)).flatten())
    }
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
        Aes::new(&hash(&pw, &salt[8..], user, 6)).unwrap().encrypt_cbc(&mut wrapped, &mut [0; 16]);
        Ok(([validation.as_slice(), &salt].concat(), wrapped))
    };
    let (u, ue) = entry(user, &[])?;
    let (o, oe) = entry(owner, &u)?;
    let mut perms = [0xff; 16];
    perms[..4].copy_from_slice(&permissions.to_le_bytes());
    perms[8..12].copy_from_slice(b"Tadb");
    fill_random(&mut perms[12..])?;
    Aes::new(&key).unwrap().encrypt_cbc(&mut perms, &mut [0; 16]);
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
    key: &[u8],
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
    Aes::new(key).unwrap().encrypt_cbc(&mut out[16..], &mut iv);
    Ok(out)
}
