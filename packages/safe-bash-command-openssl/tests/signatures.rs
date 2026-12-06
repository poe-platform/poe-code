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
