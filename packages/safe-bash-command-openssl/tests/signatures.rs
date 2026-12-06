use rsa::{BigUint, RsaPublicKey, pkcs8::EncodePublicKey};
use safe_bash_command_openssl::RsaKey;

#[test]
fn portable_rsa_bounds_do_not_expand_native_imports() {
    let mut modulus = [0x80; 513];
    modulus[512] = 1;
    let public = RsaPublicKey::new_with_max_size(
        BigUint::from_bytes_be(&modulus),
        BigUint::from(65537_u32),
        4104,
    )
    .unwrap();
    let der = public.to_public_key_der().unwrap();
    let bytes = der.as_bytes();
    assert!(RsaKey::parse(bytes, 16_384, 512..=4096).is_err());
    assert!(RsaKey::parse(bytes, bytes.len(), 0..=bytes.len() * 8).is_ok());
    // Caller bounds do not disable SPKI algorithm validation.
    let mut invalid = bytes.to_vec();
    let oid = [
        0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
    ];
    let index = invalid
        .windows(oid.len())
        .position(|value| value == oid)
        .unwrap();
    invalid[index + oid.len() - 1] = 2;
    assert!(RsaKey::parse(&invalid, invalid.len(), 0..=invalid.len() * 8).is_err());
}

#[test]
fn sec1_private_keys_without_optional_curve_parameters_retain_their_curve() {
    use rsa::pkcs8::{
        PrivateKeyInfo,
        der::{Decode, Encode},
    };
    use safe_bash_command_openssl::EcKey;
    for curve in ["prime256v1", "secp384r1", "secp521r1"] {
        let original = EcKey::generate(curve, [7; 32]).unwrap();
        let pkcs8 = original.to_der(false).unwrap();
        let info = PrivateKeyInfo::from_der(&pkcs8).unwrap();
        let mut sec1 = sec1::EcPrivateKey::from_der(info.private_key).unwrap();
        sec1.parameters = None;
        let encoded = sec1.to_der().unwrap();
        let imported = EcKey::parse(&encoded).unwrap();
        assert_eq!(imported.curve_name(), original.curve_name());
        assert_eq!(
            imported.to_der(true).unwrap(),
            original.to_der(true).unwrap()
        );
        let signature = imported.sign("sha256", b"message", [9; 32]).unwrap();
        assert!(original.verify("sha256", b"message", &signature).unwrap());
        let mut wrong_public = sec1.public_key.unwrap().to_vec();
        wrong_public[1] ^= 1;
        sec1.public_key = Some(&wrong_public);
        assert!(EcKey::parse(&sec1.to_der().unwrap()).is_err());
        sec1.public_key = None;
        sec1.parameters = Some(sec1::EcParameters::NamedCurve(
            "1.3.132.0.10".parse().unwrap(),
        ));
        assert!(EcKey::parse(&sec1.to_der().unwrap()).is_err());
    }
}

#[test]
fn ed25519_pkcs8_public_field_must_match_the_private_seed() {
    use rsa::pkcs8::{
        AlgorithmIdentifierRef, PrivateKeyInfo,
        der::{
            Encode,
            asn1::{ObjectIdentifier, OctetStringRef},
        },
    };
    use safe_bash_checksum_engine::ed25519_pubkey_from_seed;
    use safe_bash_command_openssl::signatures::Key;
    let seed = [7; 32];
    let secret = OctetStringRef::new(&seed).unwrap().to_der().unwrap();
    let mut info = PrivateKeyInfo::new(
        AlgorithmIdentifierRef {
            oid: ObjectIdentifier::new_unwrap("1.3.101.112"),
            parameters: None,
        },
        &secret,
    );
    let public = ed25519_pubkey_from_seed(&seed);
    info.public_key = Some(&public);
    let encoded = info.to_der().unwrap();
    assert!(Key::parse(&encoded, 16384, 512..=4096).is_ok());
    let other = ed25519_pubkey_from_seed(&[8; 32]);
    info.public_key = Some(&other);
    let encoded = info.to_der().unwrap();
    assert!(Key::parse(&encoded, 16384, 512..=4096).is_err());
}
