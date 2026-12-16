use p256::ecdsa::signature::hazmat::PrehashVerifier;
use rsa::{BigUint, Pkcs1v15Sign, RsaPublicKey, traits::PublicKeyParts};

pub fn mpi<'a>(rest: &mut &'a [u8]) -> Option<&'a [u8]> {
    let (bits, tail) = rest.split_at_checked(2)?;
    let bits = u16::from_be_bytes(bits.try_into().ok()?) as usize;
    let (bytes, tail) = tail.split_at_checked(bits.div_ceil(8))?;
    if bytes.len() * 8 - bytes.first().map_or(0, |b| b.leading_zeros() as usize) != bits {
        return None;
    }
    *rest = tail;
    Some(bytes)
}

// Return the public portion of a v4 key, including when followed by secret MPIs.
pub fn public_body(body: &[u8]) -> Option<&[u8]> {
    if body.first() != Some(&4) {
        return None;
    }
    let mut rest = body.get(6..)?;
    match body[5] {
        1..=3 => {
            mpi(&mut rest)?;
            mpi(&mut rest)?;
        }
        18 | 19 | 22 => {
            let (&len, tail) = rest.split_first()?;
            rest = tail.get(usize::from(len)..)?;
            mpi(&mut rest)?;
            if body[5] == 18 {
                let (&len, tail) = rest.split_first()?;
                rest = tail.get(usize::from(len)..)?;
            }
        }
        _ => return None,
    }
    Some(&body[..body.len() - rest.len()])
}

pub fn material(body: &[u8]) -> Option<Vec<u8>> {
    if public_body(body)?.len() != body.len() {
        return None;
    }
    if body.get(5..)?.starts_with(crate::CURVE) {
        return Some(body.get(5 + crate::CURVE.len()..)?.to_vec());
    }
    Some(body.to_vec())
}

pub fn algorithm(public: &[u8]) -> u8 {
    if public.len() == 32 {
        22
    } else {
        public.get(5).copied().unwrap_or(0)
    }
}

pub fn bits(public: &[u8]) -> u16 {
    if public.len() == 32 {
        return 255;
    }
    if matches!(algorithm(public), 1..=3) {
        return public
            .get(6..8)
            .and_then(|b| b.try_into().ok())
            .map(u16::from_be_bytes)
            .unwrap_or(0);
    }
    match public.get(7..7 + usize::from(*public.get(6).unwrap_or(&0))) {
        Some([0x2a, 0x86, 0x48, 0xce, 0x3d, 3, 1, 7]) => 256,
        Some([0x2b, 0x81, 4, 0, 0x22]) => 384,
        Some([0x2b, 0x81, 4, 0, 0x23]) => 521,
        _ => 0,
    }
}

pub fn signing_hash(public: &[u8]) -> u8 {
    if algorithm(public) == 19 {
        match bits(public) {
            384 => 9,
            521 => 10,
            _ => 8,
        }
    } else {
        8
    }
}

pub fn verify(public: &[u8], hash_algorithm: u8, hash: &[u8], mut signature: &[u8]) -> Option<()> {
    if public.len() == 32 {
        let mut sig = [0; 64];
        sig[..32].copy_from_slice(&crate::read_mpi(&mut signature)?);
        sig[32..].copy_from_slice(&crate::read_mpi(&mut signature)?);
        return (signature.is_empty() && crate::ed25519_verify(&sig, hash, public)).then_some(());
    }
    let mut params = public.get(6..)?;
    match algorithm(public) {
        1 | 3 => {
            let n = mpi(&mut params)?;
            // Bound expensive big-integer work independently of the input byte limit.
            if n.len() > 1024 {
                return None;
            }
            let e = mpi(&mut params)?;
            if e.len() > 4 || !params.is_empty() {
                return None;
            }
            let key =
                RsaPublicKey::new(BigUint::from_bytes_be(n), BigUint::from_bytes_be(e)).ok()?;
            let sig = mpi(&mut signature)?;
            if !signature.is_empty() || sig.len() > key.size() {
                return None;
            }
            let mut padded = vec![0; key.size()];
            padded[key.size() - sig.len()..].copy_from_slice(sig);
            let scheme = match hash_algorithm {
                2 => Pkcs1v15Sign::new::<sha1::Sha1>(),
                8 => Pkcs1v15Sign::new::<sha2::Sha256>(),
                9 => Pkcs1v15Sign::new::<sha2::Sha384>(),
                10 => Pkcs1v15Sign::new::<sha2::Sha512>(),
                11 => Pkcs1v15Sign::new::<sha2::Sha224>(),
                _ => return None,
            };
            key.verify(scheme, hash, &padded).ok()
        }
        19 => {
            let (&len, tail) = params.split_first()?;
            let (oid, tail) = tail.split_at_checked(usize::from(len))?;
            params = tail;
            let point = mpi(&mut params)?;
            let r = mpi(&mut signature)?;
            let s = mpi(&mut signature)?;
            if !signature.is_empty() || !params.is_empty() {
                return None;
            }
            macro_rules! curve {
                ($curve:ident, $size:expr) => {{
                    if r.len() > $size || s.len() > $size {
                        return None;
                    }
                    let mut raw = [0; $size * 2];
                    raw[$size - r.len()..$size].copy_from_slice(r);
                    raw[2 * $size - s.len()..].copy_from_slice(s);
                    let sig = $curve::ecdsa::Signature::from_slice(&raw).ok()?;
                    $curve::ecdsa::VerifyingKey::from_sec1_bytes(point)
                        .ok()?
                        .verify_prehash(hash, &sig)
                        .ok()
                }};
            }
            match oid {
                [0x2a, 0x86, 0x48, 0xce, 0x3d, 3, 1, 7] => curve!(p256, 32),
                [0x2b, 0x81, 4, 0, 0x22] => curve!(p384, 48),
                [0x2b, 0x81, 4, 0, 0x23] => curve!(p521, 66),
                _ => None,
            }
        }
        _ => None,
    }
}

