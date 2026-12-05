use rand_chacha::{ChaCha20Rng, rand_core::SeedableRng};
pub use rsa::traits::PublicKeyParts;
use rsa::{
    Pkcs1v15Sign, RsaPrivateKey, RsaPublicKey,
    pkcs1::{DecodeRsaPrivateKey, DecodeRsaPublicKey},
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey, der::Decode},
};
use safe_bash_checksum_engine::Digest;

mod ec;
pub use ec::EcKey;
pub mod certificates;

pub enum RsaKey {
    Private(Box<RsaPrivateKey>),
    Public(RsaPublicKey),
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

    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > 16384 {
            return Err("RSA key exceeds supported size".into());
        }
        let private_info = rsa::pkcs8::PrivateKeyInfo::try_from(bytes).ok();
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
                .any(|value| value.as_bytes().len() > 512)
                || fields.other_prime_infos.is_some()
            {
                return Err("RSA key exceeds supported size".into());
            }
            let key = if private_info.is_some() {
                RsaPrivateKey::from_pkcs8_der(bytes).map_err(|error| error.to_string())?
            } else {
                RsaPrivateKey::from_pkcs1_der(bytes).map_err(|error| error.to_string())?
            };
            if key.n().bits() < 512 {
                return Err("RSA key is smaller than 512 bits".into());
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
        if fields.modulus.as_bytes().len() > 512 || fields.public_exponent.as_bytes().len() > 8 {
            return Err("RSA key exceeds supported size".into());
        }
        let key = if public_info.is_some() {
            RsaPublicKey::from_public_key_der(bytes).map_err(|error| error.to_string())?
        } else {
            RsaPublicKey::from_pkcs1_der(bytes).map_err(|error| error.to_string())?
        };
        if key.n().bits() < 512 {
            return Err("RSA key is smaller than 512 bits".into());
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
    let mut hash =
        Digest::checksum(algorithm, 0).ok_or_else(|| "unsupported signing digest".to_string())?;
    let mut digest = vec![0; hash.output_size];
    hash.update(message);
    hash.finish(&mut digest);
    Ok(digest)
}
