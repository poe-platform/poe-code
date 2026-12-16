use safe_bash_command_openssl::{
    EcKey, RsaKey,
    certificates::{CertificateDocument, CertificateParameters},
};
use x509_cert::{
    der::{Decode, asn1::Any},
    spki::SubjectPublicKeyInfoOwned,
};

#[test]
fn host_signed_documents_share_native_certificate_encoding() {
    let key = EcKey::generate("prime256v1", [7; 32]).unwrap();
    let private = key.to_der(false).unwrap();
    let public = key.to_der(true).unwrap();
    let extensions = ["subjectAltName=DNS:test.example,IP:127.0.0.1".into()];
    for request in [false, true] {
        let parameters = || CertificateParameters {
            subject: "/CN=test.example/O=Test",
            extensions: &extensions,
            timestamp: 1_796_510_000,
            days: 2,
            request,
            digest: "sha256",
        };
        let expected = CertificateDocument::generate(parameters(), &private, [5; 64]).unwrap();
        let mut prepared = CertificateDocument::prepare(
            parameters(),
            SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
            [5; 20],
        )
        .unwrap();
        let signature = key
            .sign("sha256", &prepared.signing_data().unwrap(), [5; 32])
            .unwrap();
        prepared.set_signature(&signature).unwrap();
        assert_eq!(prepared.to_der().unwrap(), expected.to_der().unwrap());
        if request {
            assert!(prepared.verify_request().unwrap());
        }
    }
}

#[test]
fn certificate_path_length_preserves_values_above_one_byte() {
    let key = EcKey::generate("prime256v1", [7; 32])
        .unwrap()
        .to_der(false)
        .unwrap();
    let certificate = CertificateDocument::generate(
        CertificateParameters {
            subject: "/CN=path-length",
            extensions: &["basicConstraints=critical,CA:TRUE,pathlen:256".into()],
            timestamp: 1_796_510_000,
            days: 2,
            request: false,
            digest: "sha256",
        },
        &key,
        [5; 64],
    )
    .unwrap();
    assert!(
        certificate.extensions().unwrap()[0]
            .1
            .contains("Path Length: 256")
    );
}

#[test]
fn certificate_basic_constraints_preserve_openssl_assignments() {
    let key = EcKey::generate("prime256v1", [7; 32])
        .unwrap()
        .to_der(false)
        .unwrap();
    for (extension, expected) in [
        (
            "basicConstraints=CA:FALSE,pathlen:1",
            "Basic Constraints:\n  Path Length: 1",
        ),
        ("basicConstraints=CA:TRUE,CA:FALSE", "Basic Constraints:"),
        (
            "basicConstraints=CA:FALSE,CA:TRUE,pathlen:1,pathlen:2",
            "Basic Constraints:\n  CA: true\n  Path Length: 2",
        ),
    ] {
        let certificate = CertificateDocument::generate(
            CertificateParameters {
                subject: "/CN=constraints",
                extensions: &[extension.into()],
                timestamp: 1_796_510_000,
                days: 2,
                request: false,
                digest: "sha256",
            },
            &key,
            [5; 64],
        )
        .unwrap();
        assert_eq!(certificate.extensions().unwrap()[0].1, expected);
    }
}

#[test]
fn certificate_subject_retains_portable_aliases_and_value_encoding() {
    use x509_cert::der::{Tag, Tagged};
    let key = EcKey::generate("prime256v1", [7; 32]).unwrap();
    let public = key.to_der(true).unwrap();
    for request in [false, true] {
        let document = CertificateDocument::prepare(
            CertificateParameters {
                subject: "/E=a@example.com/G=Jane/I=Q/T=Engineer/CN=Łódź\\, a\\/b ",
                extensions: &[],
                timestamp: 1_796_510_000,
                days: 2,
                request,
                digest: "sha256",
            },
            SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
            [5; 20],
        )
        .unwrap();
        let subject = match &document {
            CertificateDocument::Certificate(value) => &value.tbs_certificate.subject,
            CertificateDocument::Request(value) => &value.info.subject,
        };
        let actual: Vec<_> = subject
            .0
            .iter()
            .flat_map(|rdn| rdn.0.iter())
            .map(|attribute| {
                (
                    attribute.oid.to_string(),
                    attribute.value.tag(),
                    attribute.value.value(),
                )
            })
            .collect();
        let expected: Vec<_> = [
            ("1.2.840.113549.1.9.1", Tag::Ia5String, "a@example.com"),
            ("2.5.4.42", Tag::Utf8String, "Jane"),
            ("2.5.4.43", Tag::Utf8String, "Q"),
            ("2.5.4.12", Tag::Utf8String, "Engineer"),
            ("2.5.4.3", Tag::Utf8String, "Łódź, a/b "),
        ]
        .into_iter()
        .map(|(oid, tag, value)| (oid.to_string(), tag, value.as_bytes()))
        .collect();
        assert_eq!(actual, expected);
    }
}

