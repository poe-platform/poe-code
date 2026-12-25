use super::{EcKey, base64_decode_strict};

fn field<'a>(input: &mut &'a [u8]) -> Option<&'a [u8]> {
    let (length, rest) = input.split_first_chunk::<4>()?;
    let (value, rest) = rest.split_at_checked(u32::from_be_bytes(*length) as usize)?;
    *input = rest;
    Some(value)
}

fn positive_bits(value: &[u8]) -> Option<usize> {
    let (&first, rest) = value.split_first()?;
    if first >= 128 {
        return None;
    }
    let value = if first == 0 {
        if *rest.first()? < 128 {
            return None;
        }
        rest
    } else {
        value
    };
    Some(value.len() * 8 - value[0].leading_zeros() as usize)
}

pub(super) fn parse(line: &str) -> Option<(Vec<u8>, usize, &'static str, String)> {
    let parts: Vec<_> = line.split_whitespace().collect();
    let index = parts.iter().position(|part| {
        matches!(
            *part,
            "ssh-ed25519"
                | "ssh-rsa"
                | "ecdsa-sha2-nistp256"
                | "ecdsa-sha2-nistp384"
                | "ecdsa-sha2-nistp521"
        )
    })?;
    let kind = parts[index];
    let blob = base64_decode_strict(parts.get(index + 1)?).ok()?;
    let mut input = blob.as_slice();
    if field(&mut input)? != kind.as_bytes() {
        return None;
    }
    let (bits, label) = match kind {
        "ssh-ed25519" => {
            if field(&mut input)?.len() != 32 {
                return None;
            }
            (256, "ED25519")
        }
        "ssh-rsa" => {
            positive_bits(field(&mut input)?)?;
            (positive_bits(field(&mut input)?)?, "RSA")
        }
        _ => {
            let curve = field(&mut input)?;
            if curve != kind.strip_prefix("ecdsa-sha2-")?.as_bytes() {
                return None;
            }
            // SubjectPublicKeyInfo prefixes for the named curve and SEC1 point.
            // Reuse the existing EC decoder to reject off-curve points as well
            // as malformed lengths, rather than accepting arbitrary coordinates.
            let (bits, prefix): (usize, &[u8]) = match curve {
                b"nistp256" => (256, b"\x30\x59\x30\x13\x06\x07\x2a\x86\x48\xce\x3d\x02\x01\x06\x08\x2a\x86\x48\xce\x3d\x03\x01\x07\x03\x42\x00"),
                b"nistp384" => (384, b"\x30\x76\x30\x10\x06\x07\x2a\x86\x48\xce\x3d\x02\x01\x06\x05\x2b\x81\x04\x00\x22\x03\x62\x00"),
                b"nistp521" => (521, b"\x30\x81\x9b\x30\x10\x06\x07\x2a\x86\x48\xce\x3d\x02\x01\x06\x05\x2b\x81\x04\x00\x23\x03\x81\x86\x00"),
                _ => return None,
            };
            let point = field(&mut input)?;
            if point.first() != Some(&4) || point.len() != 1 + 2 * bits.div_ceil(8) {
                return None;
            }
            EcKey::parse(&[prefix, point].concat()).ok()?;
            (bits, "ECDSA")
        }
    };
    if !input.is_empty() {
        return None;
    }
    Some((blob, bits, label, parts[index + 2..].join(" ")))
}
