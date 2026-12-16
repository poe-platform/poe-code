use crate::{EcKey, RsaKey, signatures::Key};
use base64ct::{Base64, Encoding};
use der::{
    Decode, Encode,
    asn1::{AnyRef, BitStringRef, ObjectIdentifier, OctetStringRef, UintRef},
};
use num_bigint_dig::{BigUint, RandBigInt, prime::probably_prime};
use rand_chacha::{
    ChaCha20Rng,
    rand_core::{RngCore, SeedableRng},
};
use rsa::pkcs8::{AlgorithmIdentifierRef, PrivateKeyInfo, SubjectPublicKeyInfoRef};

const DH_OID: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.3.1");
const DSA_OID: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.10040.4.1");
const ED448_OID: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.101.113");
const ED25519_OID: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.101.112");
// RFC 7919 FFDHE and RFC 3526 MODP parameters, encoded as PKCS#3.
const GROUPS: &[(&str, &[u8])] = &[
    ("ffdhe2048", include_bytes!("dh-groups/ffdhe2048.der")),
    ("ffdhe3072", include_bytes!("dh-groups/ffdhe3072.der")),
    ("ffdhe4096", include_bytes!("dh-groups/ffdhe4096.der")),
    ("modp_2048", include_bytes!("dh-groups/modp_2048.der")),
    ("modp_3072", include_bytes!("dh-groups/modp_3072.der")),
    ("modp_4096", include_bytes!("dh-groups/modp_4096.der")),
];

#[derive(der::Sequence)]
struct DhParameters<'a> {
    p: UintRef<'a>,
    g: UintRef<'a>,
    private_length: Option<u32>,
}
#[derive(der::Sequence)]
struct DsaParameters<'a> {
    p: UintRef<'a>,
    q: UintRef<'a>,
    g: UintRef<'a>,
}
#[derive(der::Sequence)]
struct DsaPrivate<'a> {
    version: u8,
    p: UintRef<'a>,
    q: UintRef<'a>,
    g: UintRef<'a>,
    y: UintRef<'a>,
    x: UintRef<'a>,
}

fn integer(bytes: &[u8]) -> Result<Vec<u8>, String> {
    UintRef::new(bytes)
        .and_then(|n| n.to_der())
        .map_err(|error| error.to_string())
}
fn private_der(
    oid: ObjectIdentifier,
    parameters: Option<&[u8]>,
    secret: &[u8],
) -> Result<Vec<u8>, String> {
    PrivateKeyInfo::new(
        AlgorithmIdentifierRef {
            oid,
            parameters: parameters
                .map(AnyRef::from_der)
                .transpose()
                .map_err(|error| error.to_string())?,
        },
        secret,
    )
    .to_der()
    .map_err(|error| error.to_string())
}
fn public_der(
    oid: ObjectIdentifier,
    parameters: Option<&[u8]>,
    public: &[u8],
) -> Result<Vec<u8>, String> {
    SubjectPublicKeyInfoRef {
        algorithm: AlgorithmIdentifierRef {
            oid,
            parameters: parameters
                .map(AnyRef::from_der)
                .transpose()
                .map_err(|error| error.to_string())?,
        },
        subject_public_key: BitStringRef::from_bytes(public).map_err(|error| error.to_string())?,
    }
    .to_der()
    .map_err(|error| error.to_string())
}

// A single bounded candidate budget covers both primes and the generator search.
fn candidate(
    random: &mut ChaCha20Rng,
    bits: usize,
    remaining: &mut usize,
) -> Result<BigUint, String> {
    *remaining = remaining
        .checked_sub(1)
        .ok_or("parameter generation exceeds work limit")?;
    Ok(random.gen_biguint(bits) | (BigUint::from(1u8) << (bits - 1)) | BigUint::from(1u8))
}
fn prime(random: &mut ChaCha20Rng, bits: usize, remaining: &mut usize) -> Result<BigUint, String> {
    loop {
        let n = candidate(random, bits, remaining)?;
        if probably_prime(&n, 64) {
            return Ok(n);
        }
    }
}