#[test]
fn certificate_subject_can_be_empty() {
    let key = EcKey::generate("prime256v1", [7; 32]).unwrap();
    let public = key.to_der(true).unwrap();
    for subject in ["/", "///"] {
        for request in [false, true] {
            let document = CertificateDocument::prepare(
                CertificateParameters {
                    subject,
                    extensions: &[],
                    timestamp: 1_796_510_000,
                    days: 2,
                    request,
                    digest: "sha256",
                },
                SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
                [5; 20],
            )
            .unwrap();
            assert!(document.subject().is_empty());
        }
    }
}

#[test]
fn certificate_ip_names_preserve_decimal_octets() {
    let key = EcKey::generate("prime256v1", [7; 32]).unwrap();
    let public = key.to_der(true).unwrap();
    for (input, expected) in [
        ("127.000.0.1", "127.0.0.1"),
        ("010.001.002.003", "10.1.2.3"),
        ("::ffff:127.000.0.1", "::ffff:127.0.0.1"),
    ] {
        let document = CertificateDocument::prepare(
            CertificateParameters {
                subject: "/CN=ip",
                extensions: &[format!("subjectAltName=IP:{input}")],
                timestamp: 1_796_510_000,
                days: 2,
                request: false,
                digest: "sha256",
            },
            SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
            [5; 20],
        )
        .unwrap();
        assert_eq!(
            document.extensions().unwrap()[0].1,
            format!("Subject Alternative Name:\n  IP: {expected}")
        );
    }
    for invalid in [
        "127.0.1",
        "0x7f.0.0.1",
        "+127.0.0.1",
        "256.0.0.1",
        "127..0.1",
        "::ffff:127.0.1",
    ] {
        assert!(
            CertificateDocument::prepare(
                CertificateParameters {
                    subject: "/CN=ip",
                    extensions: &[format!("subjectAltName=IP:{invalid}")],
                    timestamp: 1_796_510_000,
                    days: 2,
                    request: false,
                    digest: "sha256",
                },
                SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
                [5; 20],
            )
            .is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn request_verification_rejects_invalid_signature_parameters() {
    let keys = [
        EcKey::generate("prime256v1", [7; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
        RsaKey::generate(512, [9; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
    ];
    for key in keys {
        let mut request = CertificateDocument::generate(
            CertificateParameters {
                subject: "/CN=parameters",
                extensions: &[],
                timestamp: 1_796_510_000,
                days: 2,
                request: true,
                digest: "sha256",
            },
            &key,
            [5; 64],
        )
        .unwrap();
        assert!(request.verify_request().unwrap());
        let CertificateDocument::Request(value) = &mut request else {
            unreachable!()
        };
        value.algorithm.parameters = Some(Any::from_der(&[4, 0]).unwrap());
        assert!(request.verify_request().is_err());
    }
}

#[test]
fn certificate_subject_preserves_multivalued_rdns() {
    let key = EcKey::generate("prime256v1", [7; 32]).unwrap();
    let public = key.to_der(true).unwrap();
    for (subject, expected) in [
        (
            "/UID=123+CN=Name/O=Example",
            vec![vec!["Name", "123"], vec!["Example"]],
        ),
        (
            r"/UID=123\+CN=Name/O=Example",
            vec![vec!["123+CN=Name"], vec!["Example"]],
        ),
        (
            "/UID=123/CN=Name/O=Example",
            vec![vec!["123"], vec!["Name"], vec!["Example"]],
        ),
        (
            "/CN=A+CN=B/O=Example",
            vec![vec!["A", "B"], vec!["Example"]],
        ),
        (
            r"/CN=a\+b+G=Jane/E=a@example.com+T=Engineer",
            vec![vec!["a+b", "Jane"], vec!["Engineer", "a@example.com"]],
        ),
    ] {
        for request in [false, true] {
            let document = CertificateDocument::prepare(
                CertificateParameters {
                    subject,
                    extensions: &[],
                    timestamp: 1_796_510_000,
                    days: 2,
                    request,
                    digest: "sha256",
                },
                SubjectPublicKeyInfoOwned::from_der(&public).unwrap(),
                [5; 20],
            )
            .unwrap();
            let name = match &document {
                CertificateDocument::Certificate(value) => &value.tbs_certificate.subject,
                CertificateDocument::Request(value) => &value.info.subject,
            };
            let actual: Vec<Vec<_>> = name
                .0
                .iter()
                .map(|rdn| {
                    rdn.0
                        .iter()
                        .map(|attribute| std::str::from_utf8(attribute.value.value()).unwrap())
                        .collect()
                })
                .collect();
            assert_eq!(actual, expected, "{subject}, request={request}");
        }
    }
}
