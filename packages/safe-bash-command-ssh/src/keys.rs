#[cfg(target_arch = "wasm32")]
getrandom::register_custom_getrandom!(no_ambient_random);
#[cfg(target_arch = "wasm32")]
fn no_ambient_random(_: &mut [u8]) -> Result<(), getrandom::Error> { Err(getrandom::Error::UNSUPPORTED) }

use rand_chacha::{ChaCha20Rng, rand_core::{RngCore, SeedableRng}};
use signature::{RandomizedSigner, SignatureEncoding};
use serde::Deserialize;
use serde_json::{Value, json};
use ssh_key::{Algorithm, EcdsaCurve, PrivateKey, PublicKey, HashAlg, LineEnding, Cipher, Kdf, private::RsaKeypair};
use zeroize::{Zeroize, Zeroizing};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    action: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    key_type: String,
    #[serde(default)]
    bits: usize,
    #[serde(default)]
    password: String,
    new_password: Option<String>,
    comment: Option<String>,
    #[serde(default = "default_rounds")]
    rounds: u32,
    #[serde(default)]
    payload: Vec<u8>,
    #[serde(default)]
    namespace: String,
    hash: Option<String>,
}
fn default_rounds() -> u32 { 16 }
impl Drop for Request {
    fn drop(&mut self) {
        self.key.zeroize();
        self.password.zeroize();
        self.new_password.zeroize();
    }
}
fn public_result(key: &PublicKey) -> Result<Value, Box<dyn std::error::Error>> {
    let bits = match key.key_data() {
        ssh_key::public::KeyData::Rsa(rsa) => {
            let bytes = rsa.n.as_positive_bytes().ok_or("invalid RSA modulus")?;
            bytes.len() * 8 - bytes[0].leading_zeros() as usize
        },
        ssh_key::public::KeyData::Ecdsa(ecdsa) => match ecdsa.curve() {
            EcdsaCurve::NistP256 => 256,
            EcdsaCurve::NistP384 => 384,
            EcdsaCurve::NistP521 => 521,
        },
        _ => 256,
    };
    let algorithm = match key.algorithm() {
        Algorithm::Rsa {..} => "RSA",
        Algorithm::Ecdsa {..} => "ECDSA",
        Algorithm::Ed25519 => "ED25519",
        _ => return Err("unsupported key algorithm".into()),
    };
    Ok(json!({"publicKey": key.to_openssh()? + "\n", "fingerprint": key.fingerprint(HashAlg::Sha256).to_string(), "comment": key.comment(), "bits": bits, "algorithm": algorithm}))
}
fn parse_private_key(pem: &str) -> Result<PrivateKey, Box<dyn std::error::Error>> {
    let key = PrivateKey::from_openssh(pem)?;
    // ssh-key 0.6 accepts fixed-size fields without consuming their declared length.
    // Re-encoding preserves the check integers, ciphertext and padding, and exposes
    // any ignored length or container bytes. Armor wrapping is insignificant.
    let encoded = key.to_openssh(LineEnding::LF)?;
    if pem.bytes().filter(|b| !b.is_ascii_whitespace())
        .ne(encoded.bytes().filter(|b| !b.is_ascii_whitespace())) {
        return Err("invalid OpenSSH private key encoding".into());
    }
    Ok(key)
}
fn execute(input: &[u8]) -> Result<Value, Box<dyn std::error::Error>> {
    let seed: [u8; 32] = input.get(..32).ok_or("missing entropy")?.try_into()?;
    let mut rng = ChaCha20Rng::from_seed(seed);
    let request: Request = serde_json::from_slice(&input[32..])?;
    if !(1..=64).contains(&request.rounds) { return Err("bcrypt rounds must be between 1 and 64".into()); }
    if request.action == "certificate" {
        let certificate = ssh_key::Certificate::from_openssh(&request.key)?;
        certificate.verify_signature()?;
        return public_result(&PublicKey::from(certificate.public_key().clone()));
    }
    if request.action == "signature" || request.action == "verify" {
        let signature = ssh_key::SshSig::from_pem(&request.key)?;
        let public_key = PublicKey::from(signature.public_key().clone());
        if request.action == "verify" { public_key.verify(&request.namespace, &request.payload, &signature)?; }
        let mut result = public_result(&public_key)?;
        result["namespace"] = json!(signature.namespace());
        return Ok(result);
    }
    if request.action == "fingerprint" {
        if let Ok(key) = PublicKey::from_openssh(&request.key) { return public_result(&key); }
        return public_result(parse_private_key(&request.key)?.public_key());
    }
    let mut encrypted = false;
    let mut key = if request.action == "generate" {
        match request.key_type.as_str() {
            "rsa" => {
                let bits = if request.bits == 0 { 3072 } else { request.bits };
                if !(2048..=4096).contains(&bits) { return Err("RSA bits must be between 2048 and 4096".into()); }
                PrivateKey::new(RsaKeypair::random(&mut rng, bits)?.into(), "")?
            },
            "ecdsa" => PrivateKey::random(&mut rng, Algorithm::Ecdsa {curve: match request.bits {
                0 | 256 => EcdsaCurve::NistP256,
                384 => EcdsaCurve::NistP384,
                521 => EcdsaCurve::NistP521,
                _ => return Err("ECDSA bits must be 256, 384 or 521".into()),
            }})?,
            "ed25519" => PrivateKey::new(ssh_key::private::Ed25519Keypair::from(ssh_key::private::Ed25519PrivateKey::try_from(seed.as_slice())?).into(), "")?,
            "ed25519-sk" | "ecdsa-sk" => return Err("security-key generation requires a hardware authenticator, unavailable in the sandbox".into()),
            _ => return Err("unsupported key type".into()),
        }
    } else {
        let key = parse_private_key(&request.key)?;
        if let Kdf::Bcrypt { rounds, .. } = key.kdf() && !(1..=64).contains(rounds) {
            return Err("encrypted key exceeds bcrypt limit of 64 rounds".into());
        }
        encrypted = key.is_encrypted();
        if encrypted { key.decrypt(&request.password)? } else { key }
    };
    if let Some(comment) = &request.comment { key.set_comment(comment); }
    let mut result = public_result(key.public_key())?;
    if request.action == "sign" {
        let hash = match request.hash.as_deref().unwrap_or("sha512") {
            "sha256" => HashAlg::Sha256,
            "sha512" => HashAlg::Sha512,
            _ => return Err("unsupported SSHSIG hash algorithm".into()),
        };
        let message = ssh_key::SshSig::signed_data(&request.namespace, hash, &request.payload)?;
        // RSA blinding and P-521 nonces consume the supplied host entropy.
        let signature = match key.key_data() {
            ssh_key::private::KeypairData::Rsa(pair) => {
                // ssh-key 0.6's conversion repeats p instead of using q.
                let private = rsa::RsaPrivateKey::from_components(
                    (&pair.public.n).try_into()?, (&pair.public.e).try_into()?,
                    (&pair.private.d).try_into()?,
                    vec![(&pair.private.p).try_into()?, (&pair.private.q).try_into()?],
                )?;
                let signer = rsa::pkcs1v15::SigningKey::<sha2::Sha512>::new(private);
                ssh_key::Signature::new(Algorithm::Rsa {hash: Some(HashAlg::Sha512)}, signer.try_sign_with_rng(&mut rng, &message)?.to_vec())?
            },
            ssh_key::private::KeypairData::Ecdsa(ssh_key::private::EcdsaKeypair::NistP521 {private, ..}) => {
                let signer = p521::ecdsa::SigningKey::from_slice(private.as_ref())?;
                let signature: p521::ecdsa::Signature = signer.try_sign_with_rng(&mut rng, &message)?;
                signature.try_into()?
            },
            _ => key.sign(&request.namespace, hash, &request.payload)?.signature().clone(),
        };
        result["signature"] = json!(ssh_key::SshSig::new(key.public_key().key_data().clone(), &request.namespace, hash, signature)?.to_pem(LineEnding::LF)?);
    } else if request.action != "public" {
        let password = request.new_password.as_deref().unwrap_or(if encrypted { &request.password } else { "" });
        if !password.is_empty() {
            let mut salt = vec![0; 16];
            rng.fill_bytes(&mut salt);
            key = key.encrypt_with(Cipher::Aes256Ctr, Kdf::Bcrypt {salt, rounds: request.rounds}, rng.next_u32(), password)?;
        }
        result["privateKey"] = json!(key.to_openssh(LineEnding::LF)?.as_str());
    }
    Ok(result)
}

