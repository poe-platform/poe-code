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
    read_string(&mut input)?.try_into().ok()
}

pub struct PrivateKey<'a> {
    pub seed: &'a [u8; 32],
    pub public_key: &'a [u8; 32],
    pub comment: Option<&'a [u8]>,
}

pub fn parse_private_key_blob(input: &[u8]) -> Option<PrivateKey<'_>> {
    let mut input = input.strip_prefix(b"openssh-key-v1\0")?;
    read_string(&mut input)?; // ciphername
    read_string(&mut input)?; // kdfname
    read_string(&mut input)?; // kdfoptions
    read_u32(&mut input)?; // nkeys
    read_string(&mut input)?; // public blob
    let mut private = read_string(&mut input)?;
    read_u32(&mut private)?; // check1
    read_u32(&mut private)?; // check2
    if read_string(&mut private)? != b"ssh-ed25519" {
        return None;
    }
    let public_key = read_string(&mut private)?.first_chunk::<32>()?;
    let pair = read_string(&mut private)?;
    let seed = pair.first_chunk::<64>()?.first_chunk::<32>()?;
    let comment = read_string(&mut private);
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