pub fn generate(
    input: &[u8],
    options: &str,
    max_bits: usize,
    max_iterations: usize,
    seed: [u8; 32],
) -> Result<Vec<u8>, String> {
    let mut lines = options.lines();
    let algorithm = lines.next().ok_or("missing key algorithm")?;
    let parameters_only = lines.next() == Some("parameters");
    let mut bits = 2048usize;
    let mut qbits = 256usize;
    let mut exponent = 65537u64;
    let mut generator = 2u32;
    let mut curve = "prime256v1";
    let mut group = None;
    for option in lines {
        let (name, value) = option.split_once(':').ok_or("invalid key option")?;
        match (algorithm, name) {
            ("RSA", "rsa_keygen_bits")
            | ("DSA", "dsa_paramgen_bits")
            | ("DH", "dh_paramgen_prime_len") => {
                bits = value.parse::<usize>().map_err(|error| error.to_string())?
            }
            ("RSA", "rsa_keygen_pubexp") => {
                exponent = value.parse::<u64>().map_err(|error| error.to_string())?
            }
            ("RSA", "rsa_keygen_primes") if value == "2" => {}
            ("EC", "ec_paramgen_curve") => curve = value,
            ("EC", "ec_param_enc") if value == "named_curve" => {}
            ("DH", "group" | "dh_param") => group = Some(value),
            ("DH", "dh_paramgen_generator") => {
                generator = value.parse::<u32>().map_err(|error| error.to_string())?
            }
            ("DSA", "dsa_paramgen_q_bits") => {
                qbits = value.parse::<usize>().map_err(|error| error.to_string())?
            }
            _ => return Err(format!("unsupported key option: {option}")),
        }
    }
    let mut random = ChaCha20Rng::from_seed(seed);
    if algorithm == "RSA" {
        if parameters_only {
            return Err("RSA does not support parameter generation".into());
        }
        if !(512..=max_bits).contains(&bits) || !bits.is_multiple_of(8) {
            return Err(format!(
                "RSA size must be a multiple of 8 from 512 to {max_bits}"
            ));
        }
        if exponent < 3 || exponent.is_multiple_of(2) {
            return Err("RSA public exponent must be an odd integer at least 3".into());
        }
        return RsaKey::Private(Box::new(
            rsa::RsaPrivateKey::new_with_exp(&mut random, bits, &BigUint::from(exponent))
                .map_err(|error| error.to_string())?,
        ))
        .to_der(false);
    }
    if algorithm == "EC" || !input.is_empty() && ObjectIdentifier::from_der(input).is_ok() {
        let name = if input.is_empty() {
            curve
        } else {
            match ObjectIdentifier::from_der(input)
                .map_err(|error| error.to_string())?
                .to_string()
                .as_str()
            {
                "1.2.840.10045.3.1.7" => "prime256v1",
                "1.3.132.0.34" => "secp384r1",
                "1.3.132.0.35" => "secp521r1",
                _ => return Err("unsupported EC curve".into()),
            }
        };
        if parameters_only {
            let oid = match name {
                "prime256v1" | "P-256" => "1.2.840.10045.3.1.7",
                "secp384r1" | "P-384" => "1.3.132.0.34",
                "secp521r1" | "P-521" => "1.3.132.0.35",
                _ => return Err("unsupported EC curve".into()),
            };
            return ObjectIdentifier::new_unwrap(oid)
                .to_der()
                .map_err(|error| error.to_string());
        }
        return EcKey::generate(name, seed)?.to_der(false);
    }
    if matches!(algorithm, "ED448" | "ED25519") {
        if parameters_only {
            return Err(format!("{algorithm} does not support parameter generation"));
        }
        let mut secret = vec![0; if algorithm == "ED448" { 57 } else { 32 }];
        random.fill_bytes(&mut secret);
        let inner = OctetStringRef::new(&secret)
            .and_then(|v| v.to_der())
            .map_err(|error| error.to_string())?;
        let result = private_der(
            if algorithm == "ED448" {
                ED448_OID
            } else {
                ED25519_OID
            },
            None,
            &inner,
        );
        secret.fill(0);
        return result;
    }
    let parameters = if !input.is_empty() {
        FiniteField::parameters(input)?
    } else if algorithm == "DH" && group.is_some() {
        let bytes = GROUPS
            .iter()
            .find(|(name, _)| Some(*name) == group)
            .ok_or("unsupported DH group")?
            .1;
        FiniteField::parameters(bytes)?
    } else if matches!(algorithm, "DH" | "DSA") {
        if !parameters_only {
            return Err("key generation requires a parameter file or named group".into());
        }
        if !(512..=max_bits).contains(&bits) || !bits.is_multiple_of(64) {
            return Err(format!(
                "parameter size must be a multiple of 64 from 512 to {max_bits}"
            ));
        }
        let mut remaining = max_iterations;
        let (p, q, g) = if algorithm == "DSA" {
            if ![160, 224, 256].contains(&qbits) || qbits >= bits {
                return Err("unsupported DSA subgroup size".into());
            }
            let q = prime(&mut random, qbits, &mut remaining)?;
            let two_q = &q << 1;
            let p = loop {
                let n = candidate(&mut random, bits, &mut remaining)?;
                let p = &n - &n % &two_q + BigUint::from(1u8);
                if p.bits() == bits && probably_prime(&p, 64) {
                    break p;
                }
            };
            let e = (&p - BigUint::from(1u8)) / &q;
            let mut h = BigUint::from(2u8);
            let g = loop {
                remaining = remaining
                    .checked_sub(1)
                    .ok_or("parameter generation exceeds work limit")?;
                let g = h.modpow(&e, &p);
                if g > BigUint::from(1u8) {
                    break g;
                }
                h += BigUint::from(1u8);
            };
            (p, Some(q), g)
        } else {
            if ![2, 3, 5].contains(&generator) {
                return Err("DH generator must be 2, 3 or 5".into());
            }
            let p = loop {
                let q = prime(&mut random, bits - 1, &mut remaining)?;
                let p = (&q << 1) + BigUint::from(1u8);
                let residue = if generator == 2 {
                    &p % BigUint::from(24u8) == BigUint::from(11u8)
                } else if generator == 5 {
                    [BigUint::from(3u8), BigUint::from(7u8)].contains(&(&p % BigUint::from(10u8)))
                } else {
                    true
                };
                if residue && probably_prime(&p, 64) {
                    break p;
                }
            };
            (p, None, BigUint::from(generator))
        };
        FiniteField {
            p,
            q,
            g,
            private_length: None,
        }
    } else {
        return Err(format!("unsupported key algorithm: {algorithm}"));
    };
    if parameters.p.bits() > max_bits {
        return Err("parameters exceed maximum key size".into());
    }
    parameters.validate()?;
    if !input.is_empty()
        && !GROUPS.iter().any(|(_, bytes)| *bytes == input)
        && (!probably_prime(&parameters.p, 64)
            || parameters
                .q
                .as_ref()
                .is_some_and(|q| !probably_prime(q, 64)))
    {
        return Err("parameters are not prime".into());
    }
    let encoded = parameters.encode()?;
    if parameters_only {
        return Ok(encoded);
    }
    let upper = parameters
        .q
        .as_ref()
        .cloned()
        .unwrap_or_else(|| &parameters.p - BigUint::from(1u8));
    let upper = if let Some(length) = parameters.private_length {
        upper.min(BigUint::from(1u8) << length as usize)
    } else {
        upper
    };
    let x = random.gen_biguint_range(&BigUint::from(2u8), &upper);
    private_der(
        parameters.oid(),
        Some(&encoded),
        &integer(&x.to_bytes_be())?,
    )
}

