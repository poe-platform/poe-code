use super::{EcKey, RsaKey, base64_decode_strict, ssh_b64_wrap};

fn field<'a>(input: &mut &'a [u8]) -> Result<&'a [u8], String> {
    let (length, rest) = input.split_first_chunk::<4>().ok_or("truncated SSH key")?;
    let (value, rest) = rest
        .split_at_checked(u32::from_be_bytes(*length) as usize)
        .ok_or("truncated SSH key")?;
    *input = rest;
    Ok(value)
}

fn der(tag: u8, bytes: &[u8]) -> Vec<u8> {
    let mut result = vec![tag];
    if bytes.len() < 128 {
        result.push(bytes.len() as u8);
    } else {
        let length = bytes.len().to_be_bytes();
        let start = length.iter().position(|&byte| byte != 0).unwrap();
        result.push(0x80 | (length.len() - start) as u8);
        result.extend_from_slice(&length[start..]);
    }
    result.extend_from_slice(bytes);
    result
}

fn integer(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.first().is_none_or(|byte| byte & 0x80 != 0) {
        return Err("invalid RSA public integer".into());
    }
    let start = bytes
        .iter()
        .position(|&byte| byte != 0)
        .ok_or("zero RSA public integer")?;
    let bytes = &bytes[start..];
    Ok(der(
        2,
        &if bytes[0] & 0x80 != 0 {
            [&[0], bytes].concat()
        } else {
            bytes.to_vec()
        },
    ))
}

pub(super) fn export(content: &str, format: &str) -> Result<String, String> {
    let mut words = content.split_whitespace();
    let algorithm = words.next().ok_or("not an OpenSSH public key")?;
    let encoded = words.next().ok_or("missing SSH public key")?;
    // Bound decoding and public-key validation independently of shell input limits.
    if encoded.len() > 16_384 {
        return Err("SSH public key exceeds supported size".into());
    }
    let blob = base64_decode_strict(encoded).map_err(|_| "invalid SSH public key base64")?;
    let mut input = blob.as_slice();
    if field(&mut input)? != algorithm.as_bytes() {
        return Err("SSH public key type does not match its blob".into());
    }
    let mut label = "PUBLIC KEY";
    let public_der = match algorithm {
        "ssh-rsa" => {
            let exponent = integer(field(&mut input)?)?;
            let modulus = integer(field(&mut input)?)?;
            let key = der(0x30, &[modulus, exponent].concat());
            let parsed = RsaKey::parse(&key, 16_384, 768..=16_384)?;
            if format.eq_ignore_ascii_case("PEM") {
                label = "RSA PUBLIC KEY";
                key
            } else {
                parsed.to_der(true)?
            }
        }
        "ecdsa-sha2-nistp256" | "ecdsa-sha2-nistp384" | "ecdsa-sha2-nistp521" => {
            let curve = field(&mut input)?;
            if algorithm.as_bytes().strip_prefix(b"ecdsa-sha2-") != Some(curve) {
                return Err("SSH ECDSA curve does not match its key type".into());
            }
            let oid: &[u8] = match curve {
                b"nistp256" => b"\x2a\x86\x48\xce\x3d\x03\x01\x07",
                b"nistp384" => b"\x2b\x81\x04\x00\x22",
                b"nistp521" => b"\x2b\x81\x04\x00\x23",
                _ => unreachable!(),
            };
            let algorithm = der(
                0x30,
                &[der(6, b"\x2a\x86\x48\xce\x3d\x02\x01"), der(6, oid)].concat(),
            );
            let point = field(&mut input)?;
            let key = der(0x30, &[algorithm, der(3, &[&[0], point].concat())].concat());
            EcKey::parse(&key)?.to_der(true)?
        }
        _ => return Err(format!("unsupported key type for {format} export")),
    };
    if !input.is_empty() {
        return Err("trailing SSH public key data".into());
    }
    Ok(format!(
        "-----BEGIN {label}-----\n{}\n-----END {label}-----\n",
        ssh_b64_wrap(&public_der, 64),
    ))
}
