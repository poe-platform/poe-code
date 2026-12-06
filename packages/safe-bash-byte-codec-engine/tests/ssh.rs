use safe_bash_byte_codec_engine::ssh::{
    parse_private_key_blob, parse_public_key_blob, private_key_blob, public_key_blob,
};

#[test]
fn native_key_parser_borrows_fields_and_handles_long_comments() {
    let seed = [0x42; 32];
    let public = [0x24; 32];
    let comment = vec![b'x'; 100_000];
    let encoded = private_key_blob(&seed, &public, &comment, u32::MAX);
    let key = parse_private_key_blob(&encoded).unwrap();
    assert_eq!(key.seed, &seed);
    assert_eq!(key.public_key, &public);
    assert_eq!(key.comment, Some(comment.as_slice()));
    let range = encoded.as_ptr_range();
    assert!(range.contains(&key.seed.as_ptr()));
    assert!(range.contains(&key.public_key.as_ptr()));
    assert!(range.contains(&key.comment.unwrap().as_ptr()));
    let blob = public_key_blob(&public);
    assert_eq!(parse_public_key_blob(&blob), Some(&public));
}

#[test]
fn malformed_key_lengths_do_not_panic_or_read_past_input() {
    let encoded = private_key_blob(&[0; 32], &[1; 32], b"test", 1);
    for length in 0..encoded.len() {
        assert!(parse_private_key_blob(&encoded[..length]).is_none());
    }
    let mut oversized = encoded;
    oversized[15..19].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(parse_private_key_blob(&oversized).is_none());
    assert!(parse_public_key_blob(&[255; 8]).is_none());
    assert!(parse_public_key_blob(&public_key_blob(&[0; 31])).is_none());
}

#[test]
fn signature_parser_borrows_fields_and_rejects_truncated_records() {
    use safe_bash_byte_codec_engine::ssh::{parse_signature, signature_blob};
    let encoded = signature_blob(&[1; 32], b"file", b"sha512", &[2; 64]);
    let parsed = parse_signature(&encoded).unwrap();
    assert_eq!(parsed.public_key, &[1; 32]);
    assert_eq!(parsed.signature, &[2; 64]);
    assert_eq!(parsed.namespace, b"file");
    assert_eq!(parsed.hash_algorithm, b"sha512");
    for pointer in [parsed.public_key.as_ptr(), parsed.signature.as_ptr(), parsed.namespace.as_ptr(), parsed.hash_algorithm.as_ptr()] {
        assert!(encoded.as_ptr_range().contains(&pointer));
    }
    for length in 0..encoded.len() {
        assert!(parse_signature(&encoded[..length]).is_err());
    }
    let mut version = encoded.clone();
    version[6..10].copy_from_slice(&2_u32.to_be_bytes());
    assert_eq!(parse_signature(&version).err(), Some(safe_bash_byte_codec_engine::ssh::SignatureError::Version));
    version[6..10].fill(0);
    assert!(parse_signature(&version).is_ok());
    for offset in encoded.windows(11).enumerate().filter_map(|(i, bytes)| (bytes == b"ssh-ed25519").then_some(i)) {
        let mut invalid = encoded.clone();
        invalid[offset..offset + 11].copy_from_slice(b"ssh-invalid");
        assert_eq!(parse_signature(&invalid).err(), Some(safe_bash_byte_codec_engine::ssh::SignatureError::Key));
    }
}