struct FiniteField {
    p: BigUint,
    q: Option<BigUint>,
    g: BigUint,
    private_length: Option<u32>,
}
impl FiniteField {
    fn parameters(bytes: &[u8]) -> Result<Self, String> {
        if let Ok(p) = DhParameters::from_der(bytes) {
            return Ok(Self {
                p: BigUint::from_bytes_be(p.p.as_bytes()),
                q: None,
                g: BigUint::from_bytes_be(p.g.as_bytes()),
                private_length: p.private_length,
            });
        }
        let p = DsaParameters::from_der(bytes).map_err(|error| error.to_string())?;
        Ok(Self {
            p: BigUint::from_bytes_be(p.p.as_bytes()),
            q: Some(BigUint::from_bytes_be(p.q.as_bytes())),
            g: BigUint::from_bytes_be(p.g.as_bytes()),
            private_length: None,
        })
    }
    fn oid(&self) -> ObjectIdentifier {
        if self.q.is_some() { DSA_OID } else { DH_OID }
    }
    fn validate(&self) -> Result<(), String> {
        if self.p.bits() > 8192 {
            return Err("finite-field parameters exceed 8192 bits".into());
        }
        let one = BigUint::from(1u8);
        if self.p < BigUint::from(5u8)
            || self.g <= one
            || self.g >= &self.p - &one
            || (&self.p % BigUint::from(2u8)) == BigUint::from(0u8)
        {
            return Err("invalid finite-field parameters".into());
        }
        if let Some(q) = &self.q
            && (q <= &one
                || q >= &self.p
                || (&self.p - &one) % q != BigUint::from(0u8)
                || self.g.modpow(q, &self.p) != one)
        {
            return Err("invalid DSA parameters".into());
        }
        if self
            .private_length
            .is_some_and(|n| n < 2 || n as usize > self.p.bits())
        {
            return Err("invalid DH private length".into());
        }
        Ok(())
    }
    fn encode(&self) -> Result<Vec<u8>, String> {
        let p = self.p.to_bytes_be();
        let g = self.g.to_bytes_be();
        let p = UintRef::new(&p).map_err(|error| error.to_string())?;
        let g = UintRef::new(&g).map_err(|error| error.to_string())?;
        if let Some(q) = &self.q {
            DsaParameters {
                p,
                q: UintRef::new(&q.to_bytes_be()).map_err(|error| error.to_string())?,
                g,
            }
            .to_der()
            .map_err(|error| error.to_string())
        } else {
            DhParameters {
                p,
                g,
                private_length: self.private_length,
            }
            .to_der()
            .map_err(|error| error.to_string())
        }
    }
}

