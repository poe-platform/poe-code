use crate::{EcKey, RsaKey};
use rsa::pkcs8::{
    AlgorithmIdentifierRef, PrivateKeyInfo, SubjectPublicKeyInfoRef,
    der::{
        Decode, Encode, Reader, SliceReader, Tag, TagNumber, Tagged,
        asn1::{AnyRef, BitStringRef, ObjectIdentifier, OctetStringRef, UintRef},
    },
};
use safe_bash_checksum_engine::{ed25519_pubkey_from_seed, ed25519_sign, ed25519_verify};

// Keep explicit parameters intact for the importing runtime to validate.
#[derive(der::Sequence)]
struct EcPrivateKey<'a> {
    version: u8,
    private_key: OctetStringRef<'a>,
    #[asn1(context_specific = "0", tag_mode = "EXPLICIT", optional = "true")]
    parameters: Option<AnyRef<'a>>,
    #[asn1(context_specific = "1", tag_mode = "EXPLICIT", optional = "true")]
    public_key: Option<BitStringRef<'a>>,
}

// DER normalization deliberately leaves mathematical validation to the importing
// runtime. Its accepted RSA exponents/prime counts and PKCS#8 attributes need not
// match the native signing implementation's resource bounds.
pub fn normalize_key(bytes: &[u8], public: bool) -> Result<(i32, Vec<u8>), String> {
    fn algorithm(info: AlgorithmIdentifierRef<'_>) -> Result<i32, String> {
        match info.oid.to_string().as_str() {
            "1.2.840.113549.1.1.1" => Ok(0),
            "1.3.101.112" => Ok(4),
            "1.2.840.10045.2.1" => {
                let parameters = info.parameters.ok_or("missing EC curve parameters")?;
                if parameters.tag() == Tag::Sequence {
                    // Select a candidate from the explicit prime-field size. The
                    // host still validates every domain parameter against it.
                    let mut reader =
                        SliceReader::new(parameters.value()).map_err(|error| error.to_string())?;
                    let _: u8 = reader.decode().map_err(|error| error.to_string())?;
                    let field: AlgorithmIdentifierRef<'_> =
                        reader.decode().map_err(|error| error.to_string())?;
                    if field.oid.to_string() != "1.2.840.10045.1.1" {
                        return Err("unsupported EC field".into());
                    }
                    let prime = field
                        .parameters
                        .ok_or("missing EC field prime")?
                        .decode_as::<UintRef<'_>>()
                        .map_err(|error| error.to_string())?;
                    return match prime.as_bytes().len() {
                        32 => Ok(1),
                        48 => Ok(2),
                        66 => Ok(3),
                        _ => Err("unsupported EC curve".into()),
                    };
                }
                match info
                    .parameters_oid()
                    .map_err(|error| error.to_string())?
                    .to_string()
                    .as_str()
                {
                    "1.2.840.10045.3.1.7" => Ok(1),
                    "1.3.132.0.34" => Ok(2),
                    "1.3.132.0.35" => Ok(3),
                    _ => Err("unsupported EC curve".into()),
                }
            }
            _ => Err("could not read a supported key".into()),
        }
    }
    if public {
        if let Ok(info) = SubjectPublicKeyInfoRef::from_der(bytes) {
            return Ok((algorithm(info.algorithm)?, bytes.to_vec()));
        }
        if rsa::pkcs1::RsaPublicKey::from_der(bytes).is_ok() {
            let encoded = SubjectPublicKeyInfoRef {
                algorithm: rsa::pkcs1::ALGORITHM_ID,
                subject_public_key: BitStringRef::from_bytes(bytes)
                    .map_err(|error| error.to_string())?,
            }
            .to_der()
            .map_err(|error| error.to_string())?;
            return Ok((0, encoded));
        }
    } else {
        if let Ok(info) = PrivateKeyInfo::from_der(bytes) {
            return Ok((algorithm(info.algorithm)?, bytes.to_vec()));
        }
        if rsa::pkcs1::RsaPrivateKey::from_der(bytes).is_ok() {
            return PrivateKeyInfo::new(rsa::pkcs1::ALGORITHM_ID, bytes)
                .to_der()
                .map(|bytes| (0, bytes))
                .map_err(|error| error.to_string());
        }
        if let Ok(key) = EcPrivateKey::from_der(bytes)
            && key.parameters.is_some()
        {
            let info = AlgorithmIdentifierRef {
                oid: ObjectIdentifier::new_unwrap("1.2.840.10045.2.1"),
                parameters: key.parameters,
            };
            let algorithm = algorithm(info)?;
            return PrivateKeyInfo::new(info, bytes)
                .to_der()
                .map(|bytes| (algorithm, bytes))
                .map_err(|error| error.to_string());
        }
        if let Ok(key) = EcKey::parse(bytes)
            && key.is_private()
        {
            let algorithm = match key {
                EcKey::P256 { .. } => 1,
                EcKey::P384 { .. } => 2,
                EcKey::P521 { .. } => 3,
            };
            return key.to_der(false).map(|bytes| (algorithm, bytes));
        }
    }
    Err("could not read a supported key".into())
}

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
            // PrivateKeyInfo skips attributes, including malformed/duplicate
            // blocks. Validate their structure before accepting key material.
            AnyRef::from_der(bytes)
                .and_then(|sequence| {
                    sequence.sequence(|reader| {
                        for _ in 0..3 {
                            reader.decode::<AnyRef<'_>>()?;
                        }
                        let mut previous = None;
                        while !reader.is_finished() {
                            let field: AnyRef<'_> = reader.decode()?;
                            let tag = field.tag();
                            if !tag.is_context_specific()
                                || previous.is_some_and(|number| tag.number() <= number)
                            {
                                return Err(tag.value_error());
                            }
                            previous = Some(tag.number());
                            if tag.number() == TagNumber::N0 {
                                if !tag.is_constructed() {
                                    return Err(tag.value_error());
                                }
                                let mut attributes = SliceReader::new(field.value())?;
                                while !attributes.is_finished() {
                                    attributes.sequence(|attribute| {
                                        // Keep unknown OIDs opaque: const-oid rejects
                                        // valid short encodings such as 1.2.3.
                                        let oid: AnyRef<'_> = attribute.decode()?;
                                        oid.tag().assert_eq(Tag::ObjectIdentifier)?;
                                        let mut start = true;
                                        for &byte in oid.value() {
                                            if start && byte == 0x80 {
                                                return Err(oid.tag().value_error());
                                            }
                                            start = byte & 0x80 == 0;
                                        }
                                        if oid.value().is_empty() || !start {
                                            return Err(oid.tag().value_error());
                                        }
                                        let values: AnyRef<'_> = attribute.decode()?;
                                        values.tag().assert_eq(Tag::Set)?;
                                        let mut values = SliceReader::new(values.value())?;
                                        while !values.is_finished() {
                                            values.decode::<AnyRef<'_>>()?;
                                        }
                                        Ok(())
                                    })?;
                                }
                            }
                        }
                        Ok(())
                    })
                })
                .map_err(|error| error.to_string())?;
            let private: [u8; 32] = OctetStringRef::from_der(info.private_key)
                .map_err(|error| error.to_string())?
                .as_bytes()
                .try_into()
                .map_err(|_| "invalid Ed25519 key")?;
            let public = ed25519_pubkey_from_seed(&private);
            if info.public_key.is_some_and(|provided| provided != public) {
                return Err("Ed25519 public key does not match private seed".into());
            }
            return Ok(Self::Ed25519 {
                public,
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