// The command owns the input/output buffer; clearing it also erases decrypted keys.
#[unsafe(no_mangle)]
pub extern "C" fn keys_create(length: usize) -> *mut Vec<u8> { Box::into_raw(Box::new(vec![0; length])) }
/// # Safety
/// `buffer` must be a live buffer returned by `keys_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn keys_data(buffer: *mut Vec<u8>) -> *mut u8 { unsafe { (*buffer).as_mut_ptr() } }
/// # Safety
/// `buffer` must be a live buffer returned by `keys_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn keys_length(buffer: *mut Vec<u8>) -> usize { unsafe { (*buffer).len() } }
/// # Safety
/// `buffer` must be a live buffer returned by `keys_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn keys_run(buffer: *mut Vec<u8>) -> bool {
    let buffer = unsafe { &mut *buffer };
    let input = Zeroizing::new(std::mem::take(buffer));
    let result = execute(&input);
    match result {
        Ok(mut result) => {
            *buffer = serde_json::to_vec(&result).expect("serializable key result");
            if let Some(Value::String(key)) = result.get_mut("privateKey") { key.zeroize(); }
            true
        },
        Err(error) => { *buffer = error.to_string().into_bytes(); false },
    }
}
/// # Safety
/// `buffer` must be a live buffer returned by `keys_create`, destroyed exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn keys_destroy(buffer: *mut Vec<u8>) {
    let mut buffer = unsafe { Box::from_raw(buffer) };
    buffer.zeroize();
}
