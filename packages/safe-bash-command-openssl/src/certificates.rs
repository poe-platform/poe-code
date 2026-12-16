use crate::signatures::Key;
use crate::{EcKey, RsaKey};
use safe_bash_checksum_engine::ed25519_verify;
use std::time::Duration;
use x509_cert::{
    Certificate, TbsCertificate, Version,
    der::{
        Decode, Encode,
        asn1::{Any, BitString, GeneralizedTime, ObjectIdentifier, UtcTime},
    },
    name::Name,
    request::{CertReq, CertReqInfo, ExtensionReq},
    serial_number::SerialNumber,
    spki::{AlgorithmIdentifierOwned, SubjectPublicKeyInfoOwned},
    time::{Time, Validity},
};

mod extensions;

pub struct CertificateParameters<'a> {
    pub subject: &'a str,
    pub extensions: &'a [String],
    pub timestamp: u64,
    pub days: u64,
    pub request: bool,
    pub digest: &'a str,
}

pub enum CertificateDocument {
    Certificate(Box<Certificate>),
    Request(Box<CertReq>),
}

// RSA uses PKCS#1 v1.5; the remaining entries use ECDSA.
const SIGNATURE_ALGORITHMS: &[(bool, &str, &str)] = &[
    (true, "sha1", "1.2.840.113549.1.1.5"),
    (true, "sha256", "1.2.840.113549.1.1.11"),
    (true, "sha384", "1.2.840.113549.1.1.12"),
    (true, "sha512", "1.2.840.113549.1.1.13"),
    (false, "sha1", "1.2.840.10045.4.1"),
    (false, "sha256", "1.2.840.10045.4.3.2"),
    (false, "sha384", "1.2.840.10045.4.3.3"),
    (false, "sha512", "1.2.840.10045.4.3.4"),
];

impl CertificateDocument {
    pub fn generate(
        parameters: CertificateParameters<'_>,
        private_key: &[u8],
        entropy: [u8; 64],
    ) -> Result<Self, String> {
        let key = Key::parse(private_key, 16_384, 512..=4096)?;
        if !key.is_private() {
            return Err("private certificate key required".into());
        }
        let public_key = match &key {
            Key::Rsa(key) => SubjectPublicKeyInfoOwned::from_der(&key.to_der(true)?),
            Key::Ec(key) => SubjectPublicKeyInfoOwned::from_der(&key.to_der(true)?),
            Key::Ed25519 { public, .. } => Ok(SubjectPublicKeyInfoOwned {
                algorithm: AlgorithmIdentifierOwned {
                    oid: ObjectIdentifier::new_unwrap("1.3.101.112"),
                    parameters: None,
                },
                subject_public_key: BitString::from_bytes(public)
                    .map_err(|error| error.to_string())?,
            }),
        }
        .map_err(|error| error.to_string())?;
        let digest = parameters.digest;
        let mut document =
            Self::prepare(parameters, public_key, entropy[32..52].try_into().unwrap())?;
        // Serial-number bytes never expose any of the private-operation blinding seed.
        let signature = key.sign(
            digest,
            &document.signing_data()?,
            entropy[..32].try_into().unwrap(),
        )?;
        document.set_signature(&signature)?;
        Ok(document)
    }

