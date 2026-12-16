use std::{collections::BTreeSet, net::IpAddr};
use x509_cert::{
    der::{
        Decode, Encode, Sequence,
        asn1::{Ia5String, ObjectIdentifier, OctetString},
    },
    ext::{
        Extension,
        pkix::{
            AuthorityKeyIdentifier, CertificatePolicies, CrlDistributionPoints, ExtendedKeyUsage,
            KeyUsage, KeyUsages, SubjectAltName, SubjectKeyIdentifier,
            certpolicy::PolicyInformation, crl::dp::DistributionPoint, name::DistributionPointName,
            name::GeneralName,
        },
    },
    spki::SubjectPublicKeyInfoOwned,
};

// x509-cert's BasicConstraints uses u8, but the ASN.1 path length is not limited to 255.
#[derive(Sequence)]
struct BasicConstraints {
    #[asn1(default = "Default::default")]
    ca: bool,
    path_len_constraint: Option<u64>,
}

const USAGES: &[(&str, KeyUsages)] = &[
    ("digitalSignature", KeyUsages::DigitalSignature),
    ("nonRepudiation", KeyUsages::NonRepudiation),
    ("keyEncipherment", KeyUsages::KeyEncipherment),
    ("dataEncipherment", KeyUsages::DataEncipherment),
    ("keyAgreement", KeyUsages::KeyAgreement),
    ("keyCertSign", KeyUsages::KeyCertSign),
    ("cRLSign", KeyUsages::CRLSign),
    ("encipherOnly", KeyUsages::EncipherOnly),
    ("decipherOnly", KeyUsages::DecipherOnly),
];
const EXTENDED: &[(&str, &str, &str)] = &[
    (
        "serverAuth",
        "1.3.6.1.5.5.7.3.1",
        "TLS WWW server authentication",
    ),
    (
        "clientAuth",
        "1.3.6.1.5.5.7.3.2",
        "TLS WWW client authentication",
    ),
    ("codeSigning", "1.3.6.1.5.5.7.3.3", "Code Signing"),
    ("emailProtection", "1.3.6.1.5.5.7.3.4", "E-mail Protection"),
    ("timeStamping", "1.3.6.1.5.5.7.3.8", "Time Stamping"),
    ("ocspSigning", "1.3.6.1.5.5.7.3.9", "OCSP Signing"),
    (
        "anyExtendedKeyUsage",
        "2.5.29.37.0",
        "Any Extended Key Usage",
    ),
];