pub struct ImportedSecret {
    pub certificate: Vec<u8>,
    pub seed: zeroize::Zeroizing<Vec<u8>>,
    pub encryption_secret: zeroize::Zeroizing<Vec<u8>>,
    pub signing_secrets: zeroize::Zeroizing<Vec<u8>>,
}

pub fn import_secret(mut input: &[u8]) -> Option<ImportedSecret> {
    use crate::{certificate::tag, packet, read_certificate, take_packet};
    use zeroize::Zeroizing;
    if tag(input)? != 5 {
        return None;
    }
    let mut result = ImportedSecret {
        certificate: Vec::new(),
        seed: Zeroizing::new(Vec::new()),
        encryption_secret: Zeroizing::new(Vec::new()),
        signing_secrets: Zeroizing::new(Vec::new()),
    };
    while !input.is_empty() {
        let kind = tag(input)?;
        let body = take_packet(&mut input, kind)?;
        if matches!(kind, 5 | 7) {
            let public = public_body(body)?;
            let raw = body.get(public.len()..)?.strip_prefix(&[0])?;
            let (secret, checksum) = raw.split_at_checked(raw.len().checked_sub(2)?)?;
            let sum = secret
                .iter()
                .fold(0u16, |n, b| n.wrapping_add(u16::from(*b)));
            if checksum != sum.to_be_bytes() {
                return None;
            }
            let mut rest = secret;
            if public[5] == 22 {
                let seed = Zeroizing::new(crate::read_mpi(&mut rest)?);
                if !rest.is_empty()
                    || material(public)?
                        != safe_bash_checksum_engine::ed25519_pubkey_from_seed(&seed)
                {
                    return None;
                }
                if kind == 5 {
                    result.seed.extend_from_slice(seed.as_ref());
                } else {
                    result
                        .signing_secrets
                        .extend_from_slice(&crate::fingerprint(public));
                    result
                        .signing_secrets
                        .extend_from_slice(&32u32.to_be_bytes());
                    result.signing_secrets.extend_from_slice(seed.as_ref());
                }
            } else if public[5] == 18 {
                let mut scalar = Zeroizing::new(crate::read_mpi(&mut rest)?);
                scalar.reverse();
                let point =
                    x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(*scalar));
                let mut params = &public[7 + usize::from(public[6])..];
                if !rest.is_empty() || mpi(&mut params)?.strip_prefix(&[0x40])? != point.as_bytes()
                {
                    return None;
                }
                result.encryption_secret.clear();
                result.encryption_secret.extend_from_slice(scalar.as_ref());
            } else {
                // Validate every private packet before committing any keyring changes.
                validate_secret(&material(public)?, secret)?;
                if kind == 5 {
                    result.seed.extend_from_slice(secret);
                } else {
                    result
                        .signing_secrets
                        .extend_from_slice(&crate::fingerprint(public));
                    result
                        .signing_secrets
                        .extend_from_slice(&(secret.len() as u32).to_be_bytes());
                    result.signing_secrets.extend_from_slice(secret);
                }
            }
            packet(
                &mut result.certificate,
                if kind == 5 { 6 } else { 14 },
                public,
            );
        } else {
            if !matches!(kind, 2 | 13 | 14 | 17) {
                return None;
            }
            packet(&mut result.certificate, kind, body);
        }
    }
    let mut rest = result.certificate.as_slice();
    read_certificate(&mut rest)?;
    if !rest.is_empty() || result.seed.is_empty() {
        return None;
    }
    Some(result)
}

