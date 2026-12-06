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

#[test]
fn ed25519_pkcs8_attributes_must_be_well_formed() {
    use safe_bash_command_openssl::signatures::Key;
    let base = [
        b"\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x70\x04\x22\x04\x20".as_slice(),
        &[7; 32],
    ]
    .concat();
    for (attributes, valid) in [
        (&b"\xa0\x00"[..], true),
        (
            &b"\xa0\x0b\x30\x09\x06\x02\x2a\x03\x31\x03\x0c\x01x"[..],
            true,
        ),
        (&b"\xa0\x00\xa0\x00"[..], false),
        (&b"\xa0\x01\xff"[..], false),
        (&b"\x80\x00"[..], true),
        (&b"\xa0\x08\x30\x06\x06\x00\x31\x02\x05\x00"[..], false),
        (&b"\xa0\x09\x30\x07\x06\x01\x80\x31\x02\x05\x00"[..], false),
        (
            &b"\xa0\x0a\x30\x08\x06\x02\x80\x01\x31\x02\x05\x00"[..],
            false,
        ),
        (&b"\xa0\x09\x30\x07\x06\x01\x2a\x30\x02\x05\x00"[..], false),
    ] {
        let mut encoded = [base.as_slice(), attributes].concat();
        encoded[1] = (encoded.len() - 2) as u8;
        let result = Key::parse(&encoded, 16384, 512..=4096);
        assert_eq!(result.is_ok(), valid, "{attributes:?}: {:?}", result.err());
    }
}

#[test]
fn rsa_and_ec_pkcs8_attributes_are_validated_before_key_import() {
    use rsa::pkcs8::der::{Decode, Encode, Tag, asn1::AnyRef};
    use safe_bash_command_openssl::{
        EcKey,
        signatures::{Key, normalize_key},
    };
    let rsa = RsaKey::generate(512, [7; 32])
        .unwrap()
        .to_der(false)
        .unwrap();
    let ec = EcKey::generate("prime256v1", [7; 32])
        .unwrap()
        .to_der(false)
        .unwrap();
    for original in [&rsa, &ec] {
        for attributes in [&b"\xa0\x00\xa0\x00"[..], &b"\xa0\x01\xff"[..]] {
            let fields = [AnyRef::from_der(original).unwrap().value(), attributes].concat();
            let encoded = AnyRef::new(Tag::Sequence, &fields)
                .unwrap()
                .to_der()
                .unwrap();
            assert!(Key::parse(&encoded, 16384, 512..=4096).is_err());
            assert!(normalize_key(&encoded, false).is_err());
            assert!(RsaKey::parse(&encoded, 16384, 512..=4096).is_err());
            assert!(EcKey::parse(&encoded).is_err());
        }
    }
}

#[test]
fn pkcs8_v2_without_public_fields_preserves_import_compatibility() {
    use rsa::pkcs8::der::{Decode, Encode, Tag, asn1::AnyRef};
    use safe_bash_command_openssl::{
        EcKey,
        signatures::{Key, normalize_key},
    };
    let originals = [
        RsaKey::generate(512, [7; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
        EcKey::generate("prime256v1", [7; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
        EcKey::generate("secp384r1", [7; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
        EcKey::generate("secp521r1", [7; 32])
            .unwrap()
            .to_der(false)
            .unwrap(),
        [
            b"\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x70\x04\x22\x04\x20".as_slice(),
            &[7; 32],
        ]
        .concat(),
    ];
    for original in originals {
        let mut fields = AnyRef::from_der(&original).unwrap().value().to_vec();
        fields[2] = 1;
        let encoded = AnyRef::new(Tag::Sequence, &fields)
            .unwrap()
            .to_der()
            .unwrap();
        assert_eq!(normalize_key(&encoded, false).unwrap().1, encoded);
        let key = Key::parse(&encoded, 16384, 512..=4096).unwrap();
        let signature = key.sign("sha256", b"message", [9; 32]).unwrap();
        assert!(
            Key::parse(&original, 16384, 512..=4096)
                .unwrap()
                .verify("sha256", b"message", &signature)
                .unwrap()
        );
        fields[2] = 2;
        let invalid = AnyRef::new(Tag::Sequence, &fields)
            .unwrap()
            .to_der()
            .unwrap();
        assert!(Key::parse(&invalid, 16384, 512..=4096).is_err());
    }
}