struct Document {
    algorithm: &'static str,
    private: Option<Vec<u8>>,
    public: Vec<u8>,
    traditional: Option<Vec<u8>>,
    text: String,
    modulus: Option<BigUint>,
}
fn bytes_text(text: &mut String, label: &str, bytes: &[u8]) {
    text.push_str(label);
    text.push('\n');
    for (index, chunk) in bytes.chunks(15).enumerate() {
        text.push_str("    ");
        for (i, byte) in chunk.iter().enumerate() {
            if i > 0 {
                text.push(':');
            }
            text.push_str(&format!("{byte:02x}"));
        }
        if (index + 1) * 15 < bytes.len() {
            text.push(':');
        }
        text.push('\n');
    }
}
fn number_text(text: &mut String, label: &str, number: &BigUint) {
    let mut bytes = number.to_bytes_be();
    if bytes.len() <= 8 {
        text.push_str(&format!(
            "{label} {} (0x{})\n",
            number,
            number.to_str_radix(16)
        ));
    } else {
        if bytes[0] & 0x80 != 0 {
            bytes.insert(0, 0);
        }
        bytes_text(text, label, &bytes);
    }
}
fn pem(label: &str, bytes: &[u8]) -> Vec<u8> {
    let encoded = Base64::encode_string(bytes);
    let mut result = format!("-----BEGIN {label}-----\n");
    for chunk in encoded.as_bytes().chunks(64) {
        result.push_str(std::str::from_utf8(chunk).unwrap());
        result.push('\n');
    }
    result.push_str(&format!("-----END {label}-----\n"));
    result.into_bytes()
}