fn rsa_secret(public: &[u8], mut secret: &[u8]) -> Option<rsa::RsaPrivateKey> {
    let mut params = public.get(6..)?;
    let n = mpi(&mut params)?;
    if n.len() > 1024 {
        return None;
    }
    let e = mpi(&mut params)?;
    if e.len() > 4 {
        return None;
    }
    let d = mpi(&mut secret)?;
    let p = mpi(&mut secret)?;
    let q = mpi(&mut secret)?;
    mpi(&mut secret)?; // OpenPGP stores u = p^-1 mod q; RSA recomputes its CRT parameters.
    if !secret.is_empty() || !params.is_empty() {
        return None;
    }
    let key = rsa::RsaPrivateKey::from_components(
        BigUint::from_bytes_be(n),
        BigUint::from_bytes_be(e),
        BigUint::from_bytes_be(d),
        vec![BigUint::from_bytes_be(p), BigUint::from_bytes_be(q)],
    )
    .ok()?;
    key.validate().ok()?;
    Some(key)
}

fn validate_secret(public: &[u8], mut secret: &[u8]) -> Option<()> {
    if matches!(algorithm(public), 1..=3) {
        rsa_secret(public, secret)?;
        return Some(());
    }
    if algorithm(public) != 19 {
        return None;
    }
    let scalar = mpi(&mut secret)?;
    if !secret.is_empty() {
        return None;
    }
    let mut params = public.get(7 + usize::from(*public.get(6)?)..)?;
    let point = mpi(&mut params)?;
    macro_rules! curve {
        ($curve:ident, $size:expr) => {{
            if scalar.len() > $size {
                return None;
            }
            let mut padded = zeroize::Zeroizing::new([0; $size]);
            padded[$size - scalar.len()..].copy_from_slice(scalar);
            let key = $curve::SecretKey::from_slice(padded.as_ref()).ok()?;
            use p256::elliptic_curve::sec1::ToEncodedPoint;
            (key.public_key().to_encoded_point(false).as_bytes() == point).then_some(())
        }};
    }
    match bits(public) {
        256 => curve!(p256, 32),
        384 => curve!(p384, 48),
        521 => curve!(p521, 66),
        _ => None,
    }
}

pub fn sign(public: &[u8], secret: &[u8], hash: &[u8], entropy: &[u8; 32]) -> Option<Vec<u8>> {
    use p256::ecdsa::signature::{hazmat::RandomizedPrehashSigner, rand_core::SeedableRng};
    let mut rng = rand_chacha::ChaCha20Rng::from_seed(*entropy);
    let mut out = Vec::new();
    if public.len() == 32 {
        let seed = secret.try_into().ok()?;
        if public != safe_bash_checksum_engine::ed25519_pubkey_from_seed(seed) {
            return None;
        }
        let sig = safe_bash_checksum_engine::ed25519_sign(hash, seed);
        crate::put_mpi(&mut out, &sig[..32]);
        crate::put_mpi(&mut out, &sig[32..]);
    } else if matches!(algorithm(public), 1 | 3) {
        let key = rsa_secret(public, secret)?;
        crate::put_mpi(
            &mut out,
            &key.sign_with_rng(&mut rng, Pkcs1v15Sign::new::<sha2::Sha256>(), hash)
                .ok()?,
        );
    } else {
        validate_secret(public, secret)?;
        let mut rest = secret;
        let scalar = mpi(&mut rest)?;
        macro_rules! curve {
            ($curve:ident, $size:expr) => {{
                let mut padded = zeroize::Zeroizing::new([0; $size]);
                padded[$size - scalar.len()..].copy_from_slice(scalar);
                let key = $curve::ecdsa::SigningKey::from_slice(padded.as_ref()).ok()?;
                let sig: $curve::ecdsa::Signature =
                    key.sign_prehash_with_rng(&mut rng, hash).ok()?;
                let raw = sig.to_bytes();
                crate::put_mpi(&mut out, &raw[..$size]);
                crate::put_mpi(&mut out, &raw[$size..]);
            }};
        }
        match bits(public) {
            256 => curve!(p256, 32),
            384 => curve!(p384, 48),
            521 => curve!(p521, 66),
            _ => return None,
        }
    }
    Some(out)
}
