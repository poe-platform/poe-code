use crate::{encryption, fingerprint, key_hash_input, keys, take_packet, verify};

pub struct Signer {
    pub public: Vec<u8>,
    pub fingerprint: [u8; 20],
    pub created: u32,
    pub expires: Option<u64>,
    pub revoked: bool,
}

pub struct Certificate {
    pub uid: String,
    pub uids: Vec<String>,
    pub public: Vec<u8>,
    pub fingerprint: [u8; 20],
    pub bytes: Vec<u8>,
    pub created: u32,
    pub certified: u32,
    pub expires: Option<u64>,
    pub revoked: bool,
    pub signers: Vec<Signer>,
    pub encryption: Option<encryption::EncryptionKey>,
}

pub(crate) fn tag(bytes: &[u8]) -> Option<u8> {
    let b = *bytes.first()?;
    (b & 128 != 0).then_some(if b & 64 != 0 { b & 63 } else { b >> 2 & 15 })
}

pub fn read_certificate(rest: &mut &[u8]) -> Option<Certificate> {
    let start = *rest;
    let primary = take_packet(rest, 6)?;
    let public = keys::material(primary)?;
    let fp = fingerprint(primary);
    let created = u32::from_be_bytes(primary.get(1..5)?.try_into().ok()?);
    let mut cert = Certificate {
        uid: String::new(),
        uids: Vec::new(),
        public,
        fingerprint: fp,
        bytes: Vec::new(),
        created,
        certified: 0,
        expires: None,
        revoked: false,
        signers: Vec::new(),
        encryption: None,
    };
    let mut primary_signs = true;
    while !rest.is_empty() && tag(rest)? != 6 {
        let kind = tag(rest)?;
        if kind == 2 {
            let signature = take_packet(rest, 2)?;
            let class = *signature.get(1)?;
            if matches!(class, 0x20 | 0x1f)
                && let Some(binding) = verify(signature, class, &fp, &cert.public, |h| {
                    h.update(&key_hash_input(primary))
                })
            {
                if class == 0x20 {
                    cert.revoked = true;
                } else if binding.time >= cert.certified {
                    cert.certified = binding.time;
                    cert.expires = (binding.key_lifetime != 0)
                        .then_some(u64::from(created) + u64::from(binding.key_lifetime));
                    primary_signs = binding.flags.is_none_or(|f| f & 2 != 0);
                }
            }
            continue;
        }
        if !matches!(kind, 13 | 14 | 17) {
            return None;
        }
        let body = take_packet(rest, kind)?;
        let mut best = None;
        let mut revoked = false;
        while tag(rest) == Some(2) {
            let sig = take_packet(rest, 2)?;
            let class = *sig.get(1)?;
            let expected = match kind {
                13 | 17 => matches!(class, 0x10..=0x13 | 0x30),
                _ => matches!(class, 0x18 | 0x28),
            };
            if !expected {
                continue;
            }
            let binding = verify(sig, class, &fp, &cert.public, |h| {
                h.update(&key_hash_input(primary));
                if kind == 14 {
                    h.update(&key_hash_input(body));
                } else {
                    h.update(&[if kind == 13 { 0xb4 } else { 0xd1 }]);
                    h.update(&(body.len() as u32).to_be_bytes());
                    h.update(body);
                }
            });
            if let Some(binding) = binding {
                if binding.time < created {
                    continue;
                }
                if matches!(class, 0x30 | 0x28) {
                    revoked = true;
                } else if best
                    .as_ref()
                    .is_none_or(|b: &crate::Verified| binding.time >= b.time)
                {
                    best = Some(binding);
                }
            }
        }
        let binding = best?;
        if kind == 13 && !revoked {
            let uid = std::str::from_utf8(body).ok()?.to_owned();
            if cert.uids.is_empty() {
                cert.uid = uid.clone();
            }
            cert.uids.push(uid);
            if binding.time >= cert.certified {
                cert.certified = binding.time;
                cert.expires = (binding.key_lifetime != 0)
                    .then_some(u64::from(created) + u64::from(binding.key_lifetime));
                primary_signs = binding.flags.is_none_or(|f| f & 2 != 0);
            }
        }
        if kind == 14 {
            let public = keys::material(body)?;
            let sub_fp = fingerprint(body);
            let sub_created = u32::from_be_bytes(body.get(1..5)?.try_into().ok()?);
            if binding.time < sub_created {
                return None;
            }
            if !revoked && binding.flags.is_some_and(|f| f & 12 != 0) {
                // The encryption implementation supports Curve25519; retain other
                // certified encryption keys without claiming they can encrypt.
                if let Some(key) = encryption::read_subkey(body, &binding) {
                    cert.encryption = Some(key);
                }
            }
            if binding.flags.is_none_or(|f| f & 2 != 0)
                && matches!(keys::algorithm(&public), 1 | 3 | 19 | 22)
            {
                // A signing subkey must prove possession, preventing subkey substitution.
                let cross_certified = binding.embedded.iter().any(|sig| {
                    verify(sig, 0x19, &sub_fp, &public, |h| {
                        h.update(&key_hash_input(primary));
                        h.update(&key_hash_input(body));
                    })
                    .is_some()
                });
                if cross_certified {
                    cert.signers.push(Signer {
                        public,
                        fingerprint: sub_fp,
                        created: sub_created,
                        expires: (binding.key_lifetime != 0)
                            .then_some(u64::from(sub_created) + u64::from(binding.key_lifetime)),
                        revoked,
                    });
                }
            }
        }
    }
    if cert.uids.is_empty() {
        return None;
    }
    if primary_signs {
        cert.signers.insert(
            0,
            Signer {
                public: cert.public.clone(),
                fingerprint: fp,
                created,
                expires: cert.expires,
                revoked: cert.revoked,
            },
        );
    }
    cert.bytes = start[..start.len() - rest.len()].to_vec();
    Some(cert)
}

