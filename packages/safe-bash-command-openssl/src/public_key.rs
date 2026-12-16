use crate::{RsaKey, message_digest, signature_digest, signatures::Key};
use digest::{DynDigest, InvalidBufferSize};
use rand_chacha::{
    ChaCha20Rng,
    rand_core::{RngCore, SeedableRng},
};
use rsa::{BigUint, Oaep, Pkcs1v15Encrypt, Pkcs1v15Sign, hazmat, traits::PublicKeyParts};
use safe_bash_checksum_engine::Digest;

// Adapt the shared checksum engine to RustCrypto's padding interface. RSA's
// OAEP API accepts only string labels; substitute the original binary label in
// its first hash update so OpenSSL's hex labels remain byte-exact.
#[derive(Clone)]
struct PaddingDigest {
    name: String,
    state: Digest,
    label: Option<Vec<u8>>,
}
impl PaddingDigest {
    fn new(name: &str, label: Option<Vec<u8>>) -> Result<Self, String> {
        if !["md5", "sha1", "sha256", "sha384", "sha512"].contains(&name) {
            return Err("unsupported digest".into());
        }
        Ok(Self {
            name: name.into(),
            state: Digest::checksum(name, 0).unwrap(),
            label,
        })
    }
}
impl DynDigest for PaddingDigest {
    fn update(&mut self, bytes: &[u8]) {
        self.state
            .update(self.label.take().as_deref().unwrap_or(bytes));
    }
    fn finalize_into(mut self, out: &mut [u8]) -> Result<(), InvalidBufferSize> {
        self.finalize_into_reset(out)
    }
    fn finalize_into_reset(&mut self, out: &mut [u8]) -> Result<(), InvalidBufferSize> {
        if out.len() != self.state.output_size {
            return Err(InvalidBufferSize);
        }
        std::mem::replace(&mut self.state, Digest::checksum(&self.name, 0).unwrap()).finish(out);
        Ok(())
    }
    fn reset(&mut self) {
        self.state = Digest::checksum(&self.name, 0).unwrap();
    }
    fn output_size(&self) -> usize {
        self.state.output_size
    }
    fn box_clone(&self) -> Box<dyn DynDigest> {
        Box::new(self.clone())
    }
}

#[derive(Default)]
pub struct Options<'a> {
    padding: &'a str,
    digest: &'a str,
    mgf: &'a str,
    oaep: &'a str,
    label: Vec<u8>,
    salt: &'a str,
    raw: bool,
}
impl<'a> Options<'a> {
    pub fn parse(options: &'a str) -> Result<Self, String> {
        let mut result = Self {
            padding: "pkcs1",
            salt: "auto",
            oaep: "sha1",
            ..Self::default()
        };
        for option in options.lines() {
            let (name, value) = option.split_once(':').ok_or("invalid public-key option")?;
            match name {
                "rsa_padding_mode" => result.padding = value,
                "digest" => result.digest = value,
                "rsa_mgf1_md" => result.mgf = value,
                "rsa_oaep_md" => result.oaep = value,
                "rsa_oaep_label" => {
                    if !value.len().is_multiple_of(2)
                        || !value.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        return Err("invalid OAEP label".into());
                    }
                    result.label = (0..value.len())
                        .step_by(2)
                        .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap())
                        .collect();
                }
                "rsa_pss_saltlen" => result.salt = value,
                "rawin" if value == "1" => result.raw = true,
                _ => return Err(format!("unsupported public-key option: {option}")),
            }
        }
        if !["pkcs1", "oaep", "pss", "none"].contains(&result.padding) {
            return Err("unsupported RSA padding mode".into());
        }
        for name in [result.digest, result.mgf, result.oaep]
            .into_iter()
            .filter(|s| !s.is_empty())
        {
            PaddingDigest::new(name, None)?;
        }
        Ok(result)
    }
    fn oaep(&self) -> Result<Oaep, String> {
        Ok(Oaep {
            digest: Box::new(PaddingDigest::new(self.oaep, Some(self.label.clone()))?),
            mgf_digest: Box::new(PaddingDigest::new(
                if self.mgf.is_empty() {
                    self.oaep
                } else {
                    self.mgf
                },
                None,
            )?),
            label: None,
        })
    }
    fn signature(&self, input: &[u8]) -> Result<(Pkcs1v15Sign, Vec<u8>), String> {
        let (padding, hashed) = signature_digest(self.digest, input)?;
        if self.raw {
            return Ok((padding, hashed));
        }
        if !self.digest.is_empty() && input.len() != hashed.len() {
            return Err("invalid digest length".into());
        }
        Ok((padding, input.to_vec()))
    }
    fn salt_len(
        &self,
        maximum: usize,
        digest: usize,
        verify: bool,
    ) -> Result<Option<usize>, String> {
        let length = match self.salt {
            "auto" | "-2" if verify => return Ok(None),
            "auto" | "max" | "-2" | "-3" => maximum,
            "digest" | "-1" => digest,
            value => value.parse().map_err(|_| "invalid PSS salt length")?,
        };
        if length > maximum {
            return Err("PSS salt exceeds key size".into());
        }
        Ok(Some(length))
    }
}

