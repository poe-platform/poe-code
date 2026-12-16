use p256::{
    ecdsa::signature::hazmat::{PrehashVerifier, RandomizedPrehashSigner},
    elliptic_curve::sec1::ToEncodedPoint,
    pkcs8::{
        DecodePublicKey, EncodePrivateKey, EncodePublicKey,
        SubjectPublicKeyInfoRef, der::Decode,
    },
};
use rand_chacha::{ChaCha20Rng, rand_core::SeedableRng};

// RustCrypto exposes the same key and prehash operations for each concrete curve.
macro_rules! ec_keys {
    ($(($variant:ident, $curve:ident, $name:literal, $alias:literal, $oid:literal)),+ $(,)?) => {
        pub enum EcKey {
            $($variant {
                private: Option<$curve::SecretKey>,
                public: $curve::PublicKey,
            }),+
        }

        impl EcKey {
            pub fn generate(name: &str, seed: [u8; 32]) -> Result<Self, String> {
                let mut random = ChaCha20Rng::from_seed(seed);
                match name {
                    $($name | $alias => {
                        let private = $curve::SecretKey::random(&mut random);
                        let public = private.public_key();
                        Ok(Self::$variant { private: Some(private), public })
                    }),+
                    _ => Err("unsupported EC curve".into()),
                }
            }

            pub fn parse(bytes: &[u8]) -> Result<Self, String> {
                if bytes.len() > 1024 {
                    return Err("EC key exceeds supported size".into());
                }
                let private_info = crate::pkcs8::decode(bytes).ok();
                let private_der = private_info.as_ref().map_or(bytes, |info| info.private_key);
                let private = sec1::EcPrivateKey::from_der(private_der).ok();
                let public_info = SubjectPublicKeyInfoRef::try_from(bytes).ok();
                if private_info.is_none() && public_info.is_none()
                    && private.as_ref().is_some_and(|key| key.parameters.is_none())
                {
                    // Bare SEC1 may omit the curve. Each decoder checks scalar size
                    // and the optional public point before accepting its curve.
                    $(if let Ok(key) = $curve::SecretKey::from_sec1_der(bytes) {
                        let public = key.public_key();
                        return Ok(Self::$variant { private: Some(key), public });
                    })+
                    return Err("invalid EC private key".into());
                }
                let oid = if let Some(info) = &private_info {
                    info.algorithm.parameters_oid().ok()
                } else if let Some(info) = &public_info {
                    info.algorithm.parameters_oid().ok()
                } else {
                    private.as_ref().and_then(|key| key.parameters).and_then(|p| p.named_curve())
                }.ok_or("missing EC named curve")?;
                // SecretKey::from_sec1_der does not validate the optional curve OID.
                if private.as_ref().and_then(|key| key.parameters)
                    .is_some_and(|parameters| parameters.named_curve() != Some(oid))
                {
                    return Err("conflicting EC curve parameters".into());
                }
                match oid.to_string().as_str() {
                    $($oid => {
                        if private.is_some() {
                            let key = if let Some(info) = private_info {
                                $curve::SecretKey::try_from(info)
                                    .map_err(|error| error.to_string())?
                            } else {
                                $curve::SecretKey::from_sec1_der(bytes)
                                    .map_err(|error| error.to_string())?
                            };
                            let public = key.public_key();
                            Ok(Self::$variant { private: Some(key), public })
                        } else {
                            let public = $curve::PublicKey::from_public_key_der(bytes)
                                .map_err(|error| error.to_string())?;
                            Ok(Self::$variant { private: None, public })
                        }
                    }),+
                    _ => Err("unsupported EC curve".into()),
                }
            }

            pub fn is_private(&self) -> bool {
                match self { $(Self::$variant { private, .. } => private.is_some()),+ }
            }

            pub fn derive(&self, peer: &Self) -> Result<Vec<u8>, String> {
                match (self, peer) {
                    $((Self::$variant { private: Some(private), .. }, Self::$variant { public, .. }) => {
                        Ok($curve::ecdh::diffie_hellman(private.to_nonzero_scalar(), public.as_affine())
                            .raw_secret_bytes().to_vec())
                    }),+
                    _ => Err("ECDH requires a private key and a peer on the same curve".into()),
                }
            }

            pub fn curve_name(&self) -> &'static str {
                match self { $(Self::$variant { .. } => $name),+ }
            }

            pub fn to_der(&self, public_only: bool) -> Result<Vec<u8>, String> {
                match self {
                    $(Self::$variant { private, public } => {
                        if let Some(private) = private && !public_only {
                            return private.to_pkcs8_der()
                                .map(|document| document.as_bytes().to_vec())
                                .map_err(|error| error.to_string());
                        }
                        public.to_public_key_der()
                            .map(|document| document.as_bytes().to_vec())
                            .map_err(|error| error.to_string())
                    }),+
                }
            }

            pub fn public_point(&self) -> Vec<u8> {
                match self {
                    $(Self::$variant { public, .. } => public.to_encoded_point(false).as_bytes().to_vec()),+
                }
            }

            pub fn sign(&self, algorithm: &str, message: &[u8], seed: [u8; 32]) -> Result<Vec<u8>, String> {
                let digest = super::message_digest(algorithm, message)?;
                let mut random = ChaCha20Rng::from_seed(seed);
                match self {
                    $(Self::$variant { private, .. } => {
                        let private = private.as_ref().ok_or("private EC key required")?;
                        let signing = $curve::ecdsa::SigningKey::from_slice(&private.to_bytes())
                            .map_err(|error| error.to_string())?;
                        let digest = padded_digest(digest, private.to_bytes().len());
                        let signature: $curve::ecdsa::Signature = signing
                            .sign_prehash_with_rng(&mut random, &digest)
                            .map_err(|error| error.to_string())?;
                        Ok(signature.to_der().as_bytes().to_vec())
                    }),+
                }
            }

            pub fn verify(&self, algorithm: &str, message: &[u8], signature: &[u8]) -> Result<bool, String> {
                let digest = super::message_digest(algorithm, message)?;
                match self {
                    $(Self::$variant { public, .. } => {
                        let point = public.to_encoded_point(false);
                        let verifying = $curve::ecdsa::VerifyingKey::from_sec1_bytes(point.as_bytes())
                            .map_err(|error| error.to_string())?;
                        let Ok(signature) = $curve::ecdsa::Signature::from_der(signature) else {
                            return Ok(false);
                        };
                        let digest = padded_digest(digest, point.x().unwrap().len());
                        Ok(verifying.verify_prehash(&digest, &signature).is_ok())
                    }),+
                }
            }
        }
    };
}

ec_keys!(
    (P256, p256, "prime256v1", "P-256", "1.2.840.10045.3.1.7"),
    (P384, p384, "secp384r1", "P-384", "1.3.132.0.34"),
    (P521, p521, "secp521r1", "P-521", "1.3.132.0.35"),
);

fn padded_digest(digest: Vec<u8>, field_bytes: usize) -> Vec<u8> {
    // RustCrypto requires at least half a field element. Leading zeroes preserve
    // short digest integers (SHA-1 on P-384/P-521 and SHA-256 on P-521).
    if digest.len() >= field_bytes / 2 {
        return digest;
    }
    let mut padded = vec![0; field_bytes / 2 - digest.len()];
    padded.extend_from_slice(&digest);
    padded
}