pub(super) fn parse(
    values: &[String],
    public_key: &SubjectPublicKeyInfoOwned,
    issuer: Option<&x509_cert::TbsCertificate>,
) -> Result<Vec<Extension>, String> {
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for value in values {
        let (name, raw) = value.split_once('=').ok_or("invalid extension")?;
        let name = name.trim();
        let mut parts: Vec<_> = raw.split(',').map(str::trim).collect();
        let critical = parts.first() == Some(&"critical");
        if critical {
            parts.remove(0);
        }
        if parts.is_empty() || parts.contains(&"") {
            return Err("empty extension value".into());
        }
        let (oid, bytes) = match name {
            "subjectAltName" => {
                let mut names = Vec::new();
                for part in parts {
                    let (kind, value) = part
                        .split_once(':')
                        .ok_or("invalid subject alternative name")?;
                    names.push(match kind {
                        "DNS" => GeneralName::DnsName(
                            Ia5String::new(value).map_err(|error| error.to_string())?,
                        ),
                        "email" => GeneralName::Rfc822Name(
                            Ia5String::new(value).map_err(|error| error.to_string())?,
                        ),
                        "URI" => GeneralName::UniformResourceIdentifier(
                            Ia5String::new(value).map_err(|error| error.to_string())?,
                        ),
                        "RID" => GeneralName::RegisteredId(
                            ObjectIdentifier::new(value).map_err(|error| error.to_string())?,
                        ),
                        "IP" => {
                            let ip = value.parse::<IpAddr>().or_else(|_| {
                                // OpenSSL accepts zero-padded decimal IPv4 octets,
                                // including dotted tails in otherwise valid IPv6.
                                let (prefix, dotted) = value
                                    .rsplit_once(':')
                                    .map_or((None, value), |(prefix, tail)| (Some(prefix), tail));
                                let mut parts = dotted.split('.');
                                let mut octets = [0; 4];
                                for octet in &mut octets {
                                    let part = parts
                                        .next()
                                        .filter(|part| {
                                            !part.is_empty()
                                                && part.bytes().all(|byte| byte.is_ascii_digit())
                                        })
                                        .ok_or("invalid IP address syntax")?;
                                    *octet = part
                                        .parse::<u8>()
                                        .map_err(|_| "invalid IP address syntax")?;
                                }
                                if parts.next().is_some() {
                                    return Err("invalid IP address syntax");
                                }
                                match prefix {
                                    Some(prefix) => {
                                        format!("{prefix}:{}", std::net::Ipv4Addr::from(octets))
                                            .parse::<IpAddr>()
                                            .map_err(|_| "invalid IP address syntax")
                                    }
                                    None => Ok(IpAddr::from(octets)),
                                }
                            })?;
                            let bytes = match ip {
                                IpAddr::V4(ip) => ip.octets().to_vec(),
                                IpAddr::V6(ip) => ip.octets().to_vec(),
                            };
                            GeneralName::IpAddress(
                                OctetString::new(bytes).map_err(|error| error.to_string())?,
                            )
                        }
                        _ => return Err(format!("unsupported subject alternative name: {part}")),
                    });
                }
                ("2.5.29.17", SubjectAltName(names).to_der())
            }
            "basicConstraints" => {
                let mut ca = None;
                let mut path_len_constraint = None;
                for part in parts {
                    match part {
                        "CA:TRUE" | "CA:FALSE" => ca = Some(part == "CA:TRUE"),
                        value if value.starts_with("pathlen:") => {
                            path_len_constraint =
                                Some(value[8..].parse().map_err(|_| "invalid path length")?);
                        }
                        _ => return Err("invalid basic constraints".into()),
                    }
                }
                let ca = ca.ok_or("basicConstraints requires CA:TRUE or CA:FALSE")?;
                (
                    "2.5.29.19",
                    BasicConstraints {
                        ca,
                        path_len_constraint,
                    }
                    .to_der(),
                )
            }
            "keyUsage" => {
                let mut flags = Default::default();
                for value in parts {
                    let name = if value == "contentCommitment" {
                        "nonRepudiation"
                    } else {
                        value
                    };
                    flags |= USAGES
                        .iter()
                        .find(|(label, _)| *label == name)
                        .ok_or_else(|| format!("unsupported key usage: {value}"))?
                        .1;
                }
                ("2.5.29.15", KeyUsage(flags).to_der())
            }
            "extendedKeyUsage" => {
                let mut oids = Vec::new();
                for value in parts {
                    let oid = EXTENDED
                        .iter()
                        .find(|(name, _, _)| *name == value)
                        .map_or(value, |(_, oid, _)| *oid);
                    oids.push(ObjectIdentifier::new(oid).map_err(|error| error.to_string())?);
                }
                ("2.5.29.37", ExtendedKeyUsage(oids).to_der())
            }
            "subjectKeyIdentifier" if parts == ["hash"] => {
                let key = public_key
                    .subject_public_key
                    .as_bytes()
                    .ok_or("invalid public key bits")?;
                let hash = crate::message_digest("sha1", key)?;
                (
                    "2.5.29.14",
                    SubjectKeyIdentifier(
                        OctetString::new(hash).map_err(|error| error.to_string())?,
                    )
                    .to_der(),
                )
            }
            "authorityKeyIdentifier" => {
                if parts.iter().any(|part| {
                    !matches!(*part, "keyid" | "keyid:always" | "issuer" | "issuer:always")
                }) {
                    return Err("invalid authority key identifier".into());
                }
                let mut value = AuthorityKeyIdentifier::default();
                if parts.iter().any(|part| part.starts_with("keyid")) {
                    value.key_identifier = if let Some(issuer) = issuer {
                        issuer
                            .extensions
                            .as_ref()
                            .and_then(|extensions| {
                                extensions
                                    .iter()
                                    .find(|ext| ext.extn_id.to_string() == "2.5.29.14")
                            })
                            .map(|ext| {
                                SubjectKeyIdentifier::from_der(ext.extn_value.as_bytes())
                                    .map(|id| id.0)
                            })
                            .transpose()
                            .map_err(|error| error.to_string())?
                    } else {
                        Some(
                            OctetString::new(crate::message_digest(
                                "sha1",
                                public_key
                                    .subject_public_key
                                    .as_bytes()
                                    .ok_or("invalid public key bits")?,
                            )?)
                            .map_err(|error| error.to_string())?,
                        )
                    };
                    if value.key_identifier.is_none() && parts.contains(&"keyid:always") {
                        return Err("issuer has no subject key identifier".into());
                    }
                }
                if parts.contains(&"issuer:always")
                    || value.key_identifier.is_none() && parts.contains(&"issuer")
                {
                    let issuer =
                        issuer.ok_or("issuer certificate required for authority issuer")?;
                    value.authority_cert_issuer =
                        Some(vec![GeneralName::DirectoryName(issuer.issuer.clone())]);
                    value.authority_cert_serial_number = Some(issuer.serial_number.clone());
                }
                ("2.5.29.35", value.to_der())
            }
            "certificatePolicies" => {
                let policies = parts
                    .iter()
                    .map(|value| {
                        Ok(PolicyInformation {
                            policy_identifier: ObjectIdentifier::new(value)
                                .map_err(|error| error.to_string())?,
                            policy_qualifiers: None,
                        })
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                ("2.5.29.32", CertificatePolicies(policies).to_der())
            }
            "crlDistributionPoints" => {
                let points = parts
                    .iter()
                    .map(|value| {
                        Ok(DistributionPoint {
                            distribution_point: Some(DistributionPointName::FullName(vec![
                                GeneralName::UniformResourceIdentifier(
                                    Ia5String::new(
                                        value
                                            .strip_prefix("URI:")
                                            .ok_or("CRL distribution point must be a URI")?,
                                    )
                                    .map_err(|error| error.to_string())?,
                                ),
                            ])),
                            reasons: None,
                            crl_issuer: None,
                        })
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                ("2.5.29.31", CrlDistributionPoints(points).to_der())
            }
            _ => {
                ObjectIdentifier::new(name)
                    .map_err(|_| format!("unsupported extension: {name}"))?;
                let raw = parts.join(",");
                let value = if let Some(hex) = raw.strip_prefix("DER:") {
                    let hex: String = hex
                        .chars()
                        .filter(|c| *c != ':' && !c.is_ascii_whitespace())
                        .collect();
                    if !hex.len().is_multiple_of(2) || !hex.is_ascii() {
                        return Err("invalid extension DER".into());
                    }
                    (0..hex.len())
                        .step_by(2)
                        .map(|i| {
                            u8::from_str_radix(&hex[i..i + 2], 16)
                                .map_err(|_| "invalid extension DER".to_string())
                        })
                        .collect::<Result<Vec<_>, _>>()?
                } else if let Some(value) = raw
                    .strip_prefix("ASN1:UTF8String:")
                    .or_else(|| raw.strip_prefix("ASN1:UTF8:"))
                {
                    value
                        .to_owned()
                        .to_der()
                        .map_err(|error| error.to_string())?
                } else {
                    return Err("custom extension requires DER or ASN1:UTF8String".into());
                };
                (name, Ok(value))
            }
        };
        let extn_id = ObjectIdentifier::new(oid).map_err(|error| error.to_string())?;
        if !seen.insert(extn_id) { return Err("duplicate extension".into()); }
        result.push(Extension {
            extn_id,
            critical,
            extn_value: OctetString::new(bytes.map_err(|error| error.to_string())?)
                .map_err(|error| error.to_string())?,
        });
    }
    Ok(result)
}

pub(super) fn display(extensions: &[Extension]) -> Result<Vec<(String, String)>, String> {
    let mut result = Vec::new();
    let mut seen = BTreeSet::new();
    for extension in extensions {
        let oid = extension.extn_id.to_string();
        if !seen.insert(oid.clone()) {
            return Err("duplicate certificate extension".into());
        }
        let bytes = extension.extn_value.as_bytes();
        let (name, title, body) = match oid.as_str() {
            "2.5.29.17" => {
                let names = SubjectAltName::from_der(bytes).map_err(|error| error.to_string())?;
                let mut lines = Vec::new();
                for name in names.0 {
                    lines.push(match name {
                        GeneralName::DnsName(name) => format!("DNS: {name}"),
                        GeneralName::Rfc822Name(name) => format!("email: {name}"),
                        GeneralName::UniformResourceIdentifier(name) => format!("URI: {name}"),
                        GeneralName::RegisteredId(oid) => format!("RID: {oid}"),
                        GeneralName::IpAddress(bytes) => {
                            let ip = match bytes.as_bytes() {
                                [a, b, c, d] => IpAddr::from([*a, *b, *c, *d]),
                                bytes if bytes.len() == 16 => {
                                    IpAddr::from(<[u8; 16]>::try_from(bytes).unwrap())
                                }
                                _ => return Err("invalid IP subject alternative name".into()),
                            };
                            format!("IP: {ip}")
                        }
                        GeneralName::DirectoryName(name) => {
                            format!("DirName: {}", super::display_name(&name))
                        }
                        value => format!("{value:?}"),
                    });
                }
                (
                    "subjectAltName",
                    "Subject Alternative Name",
                    lines.join("\n  "),
                )
            }
            "2.5.29.19" => {
                let value = BasicConstraints::from_der(bytes).map_err(|error| error.to_string())?;
                let mut lines = Vec::new();
                if value.ca {
                    lines.push("CA: true".into());
                }
                if let Some(length) = value.path_len_constraint {
                    lines.push(format!("Path Length: {length}"));
                }
                ("basicConstraints", "Basic Constraints", lines.join("\n  "))
            }
            "2.5.29.15" => {
                let value = KeyUsage::from_der(bytes).map_err(|error| error.to_string())?;
                let names: Vec<_> = USAGES
                    .iter()
                    .filter(|(_, flag)| value.0.contains(*flag))
                    .map(|(name, _)| *name)
                    .collect();
                ("keyUsage", "Key Usages", names.join(", "))
            }
            "2.5.29.37" => {
                let value = ExtendedKeyUsage::from_der(bytes).map_err(|error| error.to_string())?;
                let names: Vec<_> = value
                    .0
                    .iter()
                    .map(|oid| {
                        let oid = oid.to_string();
                        EXTENDED
                            .iter()
                            .find(|(_, value, _)| *value == oid)
                            .map_or(oid.clone(), |(_, _, label)| (*label).into())
                    })
                    .collect();
                ("extendedKeyUsage", "Extended Key Usages", names.join(", "))
            }
            "2.5.29.14" => {
                let value =
                    SubjectKeyIdentifier::from_der(bytes).map_err(|error| error.to_string())?;
                (
                    "subjectKeyIdentifier",
                    "Subject Key Identifier",
                    value
                        .0
                        .as_bytes()
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect::<Vec<_>>()
                        .join(" "),
                )
            }
            _ => (
                oid.as_str(),
                oid.as_str(),
                bytes
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<Vec<_>>()
                    .join(" "),
            ),
        };
        let critical = if extension.critical {
            ": critical"
        } else {
            ":"
        };
        let text = if body.is_empty() {
            format!("{title}{critical}")
        } else {
            format!("{title}{critical}\n  {body}")
        };
        result.push((name.into(), text));
    }
    Ok(result)
}