fn raw_rsa(
    key: &RsaKey,
    input: &[u8],
    private: bool,
    random: &mut ChaCha20Rng,
) -> Result<Vec<u8>, String> {
    let public = key.public_key();
    if input.len() > public.size() {
        return Err("RSA input exceeds key size".into());
    }
    let value = BigUint::from_bytes_be(input);
    if &value >= public.n() {
        return Err("RSA input exceeds modulus".into());
    }
    let result = if private {
        let RsaKey::Private(key) = key else {
            return Err("private RSA key required".into());
        };
        hazmat::rsa_decrypt_and_check(key.as_ref(), Some(random), &value)
    } else {
        hazmat::rsa_encrypt(public, &value)
    }
    .map_err(|error| error.to_string())?;
    let encoded = result.to_bytes_be();
    let mut output = vec![0; public.size()];
    output[public.size() - encoded.len()..].copy_from_slice(&encoded);
    Ok(output)
}

fn mgf1(name: &str, seed: &[u8], output: &mut [u8]) -> Result<(), String> {
    let size = message_digest(name, &[])?.len();
    for (counter, block) in output.chunks_mut(size).enumerate() {
        let digest = message_digest(name, &[seed, &(counter as u32).to_be_bytes()].concat())?;
        for (byte, mask) in block.iter_mut().zip(digest) {
            *byte ^= mask;
        }
    }
    Ok(())
}

// RFC 8017, EMSA-PSS. Keep digest and MGF1 independent, as OpenSSL permits;
// RustCrypto's Pss interface couples them. Private RSA uses its blinded primitive.
fn pss(
    key: &RsaKey,
    digest: &[u8],
    options: &Options<'_>,
    signature: Option<&[u8]>,
    random: &mut ChaCha20Rng,
) -> Result<Vec<u8>, String> {
    if options.digest.is_empty() {
        return Err("PSS requires a digest".into());
    }
    let bits = key.public_key().n().bits() - 1;
    let size = bits.div_ceil(8);
    let hash_size = message_digest(options.digest, &[])?.len();
    let maximum = size
        .checked_sub(hash_size + 2)
        .ok_or("key too small for PSS digest")?;
    let salt_len = options.salt_len(maximum, hash_size, signature.is_some())?;
    let mgf = if options.mgf.is_empty() {
        options.digest
    } else {
        options.mgf
    };
    let leading_mask = 0xff >> (size * 8 - bits);
    if let Some(signature) = signature {
        if signature.len() != key.public_key().size() {
            return Err("invalid signature".into());
        }
        let encoded = raw_rsa(key, signature, false, random)?;
        let (leading, encoded) = encoded.split_at(encoded.len() - size);
        if leading.iter().any(|&byte| byte != 0)
            || encoded[size - 1] != 0xbc
            || encoded[0] & !leading_mask != 0
        {
            return Err("invalid signature".into());
        }
        let (db, hash) = encoded[..size - 1].split_at(size - hash_size - 1);
        let mut db = db.to_vec();
        mgf1(mgf, hash, &mut db)?;
        db[0] &= leading_mask;
        let separator = db
            .iter()
            .position(|&byte| byte != 0)
            .ok_or("invalid signature")?;
        if db[separator] != 1 {
            return Err("invalid signature".into());
        }
        let salt = &db[separator + 1..];
        if salt_len.is_some_and(|length| salt.len() != length) {
            return Err("invalid signature".into());
        }
        let expected = message_digest(options.digest, &[&[0; 8], digest, salt].concat())?;
        if expected != hash {
            return Err("invalid signature".into());
        }
        return Ok(Vec::new());
    }
    let mut salt = vec![0; salt_len.unwrap()];
    random.fill_bytes(&mut salt);
    let hash = message_digest(options.digest, &[&[0; 8], digest, &salt].concat())?;
    let mut encoded = vec![0; size];
    let db_len = size - hash_size - 1;
    encoded[db_len - salt.len() - 1] = 1;
    encoded[db_len - salt.len()..db_len].copy_from_slice(&salt);
    mgf1(mgf, &hash, &mut encoded[..db_len])?;
    encoded[0] &= leading_mask;
    encoded[db_len..size - 1].copy_from_slice(&hash);
    encoded[size - 1] = 0xbc;
    raw_rsa(key, &encoded, true, random)
}