impl Document {
    fn parse(bytes: &[u8], public_only: bool) -> Result<Self, String> {
        let private_info = if public_only {
            None
        } else {
            crate::pkcs8::decode(bytes).ok()
        };
        let public_info = if public_only {
            SubjectPublicKeyInfoRef::from_der(bytes).ok()
        } else {
            None
        };
        let algorithm = private_info
            .as_ref()
            .map(|i| i.algorithm)
            .or_else(|| public_info.as_ref().map(|i| i.algorithm));
        if let Some(algorithm) = algorithm
            && [DH_OID, DSA_OID].contains(&algorithm.oid)
        {
            let params = algorithm
                .parameters
                .ok_or("missing finite-field parameters")?
                .to_der()
                .map_err(|error| error.to_string())?;
            let parameters = FiniteField::parameters(&params)?;
            parameters.validate()?;
            if !GROUPS.iter().any(|(_, bytes)| *bytes == params)
                && (!probably_prime(&parameters.p, 64) || parameters.q.as_ref().is_some_and(|q| !probably_prime(q, 64))) {
                return Err("parameters are not prime".into());
            }
            if parameters.oid() != algorithm.oid {
                return Err("invalid key parameters".into());
            }
            let x = private_info
                .as_ref()
                .map(|info| {
                    UintRef::from_der(info.private_key)
                        .map(|n| BigUint::from_bytes_be(n.as_bytes()))
                })
                .transpose()
                .map_err(|error| error.to_string())?;
            let y = if let Some(x) = &x {
                let upper = parameters.q.as_ref().unwrap_or(&parameters.p);
                if x < &BigUint::from(1u8) || x >= upper {
                    return Err("invalid private key".into());
                }
                parameters.g.modpow(x, &parameters.p)
            } else {
                let encoded = public_info
                    .as_ref()
                    .and_then(|i| i.subject_public_key.as_bytes())
                    .ok_or("missing public key")?;
                BigUint::from_bytes_be(
                    UintRef::from_der(encoded)
                        .map_err(|error| error.to_string())?
                        .as_bytes(),
                )
            };
            if y <= BigUint::from(1u8) || y >= &parameters.p - BigUint::from(1u8) {
                return Err("invalid public key".into());
            }
            if parameters.q.as_ref().is_some_and(|q| y.modpow(q, &parameters.p) != BigUint::from(1u8)) {
                return Err("invalid DSA public key".into());
            }
            let public = public_der(algorithm.oid, Some(&params), &integer(&y.to_bytes_be())?)?;
            let dsa = parameters.q.is_some();
            let mut text = format!(
                "{}{}-Key: ({} bit)\n",
                if dsa { "" } else { "DH " },
                if x.is_some() { "Private" } else { "Public" },
                parameters.p.bits()
            );
            if let Some(x) = &x {
                number_text(&mut text, if dsa { "priv:" } else { "private-key:" }, x);
            }
            number_text(&mut text, if dsa { "pub: " } else { "public-key:" }, &y);
            if let Some((name, _)) = GROUPS.iter().find(|(_, bytes)| *bytes == params) {
                text.push_str(&format!("GROUP: {name}\n"));
            } else {
                number_text(&mut text, if dsa { "P:   " } else { "P:" }, &parameters.p);
                if let Some(q) = &parameters.q {
                    number_text(&mut text, "Q:   ", q);
                }
                number_text(&mut text, if dsa { "G:   " } else { "G:" }, &parameters.g);
            }
            let traditional = if let (Some(x), Some(q)) = (&x, &parameters.q) {
                Some(
                    DsaPrivate {
                        version: 0,
                        p: UintRef::new(&parameters.p.to_bytes_be())
                            .map_err(|error| error.to_string())?,
                        q: UintRef::new(&q.to_bytes_be()).map_err(|error| error.to_string())?,
                        g: UintRef::new(&parameters.g.to_bytes_be())
                            .map_err(|error| error.to_string())?,
                        y: UintRef::new(&y.to_bytes_be()).map_err(|error| error.to_string())?,
                        x: UintRef::new(&x.to_bytes_be()).map_err(|error| error.to_string())?,
                    }
                    .to_der()
                    .map_err(|error| error.to_string())?,
                )
            } else {
                None
            };
            return Ok(Self {
                algorithm: if dsa { "DSA" } else { "DH" },
                private: x.map(|_| bytes.to_vec()),
                public,
                traditional,
                text,
                modulus: None,
            });
        }
        if let Some(algorithm) = algorithm
            && algorithm.oid == ED448_OID
        {
            if algorithm.parameters.is_some() {
                return Err("invalid Ed448 parameters".into());
            }
            let secret = private_info
                .as_ref()
                .map(|i| OctetStringRef::from_der(i.private_key).map(|b| b.as_bytes()))
                .transpose()
                .map_err(|error| error.to_string())?;
            let public = if let Some(secret) = secret {
                ed448_goldilocks_plus::SigningKey::try_from(secret)
                    .map_err(|error| error.to_string())?
                    .verifying_key()
                    .to_bytes()
                    .to_vec()
            } else {
                let bytes: [u8; 57] = public_info
                    .as_ref()
                    .and_then(|i| i.subject_public_key.as_bytes())
                    .ok_or("missing Ed448 public key")?
                    .try_into()
                    .map_err(|_| "invalid Ed448 public key length")?;
                ed448_goldilocks_plus::VerifyingKey::from_bytes(&bytes)
                    .map_err(|error| error.to_string())?
                    .to_bytes()
                    .to_vec()
            };
            if private_info.as_ref().and_then(|i| i.public_key).is_some_and(|provided| provided != public) {
                return Err("Ed448 public key does not match private seed".into());
            }
            let mut text = format!(
                "ED448 {}-Key:\n",
                if secret.is_some() {
                    "Private"
                } else {
                    "Public"
                }
            );
            if let Some(secret) = secret {
                bytes_text(&mut text, "priv:", secret);
            }
            bytes_text(&mut text, "pub:", &public);
            return Ok(Self {
                algorithm: "ED448",
                private: secret.map(|_| bytes.to_vec()),
                public: public_der(ED448_OID, None, &public)?,
                traditional: None,
                text,
                modulus: None,
            });
        }
        if !public_only && let Ok(dsa) = DsaPrivate::from_der(bytes) {
            if dsa.version != 0 {
                return Err("invalid DSA key version".into());
            }
            let params = DsaParameters {
                p: dsa.p,
                q: dsa.q,
                g: dsa.g,
            }
            .to_der()
            .map_err(|error| error.to_string())?;
            let encoded = private_der(
                DSA_OID,
                Some(&params),
                &dsa.x.to_der().map_err(|error| error.to_string())?,
            )?;
            let doc = Self::parse(&encoded, false)?;
            let info = SubjectPublicKeyInfoRef::from_der(&doc.public)
                .map_err(|error| error.to_string())?;
            if info.subject_public_key.as_bytes()
                != Some(
                    dsa.y
                        .to_der()
                        .map_err(|error| error.to_string())?
                        .as_slice(),
                )
            {
                return Err("DSA public key does not match private key".into());
            }
            return Ok(doc);
        }
        if algorithm.is_some_and(|a| a.oid == rsa::pkcs1::ALGORITHM_OID) {
            // The JS caller admits RSA through Web Crypto first. Decode its
            // canonical export without imposing the signing engine's bounds.
            let private = private_info
                .as_ref()
                .map(|info| rsa::pkcs1::RsaPrivateKey::from_der(info.private_key))
                .transpose()
                .map_err(|error| error.to_string())?;
            let public = if let Some(private) = &private {
                rsa::pkcs1::RsaPublicKey {
                    modulus: private.modulus,
                    public_exponent: private.public_exponent,
                }
            } else {
                rsa::pkcs1::RsaPublicKey::from_der(
                    public_info
                        .as_ref()
                        .and_then(|i| i.subject_public_key.as_bytes())
                        .ok_or("missing RSA public key")?,
                )
                .map_err(|error| error.to_string())?
            };
            let modulus = BigUint::from_bytes_be(public.modulus.as_bytes());
            let count = private.as_ref().map_or(0, |key| {
                2 + key.other_prime_infos.as_ref().map_or(0, Vec::len)
            });
            let mut text = if private.is_some() {
                format!("Private-Key: ({} bit, {count} primes)\n", modulus.bits())
            } else {
                format!("Public-Key: ({} bit)\n", modulus.bits())
            };
            number_text(
                &mut text,
                if private.is_some() {
                    "modulus:"
                } else {
                    "Modulus:"
                },
                &modulus,
            );
            number_text(
                &mut text,
                if private.is_some() {
                    "publicExponent:"
                } else {
                    "Exponent:"
                },
                &BigUint::from_bytes_be(public.public_exponent.as_bytes()),
            );
            if let Some(private) = &private {
                for (label, n) in [
                    ("privateExponent:", private.private_exponent),
                    ("prime1:", private.prime1),
                    ("prime2:", private.prime2),
                    ("exponent1:", private.exponent1),
                    ("exponent2:", private.exponent2),
                    ("coefficient:", private.coefficient),
                ] {
                    number_text(&mut text, label, &BigUint::from_bytes_be(n.as_bytes()));
                }
                for (i, prime) in private.other_prime_infos.iter().flatten().enumerate() {
                    for (label, n) in [
                        ("prime", prime.prime),
                        ("exponent", prime.exponent),
                        ("coefficient", prime.coefficient),
                    ] {
                        number_text(
                            &mut text,
                            &format!("{label}{}:", i + 3),
                            &BigUint::from_bytes_be(n.as_bytes()),
                        );
                    }
                }
            }
            return Ok(Self {
                algorithm: "RSA",
                private: private_info.as_ref().map(|_| bytes.to_vec()),
                public: public_der(
                    rsa::pkcs1::ALGORITHM_OID,
                    Some(&[5, 0]),
                    &public.to_der().map_err(|error| error.to_string())?,
                )?,
                traditional: private
                    .as_ref()
                    .map(|key| key.to_der())
                    .transpose()
                    .map_err(|error| error.to_string())?,
                text,
                modulus: Some(modulus),
            });
        }
        if let Ok(ec) = EcKey::parse(bytes) {
            if ec.is_private() == public_only {
                return Err("incompatible key for operation".into());
            }

            let encoded = ec.to_der(false)?;
            let private = if ec.is_private() { Some(encoded) } else { None };
            let name = ec.curve_name();
            let (bits, nist) = match name {
                "prime256v1" => (256, "P-256"),
                "secp384r1" => (384, "P-384"),
                _ => (521, "P-521"),
            };
            let mut text = format!(
                "{}-Key: ({bits} bit)\n",
                if private.is_some() {
                    "Private"
                } else {
                    "Public"
                }
            );
            let traditional = if let Some(encoded) = &private {
                let info = crate::pkcs8::decode(encoded).map_err(|error| error.to_string())?;
                let mut sec1 = sec1::EcPrivateKey::from_der(info.private_key)
                    .map_err(|error| error.to_string())?;
                bytes_text(&mut text, "priv:", sec1.private_key);
                sec1.parameters = Some(sec1::EcParameters::NamedCurve(
                    info.algorithm
                        .parameters_oid()
                        .map_err(|error| error.to_string())?,
                ));
                Some(sec1.to_der().map_err(|error| error.to_string())?)
            } else {
                None
            };
            bytes_text(&mut text, "pub:", &ec.public_point());
            text.push_str(&format!("ASN1 OID: {name}\nNIST CURVE: {nist}\n"));
            return Ok(Self {
                algorithm: "EC",
                private,
                public: ec.to_der(true)?,
                traditional,
                text,
                modulus: None,
            });
        }
        if let Key::Ed25519 { private, public } =
            Key::parse(bytes, bytes.len(), 0..=bytes.len().saturating_mul(8))?
        {
            if private.is_some() == public_only {
                return Err("incompatible key for operation".into());
            }
            let mut text = format!(
                "ED25519 {}-Key:\n",
                if private.is_some() {
                    "Private"
                } else {
                    "Public"
                }
            );
            if let Some(secret) = private {
                bytes_text(&mut text, "priv:", &secret);
            }
            bytes_text(&mut text, "pub:", &public);
            return Ok(Self {
                algorithm: "ED25519",
                private: private.map(|_| bytes.to_vec()),
                public: public_der(ED25519_OID, None, &public)?,
                traditional: None,
                text,
                modulus: None,
            });
        }
        Err("could not read a supported key".into())
    }
}

