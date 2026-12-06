use crate::{EcKey, RsaKey};
use rsa::pkcs8::{
    PrivateKeyInfo, SubjectPublicKeyInfoRef,
    der::{Decode, asn1::OctetStringRef},
};
use safe_bash_checksum_engine::{ed25519_pubkey_from_seed, ed25519_sign, ed25519_verify};

pub enum Key {
    Rsa(RsaKey),
    Ec(EcKey),
    Ed25519 {
        private: Option<[u8; 32]>,
        public: [u8; 32],
    },
}

impl Key {
    pub fn parse(
        bytes: &[u8],
        max_bytes: usize,
        modulus_bits: std::ops::RangeInclusive<usize>,
    ) -> Result<Self, String> {
        if let Ok(key) = RsaKey::parse(bytes, max_bytes, modulus_bits) {
            return Ok(Self::Rsa(key));
        }
        if let Ok(key) = EcKey::parse(bytes) {
            return Ok(Self::Ec(key));
        }
        if let Ok(info) = PrivateKeyInfo::from_der(bytes)
            && info.algorithm.oid.to_string() == "1.3.101.112"
            && info.algorithm.parameters.is_none()
        {
            let private: [u8; 32] = OctetStringRef::from_der(info.private_key)
                .map_err(|error| error.to_string())?
                .as_bytes()
                .try_into()
                .map_err(|_| "invalid Ed25519 key")?;
            return Ok(Self::Ed25519 {
                public: ed25519_pubkey_from_seed(&private),
                private: Some(private),
            });
        }
        if let Ok(info) = SubjectPublicKeyInfoRef::from_der(bytes)
            && info.algorithm.oid.to_string() == "1.3.101.112"
            && info.algorithm.parameters.is_none()
        {
            let public = info
                .subject_public_key
                .as_bytes()
                .ok_or("invalid Ed25519 key")?
                .try_into()
                .map_err(|_| "invalid Ed25519 key")?;
            return Ok(Self::Ed25519 {
                private: None,
                public,
            });
        }
        Err("could not read a supported key".into())
    }

    pub fn is_private(&self) -> bool {
        match self {
            Self::Rsa(key) => matches!(key, RsaKey::Private(_)),
            Self::Ec(key) => key.is_private(),
            Self::Ed25519 { private, .. } => private.is_some(),
        }
    }

    pub fn sign(&self, digest: &str, message: &[u8], entropy: [u8; 32]) -> Result<Vec<u8>, String> {
        match self {
            Self::Rsa(key) => key.sign(digest, message, entropy),
            Self::Ec(key) => key.sign(digest, message, entropy),
            Self::Ed25519 { private, .. } => Ok(ed25519_sign(
                message,
                private.as_ref().ok_or("private Ed25519 key required")?,
            )
            .to_vec()),
        }
    }

    pub fn verify(&self, digest: &str, message: &[u8], signature: &[u8]) -> Result<bool, String> {
        match self {
            Self::Rsa(key) => key.verify(digest, message, signature),
            Self::Ec(key) => key.verify(digest, message, signature),
            Self::Ed25519 { public, .. } => Ok(ed25519_verify(signature, message, public)),
        }
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        if let Self::Ed25519 {
            private: Some(private),
            ..
        } = self
        {
            for byte in private {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
        }
    }
}
