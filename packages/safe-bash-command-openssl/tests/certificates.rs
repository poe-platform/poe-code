use safe_bash_command_openssl::{
    EcKey, RsaKey,
    certificates::{CertificateDocument, CertificateParameters},
};
use x509_cert::der::{Decode, asn1::Any};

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