pub fn render(input: &[u8], options: &str) -> Result<Vec<u8>, String> {
    let flags: Vec<_> = options.lines().collect();
    let has = |s| flags.contains(&s);
    if has("parameters") {
        let (label, text) = if let Ok(oid) = ObjectIdentifier::from_der(input) {
            let (name, nist, bits) = match oid.to_string().as_str() {
                "1.2.840.10045.3.1.7" => ("prime256v1", "P-256", 256),
                "1.3.132.0.34" => ("secp384r1", "P-384", 384),
                "1.3.132.0.35" => ("secp521r1", "P-521", 521),
                _ => return Err("unsupported EC curve".into()),
            };
            (
                "EC PARAMETERS",
                format!("EC-Parameters: ({bits} bit)\nASN1 OID: {name}\nNIST CURVE: {nist}\n"),
            )
        } else {
            let parameters = FiniteField::parameters(input)?;
            let dsa = parameters.q.is_some();
            let mut text = format!(
                "{}Parameters: ({} bit)\n",
                if dsa { "DSA-" } else { "DH " },
                parameters.p.bits()
            );
            if let Some((name, _)) = GROUPS.iter().find(|(_, bytes)| *bytes == input) {
                text.push_str(&format!("GROUP: {name}\n"));
            } else {
                number_text(&mut text, "P:   ", &parameters.p);
                if let Some(q) = &parameters.q {
                    number_text(&mut text, "Q:   ", q);
                }
                number_text(&mut text, "G:   ", &parameters.g);
            }
            (
                if dsa {
                    "DSA PARAMETERS"
                } else {
                    "DH PARAMETERS"
                },
                text,
            )
        };
        let mut output = if has("text") && has("ecparam") {
            text.as_bytes().to_vec()
        } else {
            vec![]
        };
        if !has("noout") {
            output.extend(if has("DER") {
                input.to_vec()
            } else {
                pem(label, input)
            });
        }
        if has("text") && !has("ecparam") { output.extend_from_slice(text.as_bytes()); }
        return Ok(output);
    }
    let mut doc = Document::parse(input, has("pubin"))?;
    if has("rsa") && doc.algorithm != "RSA" {
        return Err("not an RSA key".into());
    }
    if has("ec") && doc.algorithm != "EC" {
        return Err("not an EC key".into());
    }
    if has("pubout") {
        doc = Document::parse(&doc.public, true)?;
    }
    let mut output = Vec::new();
    if has("check") {
        output.extend_from_slice(b"Key is valid\n");
    }
    let text_before = has("rsa") || has("ec");
    if has("text") && text_before {
        output.extend_from_slice(doc.text.as_bytes());
    }
    if has("modulus") {
        let modulus = doc
            .modulus
            .as_ref()
            .ok_or("modulus is only available for RSA keys")?;
        output.extend_from_slice(
            format!("Modulus={}\n", modulus.to_str_radix(16).to_uppercase()).as_bytes(),
        );
    }
    if !has("noout") {
        let (label, bytes) = if has("RSAPublicKey_out") {
            if doc.algorithm != "RSA" {
                return Err("not an RSA key".into());
            }
            let info = SubjectPublicKeyInfoRef::from_der(&doc.public)
                .map_err(|error| error.to_string())?;
            (
                "RSA PUBLIC KEY".to_string(),
                info.subject_public_key
                    .as_bytes()
                    .ok_or("invalid RSA public key")?
                    .to_vec(),
            )
        } else if doc.private.is_some() && has("traditional") {
            (
                format!("{} PRIVATE KEY", doc.algorithm),
                doc.traditional
                    .ok_or("traditional output is not supported for this key")?,
            )
        } else if let Some(private) = doc.private {
            ("PRIVATE KEY".into(), private)
        } else {
            ("PUBLIC KEY".into(), doc.public)
        };
        output.extend(if has("DER") {
            bytes
        } else {
            pem(&label, &bytes)
        });
    }
    if has("text") && !text_before { output.extend_from_slice(doc.text.as_bytes()); }
    Ok(output)
}