    pub fn prepare(
        parameters: CertificateParameters<'_>,
        public_key: SubjectPublicKeyInfoOwned,
        mut serial: [u8; 20],
    ) -> Result<Self, String> {
        let key_oid = public_key.algorithm.oid.to_string();
        let rsa = key_oid == "1.2.840.113549.1.1.1";
        if !rsa && key_oid != "1.2.840.10045.2.1" && key_oid != "1.3.101.112" {
            return Err("unsupported certificate public key".into());
        }
        let oid = if key_oid == "1.3.101.112" {
            "1.3.101.112"
        } else {
            SIGNATURE_ALGORITHMS
                .iter()
                .find(|(family, digest, _)| *family == rsa && *digest == parameters.digest)
                .ok_or("unsupported certificate signing digest")?
                .2
        };
        let algorithm = AlgorithmIdentifierOwned {
            oid: ObjectIdentifier::new(oid).map_err(|error| error.to_string())?,
            parameters: rsa.then(Any::null),
        };
        let subject = parse_subject(parameters.subject)?;
        let extensions = extensions::parse(parameters.extensions, &public_key, None)?;
        let signature = BitString::from_bytes(&[]).map_err(|error| error.to_string())?;
        if parameters.request {
            let mut attributes = Default::default();
            if !extensions.is_empty() {
                attributes = vec![
                    ExtensionReq(extensions)
                        .try_into()
                        .map_err(|error: x509_cert::der::Error| error.to_string())?,
                ]
                .try_into()
                .map_err(|error: x509_cert::der::Error| error.to_string())?;
            }
            let info = CertReqInfo {
                version: Default::default(),
                subject,
                public_key,
                attributes,
            };
            return Ok(Self::Request(Box::new(CertReq {
                info,
                algorithm,
                signature,
            })));
        }
        if !(1..=365000).contains(&parameters.days) {
            return Err("invalid certificate lifetime".into());
        }
        let end = parameters
            .timestamp
            .checked_add(parameters.days * 86400)
            .ok_or("invalid certificate lifetime")?;
        let time = |seconds| -> Result<Time, String> {
            let date = GeneralizedTime::from_unix_duration(Duration::from_secs(seconds))
                .map_err(|error| error.to_string())?;
            if date.to_date_time().year() <= UtcTime::MAX_YEAR {
                Ok(Time::UtcTime(
                    UtcTime::from_date_time(date.to_date_time())
                        .map_err(|error| error.to_string())?,
                ))
            } else {
                Ok(Time::GeneralTime(date))
            }
        };
        serial[0] &= 0x7f;
        if serial.iter().all(|&byte| byte == 0) {
            serial[19] = 1;
        }
        let tbs_certificate = TbsCertificate {
            version: Version::V3,
            serial_number: SerialNumber::new(&serial).map_err(|error| error.to_string())?,
            signature: algorithm.clone(),
            issuer: subject.clone(),
            subject,
            validity: Validity {
                not_before: time(parameters.timestamp)?,
                not_after: time(end)?,
            },
            subject_public_key_info: public_key,
            issuer_unique_id: None,
            subject_unique_id: None,
            extensions: (!extensions.is_empty()).then_some(extensions),
        };
        Ok(Self::Certificate(Box::new(Certificate {
            tbs_certificate,
            signature_algorithm: algorithm,
            signature,
        })))
    }

    pub fn issue(&mut self, field: u32, bytes: &[u8], extensions: &[String]) -> Result<(), String> {
        let Self::Certificate(certificate) = self else {
            return Err("certificate required".into());
        };
        let tbs = &mut certificate.tbs_certificate;
        match field {
            0 => {
                let issuer = Certificate::from_der(bytes).map_err(|error| error.to_string())?;
                tbs.issuer = issuer.tbs_certificate.subject.clone();
                tbs.extensions = Some(extensions::parse(
                    extensions,
                    &tbs.subject_public_key_info,
                    Some(&issuer.tbs_certificate),
                )?);
            }
            1 => {
                let request = CertificateDocument::parse(bytes, true)?;
                if !request.verify_request()? {
                    return Err("Certificate request self-signature verify failure".into());
                }
                let Self::Request(request) = request else {
                    unreachable!()
                };
                tbs.subject = request.info.subject;
                tbs.issuer = tbs.subject.clone();
                tbs.subject_public_key_info = request.info.public_key;
                tbs.extensions = Some(extensions::parse(
                    extensions,
                    &tbs.subject_public_key_info,
                    None,
                )?);
            }
            2 => tbs.serial_number = SerialNumber::new(bytes).map_err(|error| error.to_string())?,
            4 => {
                tbs.subject =
                    parse_subject(std::str::from_utf8(bytes).map_err(|error| error.to_string())?)?;
                tbs.issuer = tbs.subject.clone();
            }
            6 => {
                let original = Certificate::from_der(bytes).map_err(|error| error.to_string())?;
                tbs.subject = original.tbs_certificate.subject;
                tbs.issuer = tbs.subject.clone();
                tbs.subject_public_key_info = original.tbs_certificate.subject_public_key_info;
                tbs.extensions = original.tbs_certificate.extensions;
            }
            3 => {
                let request = CertReq::from_der(bytes).map_err(|error| error.to_string())?;
                let mut copied = Vec::new();
                for attribute in request
                    .info
                    .attributes
                    .iter()
                    .filter(|attribute| attribute.oid.to_string() == "1.2.840.113549.1.9.14")
                {
                    for value in attribute.values.iter() {
                        copied.extend(
                            value
                                .decode_as::<Vec<x509_cert::ext::Extension>>()
                                .map_err(|error| error.to_string())?,
                        );
                    }
                }
                let extensions = tbs.extensions.get_or_insert_with(Vec::new);
                for extension in copied {
                    if !extensions
                        .iter()
                        .any(|existing| existing.extn_id == extension.extn_id)
                    {
                        extensions.push(extension);
                    }
                }
            }
            _ => return Err("unknown certificate field".into()),
        }
        Ok(())
    }

