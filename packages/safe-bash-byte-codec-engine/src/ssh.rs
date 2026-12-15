//! OpenSSH Ed25519 binary key records. Text armor belongs to the caller.

fn write_string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&u32::try_from(bytes.len()).expect("SSH string too long").to_be_bytes());
    out.extend_from_slice(bytes);
}

fn read_u32<'a>(input: &mut &'a [u8]) -> Option<&'a [u8; 4]> {
    let (value, rest) = input.split_first_chunk::<4>()?;
    *input = rest;
    Some(value)
}

fn read_string<'a>(input: &mut &'a [u8]) -> Option<&'a [u8]> {
    let length = u32::from_be_bytes(*read_u32(input)?) as usize;
    let (value, rest) = input.split_at_checked(length)?;
    *input = rest;
    Some(value)
}

pub fn public_key_blob(public_key: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(19 + public_key.len());
    write_string(&mut out, b"ssh-ed25519");
    write_string(&mut out, public_key);
    out
}

pub fn parse_public_key_blob(mut input: &[u8]) -> Option<&[u8; 32]> {
    if read_string(&mut input)? != b"ssh-ed25519" {
        return None;
    }
    let public_key = read_string(&mut input)?.try_into().ok()?;
    input.is_empty().then_some(public_key)
}

pub struct PrivateKey<'a> {
    pub seed: &'a [u8; 32],
    pub public_key: &'a [u8; 32],
    pub comment: Option<&'a [u8]>,
}

pub fn parse_private_key_blob(input: &[u8]) -> Option<PrivateKey<'_>> {
    let mut input = input.strip_prefix(b"openssh-key-v1\0")?;
    if read_string(&mut input)? != b"none"
        || read_string(&mut input)? != b"none"
        || !read_string(&mut input)?.is_empty()
        || u32::from_be_bytes(*read_u32(&mut input)?) != 1
    {
        return None;
    }
    let public_key = parse_public_key_blob(read_string(&mut input)?)?;
    let mut private = read_string(&mut input)?;
    if !input.is_empty() || !private.len().is_multiple_of(8) {
        return None;
    }
    if read_u32(&mut private)? != read_u32(&mut private)?
        || read_string(&mut private)? != b"ssh-ed25519"
        || read_string(&mut private)? != public_key
    {
        return None;
    }
    let pair: &[u8; 64] = read_string(&mut private)?.try_into().ok()?;
    if &pair[32..] != public_key {
        return None;
    }
    let seed = pair.first_chunk::<32>()?;
    let comment = Some(read_string(&mut private)?);
    if private.iter().enumerate().any(|(index, &byte)| usize::from(byte) != index + 1) {
        return None;
    }
    Some(PrivateKey { seed, public_key, comment })
}

pub fn private_key_blob(seed: &[u8; 32], public_key: &[u8; 32], comment: &[u8], check: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(242 + comment.len());
    out.extend_from_slice(b"openssh-key-v1\0");
    write_string(&mut out, b"none");
    write_string(&mut out, b"none");
    write_string(&mut out, &[]);
    out.extend_from_slice(&1_u32.to_be_bytes());
    write_string(&mut out, &public_key_blob(public_key));
    let length_offset = out.len();
    out.extend_from_slice(&[0; 4]);
    let start = out.len();
    out.extend_from_slice(&check.to_be_bytes());
    out.extend_from_slice(&check.to_be_bytes());
    write_string(&mut out, b"ssh-ed25519");
    write_string(&mut out, public_key);
    out.extend_from_slice(&64_u32.to_be_bytes());
    out.extend_from_slice(seed);
    out.extend_from_slice(public_key);
    write_string(&mut out, comment);
    let mut pad = 1;
    while !(out.len() - start).is_multiple_of(8) {
        out.push(pad);
        pad += 1;
    }
    let length = u32::try_from(out.len() - start).expect("SSH private key too long");
    out[length_offset..start].copy_from_slice(&length.to_be_bytes());
    out
}

#[derive(Debug, PartialEq, Eq)]
pub enum SignatureError {
    Header,
    Version,
    Structure,
    Key,
}

impl std::fmt::Display for SignatureError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
            Self::Header => "invalid SSHSIG header",
            Self::Version => "unsupported SSHSIG version",
            Self::Structure => "truncated SSHSIG structure",
            Self::Key => "invalid SSHSIG key/signature",
        })
    }
}

pub struct Signature<'a> {
    pub public_key: &'a [u8; 32],
    pub namespace: &'a [u8],
    pub hash_algorithm: &'a [u8],
    pub signature: &'a [u8; 64],
}

pub fn parse_signature(input: &[u8]) -> Result<Signature<'_>, SignatureError> {
    use SignatureError::{Header, Key, Structure, Version};
    let mut input = input.strip_prefix(b"SSHSIG").ok_or(Header)?;
    if u32::from_be_bytes(*read_u32(&mut input).ok_or(Header)?) > 1 {
        return Err(Version);
    }
    let public_blob = read_string(&mut input).ok_or(Structure)?;
    let namespace = read_string(&mut input).ok_or(Structure)?;
    read_string(&mut input).ok_or(Structure)?; // reserved
    let hash_algorithm = read_string(&mut input).ok_or(Structure)?;
    let mut signature_blob = read_string(&mut input).ok_or(Structure)?;
    let public_key = parse_public_key_blob(public_blob).ok_or(Key)?;
    if read_string(&mut signature_blob).ok_or(Key)? != b"ssh-ed25519" {
        return Err(Key);
    }
    let signature = read_string(&mut signature_blob).ok_or(Key)?.try_into().map_err(|_| Key)?;
    Ok(Signature { public_key, namespace, hash_algorithm, signature })
}

pub fn signature_payload(namespace: &[u8], hash_algorithm: &[u8], digest: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(22 + namespace.len() + hash_algorithm.len() + digest.len());
    out.extend_from_slice(b"SSHSIG");
    write_string(&mut out, namespace);
    write_string(&mut out, &[]);
    write_string(&mut out, hash_algorithm);
    write_string(&mut out, digest);
    out
}

pub fn signature_blob(public_key: &[u8; 32], namespace: &[u8], hash_algorithm: &[u8], signature: &[u8; 64]) -> Vec<u8> {
    let mut out = Vec::with_capacity(164 + namespace.len() + hash_algorithm.len());
    out.extend_from_slice(b"SSHSIG");
    out.extend_from_slice(&1_u32.to_be_bytes());
    write_string(&mut out, &public_key_blob(public_key));
    write_string(&mut out, namespace);
    write_string(&mut out, &[]);
    write_string(&mut out, hash_algorithm);
    out.extend_from_slice(&83_u32.to_be_bytes());
    write_string(&mut out, b"ssh-ed25519");
    write_string(&mut out, signature);
    out
}