pub fn merge_certificates(old: &[u8], new: &[u8]) -> Option<Vec<u8>> {
    let mut rest = old;
    let previous = read_certificate(&mut rest)?;
    if !rest.is_empty() {
        return None;
    }
    let mut primary_bytes = old;
    let primary = take_packet(&mut primary_bytes, 6)?;
    if tag(new) == Some(2) {
        let mut rest = new;
        while !rest.is_empty() {
            let sig = take_packet(&mut rest, 2)?;
            verify(sig, 0x20, &previous.fingerprint, &previous.public, |h| {
                h.update(&key_hash_input(primary))
            })?;
        }
    } else {
        let mut rest = new;
        if read_certificate(&mut rest)?.fingerprint != previous.fingerprint || !rest.is_empty() {
            return None;
        }
    }
    // Merge packet components and their signatures, retaining revocations and
    // identities even when an older export is imported after a newer one.
    let mut groups: Vec<(u8, Vec<u8>, Vec<Vec<u8>>)> = Vec::new();
    for mut rest in [old, new] {
        let mut index = 0;
        while !rest.is_empty() {
            let kind = tag(rest)?;
            let body = take_packet(&mut rest, kind)?;
            if kind == 2 {
                let sigs = &mut groups.get_mut(index)?.2;
                if !sigs.iter().any(|s| s == body) {
                    sigs.push(body.to_vec());
                }
            } else {
                index = groups
                    .iter()
                    .position(|(k, b, _)| *k == kind && b == body)
                    .unwrap_or_else(|| {
                        groups.push((kind, body.to_vec(), Vec::new()));
                        groups.len() - 1
                    });
            }
        }
    }
    let mut bytes = Vec::new();
    for (kind, body, signatures) in groups {
        crate::packet(&mut bytes, kind, &body);
        for sig in signatures {
            crate::packet(&mut bytes, 2, &sig);
        }
    }
    read_certificate(&mut bytes.as_slice())?;
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{digest, ed25519_sign, header, key_body, packet, put_mpi, sign};
    use safe_bash_checksum_engine::ed25519_pubkey_from_seed;

    #[test]
    fn signing_subkeys_require_possession_and_retain_revocations() {
        let seed = [19; 32];
        let child_seed = [20; 32];
        let primary = key_body(&ed25519_pubkey_from_seed(&seed), 1);
        let child = key_body(&ed25519_pubkey_from_seed(&child_seed), 2);
        let (fp, certificate) = crate::certify("Owner", &ed25519_pubkey_from_seed(&seed), &seed, 1);
        let signed = [key_hash_input(&primary), key_hash_input(&child)].concat();
        let cross_packet = sign(0x19, &fingerprint(&child), 2, &child_seed, |h| {
            h.update(&signed)
        });
        let cross = take_packet(&mut cross_packet.as_slice(), 2).unwrap();
        for mode in [0, 1, 2] {
            let mut head = header(0x18, &fp, 2);
            *head.last_mut().unwrap() = 2; // signing capability
            let hash = digest(|h| h.update(&signed), &head).unwrap();
            let signature = ed25519_sign(&hash, &seed);
            let mut unhashed = Vec::new();
            if mode != 0 {
                unhashed.extend_from_slice(&[u8::try_from(cross.len() + 1).unwrap(), 32]);
                unhashed.extend_from_slice(cross);
                if mode == 1 {
                    *unhashed.last_mut().unwrap() ^= 1;
                }
            }
            head.extend_from_slice(&(unhashed.len() as u16).to_be_bytes());
            head.extend_from_slice(&unhashed);
            head.extend_from_slice(&hash[..2]);
            put_mpi(&mut head, &signature[..32]);
            put_mpi(&mut head, &signature[32..]);
            let mut bytes = certificate.clone();
            packet(&mut bytes, 14, &child);
            packet(&mut bytes, 2, &head);
            let cert = read_certificate(&mut bytes.as_slice()).unwrap();
            assert_eq!(cert.signers.len(), if mode == 2 { 2 } else { 1 });
            if mode == 2 {
                let old = bytes.clone();
                bytes.extend(sign(0x28, &fp, 3, &seed, |h| h.update(&signed)));
                assert!(read_certificate(&mut bytes.as_slice()).unwrap().signers[1].revoked);
                let merged = merge_certificates(&bytes, &old).unwrap();
                let cert = read_certificate(&mut merged.as_slice()).unwrap();
                assert_eq!(cert.signers.len(), 2);
                assert!(cert.signers[1].revoked);
            }
        }
    }
}