    pub fn signing_data(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::Certificate(value) => value.tbs_certificate.to_der(),
            Self::Request(value) => value.info.to_der(),
        }
        .map_err(|error| error.to_string())
    }

    pub fn set_signature(&mut self, signature: &[u8]) -> Result<(), String> {
        let signature = BitString::from_bytes(signature).map_err(|error| error.to_string())?;
        match self {
            Self::Certificate(value) => value.signature = signature,
            Self::Request(value) => value.signature = signature,
        }
        Ok(())
    }

    pub fn parse(bytes: &[u8], request: bool) -> Result<Self, String> {
        if bytes.len() > 1_048_576 {
            return Err("certificate exceeds supported size".into());
        }
        if request {
            Ok(Self::Request(Box::new(
                CertReq::from_der(bytes).map_err(|error| error.to_string())?,
            )))
        } else {
            let certificate = Certificate::from_der(bytes).map_err(|error| error.to_string())?;
            if certificate.signature_algorithm != certificate.tbs_certificate.signature {
                return Err("conflicting certificate signature algorithms".into());
            }
            Ok(Self::Certificate(Box::new(certificate)))
        }
    }

    pub fn to_der(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::Certificate(value) => value.to_der(),
            Self::Request(value) => value.to_der(),
        }
        .map_err(|error| error.to_string())
    }

    pub fn subject(&self) -> String {
        display_name(match self {
            Self::Certificate(value) => &value.tbs_certificate.subject,
            Self::Request(value) => &value.info.subject,
        })
    }

    pub fn issuer(&self) -> Option<String> {
        match self {
            Self::Certificate(value) => Some(display_name(&value.tbs_certificate.issuer)),
            Self::Request(_) => None,
        }
    }

    pub fn validity(&self) -> Option<Validity> {
        match self {
            Self::Certificate(value) => Some(value.tbs_certificate.validity),
            Self::Request(_) => None,
        }
    }

    pub fn serial(&self) -> Option<String> {
        match self {
            Self::Certificate(value) => Some(
                value
                    .tbs_certificate
                    .serial_number
                    .as_bytes()
                    .iter()
                    .map(|byte| format!("{byte:02X}"))
                    .collect(),
            ),
            Self::Request(_) => None,
        }
    }

    pub fn extensions(&self) -> Result<Vec<(String, String)>, String> {
        let extensions = match self {
            Self::Certificate(value) => {
                value.tbs_certificate.extensions.clone().unwrap_or_default()
            }
            Self::Request(value) => {
                let mut extensions = Vec::new();
                for attribute in value
                    .info
                    .attributes
                    .iter()
                    .filter(|attribute| attribute.oid.to_string() == "1.2.840.113549.1.9.14")
                {
                    for value in attribute.values.iter() {
                        extensions.extend(
                            value
                                .decode_as::<Vec<x509_cert::ext::Extension>>()
                                .map_err(|error| error.to_string())?,
                        );
                    }
                }
                extensions
            }
        };
        extensions::display(&extensions)
    }

    pub fn verify_request(&self) -> Result<bool, String> {
        let Self::Request(request) = self else {
            return Err("certificate request required".into());
        };
        let message = request.info.to_der().map_err(|error| error.to_string())?;
        let signature = request
            .signature
            .as_bytes()
            .ok_or("invalid signature bits")?;
        let public = request
            .info
            .public_key
            .to_der()
            .map_err(|error| error.to_string())?;
        let oid = request.algorithm.oid.to_string();
        if oid == "1.3.101.112" {
            if request.info.public_key.algorithm.oid.to_string() != oid
                || request.algorithm.parameters.is_some()
                || request.info.public_key.algorithm.parameters.is_some()
            {
                return Err("invalid Ed25519 signature algorithm".into());
            }
            let key = request
                .info
                .public_key
                .subject_public_key
                .as_bytes()
                .ok_or("invalid Ed25519 public key")?;
            return Ok(ed25519_verify(signature, &message, key));
        }
        let &(rsa, digest, _) = SIGNATURE_ALGORITHMS
            .iter()
            .find(|(_, _, value)| *value == oid)
            .ok_or("unsupported request signature algorithm")?;
        if request
            .algorithm
            .parameters
            .as_ref()
            .is_some_and(|value| !rsa || *value != Any::null())
        {
            return Err("invalid request signature parameters".into());
        }
        if rsa {
            RsaKey::parse(&public, 16_384, 512..=4096)?.verify(digest, &message, signature)
        } else {
            EcKey::parse(&public)?.verify(digest, &message, signature)
        }
    }
}

