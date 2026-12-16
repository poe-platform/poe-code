use crate::{encryption::message_packet, packet, take_packet};

pub fn attach(signature: &[u8], payload: &[u8], time: u32) -> Option<Vec<u8>> {
    let mut rest = signature;
    let body = take_packet(&mut rest, 2)?;
    if !rest.is_empty() || body.len() < 4 || body[0] != 4 || body[1] > 1 {
        return None;
    }
    let hashed = usize::from(u16::from_be_bytes(body.get(4..6)?.try_into().ok()?));
    let unhashed = body.get(6 + hashed..)?;
    let size = usize::from(u16::from_be_bytes(unhashed.get(..2)?.try_into().ok()?));
    let issuer = crate::subpackets(unhashed.get(2..2 + size)?)?
        .into_iter()
        .find_map(|(tag, data)| (tag == 16 && data.len() == 8).then_some(data))?;
    let mut output = Vec::new();
    let mut one_pass = vec![3, body[1], body[3], body[2]];
    one_pass.extend_from_slice(issuer);
    one_pass.push(1);
    packet(&mut output, 4, &one_pass);
    let mut literal = vec![if body[1] == 1 { b't' } else { b'b' }, 0];
    literal.extend_from_slice(&time.to_be_bytes());
    literal.extend_from_slice(payload);
    packet(&mut output, 11, &literal);
    output.extend_from_slice(signature);
    Some(output)
}

pub fn read(mut bytes: &[u8], limit: usize, depth: usize) -> Option<(Vec<u8>, Vec<u8>)> {
    let (tag, body) = message_packet(&mut bytes)?;
    if tag == 8 {
        if depth >= 4 || !bytes.is_empty() {
            return None;
        }
        let (&algorithm, data) = body.split_first()?;
        let inflated = match algorithm {
            0 if data.len() <= limit => data.to_vec(),
            1 => miniz_oxide::inflate::decompress_to_vec_with_limit(data, limit).ok()?,
            2 => miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(data, limit).ok()?,
            _ => return None,
        };
        return read(&inflated, limit, depth + 1);
    }
    let mut signatures = Vec::new();
    let mut pending = Vec::new();
    let mut payload = None;
    let mut current = Some((tag, body));
    while let Some((tag, body)) = current {
        match tag {
            4 if payload.is_none() && signatures.is_empty() => {
                if body.len() != 13 || body[0] != 3 || body[1] > 1 {
                    return None;
                }
                if pending.last().is_some_and(|p: &Vec<u8>| p[12] != 0) {
                    return None;
                }
                pending.push(body);
            }
            2 => {
                if body.len() < 4 || body[0] != 4 || body[1] > 1 {
                    return None;
                }
                if let Some(one_pass) = pending.pop()
                    && (payload.is_none()
                        || one_pass[1] != body[1]
                        || one_pass[2] != body[3]
                        || one_pass[3] != body[2])
                {
                    return None;
                }
                packet(&mut signatures, 2, &body);
            }
            11 if payload.is_none() => {
                if !matches!(body.first()?, b'b' | b't' | b'u')
                    || pending.last().is_some_and(|p| p[12] != 1)
                {
                    return None;
                }
                let data = body.get(6 + usize::from(*body.get(1)?)..)?;
                if data.len() > limit {
                    return None;
                }
                payload = Some(data.to_vec());
            }
            _ => return None,
        }
        current = if bytes.is_empty() {
            None
        } else {
            Some(message_packet(&mut bytes)?)
        };
    }
    if signatures.is_empty() || !pending.is_empty() {
        return None;
    }
    Some((signatures, payload?))
}