pub fn run(
    key: &Key,
    operation: u32,
    input: &[u8],
    signature: &[u8],
    options: &str,
    entropy: [u8; 32],
) -> Result<(bool, Vec<u8>), String> {
    let controls = options;
    let options = Options::parse(controls)?;
    for control in controls.lines() {
        let name = control.split_once(':').unwrap().0;
        let allowed = match name {
            "rawin" | "digest" => matches!(operation, 0 | 1) || operation == 4 && name == "digest",
            "rsa_padding_mode" => operation <= 4,
            "rsa_pss_saltlen" => operation <= 1 && options.padding == "pss",
            "rsa_mgf1_md" => operation <= 3 && matches!(options.padding, "pss" | "oaep"),
            "rsa_oaep_md" | "rsa_oaep_label" => {
                matches!(operation, 2 | 3) && options.padding == "oaep"
            }
            _ => false,
        };
        if !allowed || name.starts_with("rsa_") && !matches!(key, Key::Rsa(_)) {
            return Err(format!("control is not valid for this operation: {name}"));
        }
    }
    let mut random = ChaCha20Rng::from_seed(entropy);
    if operation == 5 {
        let Key::Ec(key) = key else {
            return Err("ECDH requires an EC key".into());
        };
        let peer = Key::parse(input, input.len(), 0..=input.len() * 8)?;
        if peer.is_private() {
            return Err("peer key must be public".into());
        }
        let Key::Ec(peer) = &peer else {
            return Err("ECDH requires an EC peer key".into());
        };
        return key.derive(peer).map(|bytes| (true, bytes));
    }
    let Key::Rsa(rsa) = key else {
        if options.padding != "pkcs1"
            || !options.mgf.is_empty()
            || !options.label.is_empty()
            || options.salt != "auto"
        {
            return Err("RSA controls require an RSA key".into());
        }
        let digest = if options.raw { options.digest } else { "none" };
        return match operation {
            0 => key.sign(digest, input, entropy).map(|bytes| (true, bytes)),
            1 => key
                .verify(digest, input, signature)
                .map(|valid| (valid, Vec::new())),
            _ => Err("operation requires an RSA key".into()),
        };
    };
    if operation == 0 || operation == 1 {
        let (padding, digest) = options.signature(input)?;
        if options.padding == "pss" {
            let result = pss(
                rsa,
                &digest,
                &options,
                (operation == 1).then_some(signature),
                &mut random,
            );
            return if operation == 1 {
                Ok((result.is_ok(), Vec::new()))
            } else {
                result.map(|bytes| (true, bytes))
            };
        }
        if options.padding == "none" {
            if !options.digest.is_empty() || options.raw || input.len() != rsa.public_key().size() {
                return Err("raw RSA requires a key-sized input without a digest".into());
            }
            return if operation == 0 {
                raw_rsa(rsa, input, true, &mut random).map(|bytes| (true, bytes))
            } else {
                Ok((
                    raw_rsa(rsa, signature, false, &mut random).is_ok_and(|value| value == input),
                    Vec::new(),
                ))
            };
        }
        if options.padding != "pkcs1" {
            return Err("invalid signature padding".into());
        }
        return if operation == 0 {
            let RsaKey::Private(key) = rsa else {
                return Err("private RSA key required".into());
            };
            key.sign_with_rng(&mut random, padding, &digest)
                .map(|bytes| (true, bytes))
                .map_err(|error| error.to_string())
        } else {
            Ok((
                rsa.public_key().verify(padding, &digest, signature).is_ok(),
                Vec::new(),
            ))
        };
    }
    let output = match (operation, options.padding) {
        (2, "pkcs1") => rsa
            .public_key()
            .encrypt(&mut random, Pkcs1v15Encrypt, input)
            .map_err(|error| error.to_string())?,
        (2, "oaep") => rsa
            .public_key()
            .encrypt(&mut random, options.oaep()?, input)
            .map_err(|error| error.to_string())?,
        (3, "pkcs1" | "oaep") => {
            let RsaKey::Private(key) = rsa else {
                return Err("private RSA key required".into());
            };
            if options.padding == "oaep" {
                key.decrypt_blinded(&mut random, options.oaep()?, input)
            } else {
                key.decrypt_blinded(&mut random, Pkcs1v15Encrypt, input)
            }
            .map_err(|_| "RSA decryption failed")?
        }
        (2..=4, "none") => {
            if input.len() != rsa.public_key().size() {
                return Err("raw RSA requires a key-sized input".into());
            }
            raw_rsa(rsa, input, operation == 3, &mut random)?
        }
        (4, "pkcs1") => {
            if input.len() != rsa.public_key().size() {
                return Err("invalid signature".into());
            }
            let encoded = raw_rsa(rsa, input, false, &mut random)?;
            if !encoded.starts_with(&[0, 1]) {
                return Err("invalid signature padding".into());
            }
            let separator = encoded[2..]
                .iter()
                .position(|&byte| byte != 0xff)
                .map(|n| n + 2)
                .ok_or("invalid signature padding")?;
            if separator < 10 || encoded[separator] != 0 {
                return Err("invalid signature padding".into());
            }
            let data = &encoded[separator + 1..];
            let (padding, digest) = signature_digest(options.digest, &[])?;
            if !options.digest.is_empty()
                && (data.len() != padding.prefix.len() + digest.len()
                    || !data.starts_with(&padding.prefix))
            {
                return Err("signature digest does not match".into());
            }
            data[padding.prefix.len()..].to_vec()
        }
        _ => return Err("unsupported operation or padding".into()),
    };
    Ok((true, output))
}