pub fn format_certificate_time(time: Time) -> String {
    let date = time.to_date_time();
    let month = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ][date.month() as usize - 1];
    format!(
        "{month} {:2} {:02}:{:02}:{:02} {} GMT",
        date.day(),
        date.hour(),
        date.minutes(),
        date.seconds(),
        date.year()
    )
}

fn display_name(name: &Name) -> String {
    name.0
        .iter()
        .map(|rdn| {
            rdn.0
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("+")
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn parse_subject(subject: &str) -> Result<Name, String> {
    use x509_cert::{attr::AttributeTypeAndValue, der::asn1::Ia5StringRef};

    let subject = subject
        .strip_prefix('/')
        .ok_or("subject must use /name=value notation")?;
    let mut rdns = Vec::new();
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut escaped = false;
    for character in subject.chars() {
        if escaped {
            // Preserve ASN.1 name escaping after splitting the OpenSSL slash syntax.
            if matches!(character, ',' | '+' | '\\' | ';' | '<' | '>' | '"' | '#') {
                field.push('\\');
            }
            field.push(character);
            escaped = false;
        } else if character == '\\' {
            escaped = true;
        } else if character == '/' || character == '+' {
            if !field.is_empty() {
                fields.push(std::mem::take(&mut field));
            }
            if character == '/' && !fields.is_empty() {
                rdns.push(std::mem::take(&mut fields));
            }
        } else {
            if matches!(character, ',' | ';' | '<' | '>' | '"' | '#') {
                field.push('\\');
            }
            field.push(character);
        }
    }
    if escaped {
        return Err("incomplete subject escape".into());
    }
    if !field.is_empty() {
        fields.push(field);
    }
    if !fields.is_empty() {
        rdns.push(fields);
    }
    let mut name = Name::default();
    for fields in rdns {
        let mut attributes = Vec::new();
        for field in fields {
            let (kind, value) = field.split_once('=').ok_or("invalid subject attribute")?;
            let oid = match kind {
                "E" => Some("1.2.840.113549.1.9.1"),
                "G" => Some("2.5.4.42"),
                "I" => Some("2.5.4.43"),
                "T" => Some("2.5.4.12"),
                _ => None,
            };
            let field = match oid {
                Some(oid) => format!("{oid}={value}"),
                None => field,
            };
            let mut attribute = field
                .parse::<AttributeTypeAndValue>()
                .map_err(|error| error.to_string())?;
            if attribute.oid.to_string() == "1.2.840.113549.1.9.1" {
                attribute.value = Any::encode_from(
                    &Ia5StringRef::new(attribute.value.value())
                        .map_err(|error| error.to_string())?,
                )
                .map_err(|error| error.to_string())?;
            }
            attributes.push(attribute);
        }
        name.0.push(
            attributes
                .try_into()
                .map_err(|error: x509_cert::der::Error| error.to_string())?,
        );
    }
    Ok(name)
}
