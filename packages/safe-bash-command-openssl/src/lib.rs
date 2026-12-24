use rand_chacha::{ChaCha20Rng, rand_core::SeedableRng};
pub use rsa::traits::PublicKeyParts;
use rsa::{
    BigUint, Pkcs1v15Sign, RsaPrivateKey, RsaPublicKey,
    pkcs1::DecodeRsaPrivateKey,
    pkcs8::{EncodePrivateKey, EncodePublicKey, der::Decode},
};
use safe_bash_checksum_engine::Digest;

mod ec;
pub mod base64;
pub mod encryption;
mod pkcs8;
pub mod key_management;
pub mod public_key;
pub use ec::EcKey;
pub mod certificates;
pub mod signatures;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub enum RsaKey {
    Private(Box<RsaPrivateKey>),
    Public(RsaPublicKey),
}

/// OpenSSL's legacy EVP_BytesToKey derivation with a selected digest.
pub fn evp_bytes_to_key(password: &[u8], salt: &[u8], output: &mut [u8], algorithm: &str) -> Result<(), String> {
    let hash = Digest::checksum(algorithm, 0).ok_or("unsupported derivation digest")?;
    let mut previous = vec![0; hash.output_size];
    for (index, chunk) in output.chunks_mut(hash.output_size).enumerate() {
        let mut digest = hash.clone();
        if index != 0 { digest.update(&previous); }
        digest.update(password);
        digest.update(salt);
        digest.finish(&mut previous);
        chunk.copy_from_slice(&previous[..chunk.len()]);
    }
    for byte in &mut previous {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    Ok(())
}

impl RsaKey {
    pub fn generate(bits: usize, seed: [u8; 32]) -> Result<Self, String> {
        if !(512..=4096).contains(&bits) || !bits.is_multiple_of(8) {
            return Err("RSA size must be a multiple of 8 from 512 to 4096".into());
        }
        let mut random = ChaCha20Rng::from_seed(seed);
        RsaPrivateKey::new(&mut random, bits)
            .map(|key| Self::Private(Box::new(key)))
            .map_err(|error| error.to_string())
    }

    pub fn parse(
        bytes: &[u8],
        max_bytes: usize,
        modulus_bits: std::ops::RangeInclusive<usize>,
    ) -> Result<Self, String> {
        if bytes.len() > max_bytes {
            return Err("RSA key exceeds supported size".into());
        }
        let max_integer_bytes = modulus_bits.end().div_ceil(8);
        let private_info = pkcs8::decode(bytes).ok();
        let private_der = private_info.as_ref().map_or(bytes, |info| info.private_key);
        if let Ok(fields) = rsa::pkcs1::RsaPrivateKey::from_der(private_der) {
            // Bound integers before the decoder validates factors and precomputes CRT values.
            if fields.public_exponent.as_bytes().len() > 8
                || [
                    fields.modulus,
                    fields.private_exponent,
                    fields.prime1,
                    fields.prime2,
                    fields.exponent1,
                    fields.exponent2,
                    fields.coefficient,
                ]
                .iter()
                .any(|value| value.as_bytes().len() > max_integer_bytes)
                || fields.other_prime_infos.is_some()
            {
                return Err("RSA key exceeds supported size".into());
            }
            let key = if let Some(info) = private_info {
                RsaPrivateKey::try_from(info).map_err(|error| error.to_string())?
            } else {
                RsaPrivateKey::from_pkcs1_der(bytes).map_err(|error| error.to_string())?
            };
            if !modulus_bits.contains(&key.n().bits()) {
                return Err("RSA key outside supported bit range".into());
            }
            return Ok(Self::Private(Box::new(key)));
        }
        let public_info = rsa::pkcs8::SubjectPublicKeyInfoRef::try_from(bytes).ok();
        let public_der = public_info
            .as_ref()
            .and_then(|info| info.subject_public_key.as_bytes())
            .unwrap_or(bytes);
        let fields = rsa::pkcs1::RsaPublicKey::from_der(public_der)
            .map_err(|_| "invalid RSA key".to_string())?;
        if fields.modulus.as_bytes().len() > max_integer_bytes
            || fields.public_exponent.as_bytes().len() > 8
        {
            return Err("RSA key exceeds supported size".into());
        }
        if public_info.as_ref().is_some_and(|info| {
            info.algorithm.oid != rsa::pkcs1::ALGORITHM_OID
                || info.algorithm.parameters != Some(rsa::pkcs8::der::asn1::Null.into())
        }) {
            return Err("invalid RSA key algorithm".into());
        }
        // The library's DER public decoder adds an implicit 4096-bit ceiling.
        // Use the caller's admitted bound while retaining its algorithm checks.
        let key = RsaPublicKey::new_with_max_size(
            BigUint::from_bytes_be(fields.modulus.as_bytes()),
            BigUint::from_bytes_be(fields.public_exponent.as_bytes()),
            *modulus_bits.end(),
        )
        .map_err(|error| error.to_string())?;
        if !modulus_bits.contains(&key.n().bits()) {
            return Err("RSA key outside supported bit range".into());
        }
        Ok(Self::Public(key))
    }

    pub fn public_key(&self) -> &RsaPublicKey {
        match self {
            Self::Private(key) => key.as_ref().as_ref(),
            Self::Public(key) => key,
        }
    }

    pub fn to_der(&self, public: bool) -> Result<Vec<u8>, String> {
        if let Self::Private(key) = self
            && !public
        {
            return key
                .to_pkcs8_der()
                .map(|document| document.as_bytes().to_vec())
                .map_err(|error| error.to_string());
        }
        self.public_key()
            .to_public_key_der()
            .map(|document| document.as_bytes().to_vec())
            .map_err(|error| error.to_string())
    }

    pub fn sign(&self, algorithm: &str, message: &[u8], seed: [u8; 32]) -> Result<Vec<u8>, String> {
        let Self::Private(key) = self else {
            return Err("private RSA key required".into());
        };
        let (padding, digest) = signature_digest(algorithm, message)?;
        // Fresh host entropy also blinds each private-key operation.
        let mut random = ChaCha20Rng::from_seed(seed);
        key.sign_with_rng(&mut random, padding, &digest)
            .map_err(|error| error.to_string())
    }

    pub fn verify(
        &self,
        algorithm: &str,
        message: &[u8],
        signature: &[u8],
    ) -> Result<bool, String> {
        let (padding, digest) = signature_digest(algorithm, message)?;
        Ok(self
            .public_key()
            .verify(padding, &digest, signature)
            .is_ok())
    }
}

fn signature_digest(algorithm: &str, message: &[u8]) -> Result<(Pkcs1v15Sign, Vec<u8>), String> {
    // pkeyutl without -rawin uses PKCS#1 padding without a DigestInfo prefix.
    if algorithm == "none" {
        return Ok((Pkcs1v15Sign::new_unprefixed(), message.to_vec()));
    }
    if algorithm.is_empty() { return Ok((Pkcs1v15Sign::new_unprefixed(), message.to_vec())); }
    // DER DigestInfo prefixes; hashing remains in the shared Rust checksum engine.
    let prefix: &[u8] = match algorithm {
        "md5" => b"\x30\x20\x30\x0c\x06\x08\x2a\x86\x48\x86\xf7\x0d\x02\x05\x05\x00\x04\x10",
        "sha1" => b"\x30\x21\x30\x09\x06\x05\x2b\x0e\x03\x02\x1a\x05\x00\x04\x14",
        "sha256" => b"\x30\x31\x30\x0d\x06\x09\x60\x86\x48\x01\x65\x03\x04\x02\x01\x05\x00\x04\x20",
        "sha384" => b"\x30\x41\x30\x0d\x06\x09\x60\x86\x48\x01\x65\x03\x04\x02\x02\x05\x00\x04\x30",
        "sha512" => b"\x30\x51\x30\x0d\x06\x09\x60\x86\x48\x01\x65\x03\x04\x02\x03\x05\x00\x04\x40",
        _ => return Err("unsupported signing digest".into()),
    };
    let digest = message_digest(algorithm, message)?;
    Ok((
        Pkcs1v15Sign {
            hash_len: Some(digest.len()),
            prefix: prefix.into(),
        },
        digest,
    ))
}

fn message_digest(algorithm: &str, message: &[u8]) -> Result<Vec<u8>, String> {
    if algorithm == "none" {
        return Ok(message.to_vec());
    }
    if algorithm.is_empty() { return Ok(message.to_vec()); }
    let mut hash =
        Digest::checksum(algorithm, 0).ok_or_else(|| "unsupported signing digest".to_string())?;
    let mut digest = vec![0; hash.output_size];
    hash.update(message);
    hash.finish(&mut digest);
    Ok(digest)
}
