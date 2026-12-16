use safe_bash_checksum_engine::ed25519_pubkey_from_seed;
use safe_bash_command_gpg::{
    certify,
    encryption::{add_subkey, decrypt, encrypt},
};

#[test]
fn recipient_messages_reject_wrong_keys_truncation_and_trailing_packets() {
    let seed = [19; 32];
    let secret = [27; 32];
    let time = 1_700_000_000;
    let public = ed25519_pubkey_from_seed(&seed);
    let (_, signing) = certify("Recipient", &public, &seed, time);
    assert!(encrypt(&signing, b"message", &[17; 80], time).is_none());
    let cert = add_subkey(&signing, &seed, &secret, time).unwrap();
    let message = encrypt(&cert, b"message", &[17; 80], time).unwrap();
    assert_eq!(decrypt(&cert, &secret, &message, 7).unwrap(), b"message");
    assert!(decrypt(&cert, &secret, &message, 6).is_none());
    assert!(decrypt(&cert, &[42; 32], &message, 7).is_none());
    for end in [0, 1, 10, 80, message.len() - 1] {
        assert!(decrypt(&cert, &secret, &message[..end], 7).is_none());
    }
    let mut appended = message;
    appended.extend_from_slice(&[0xcb, 0]);
    assert!(decrypt(&cert, &secret, &appended, 7).is_none());
}
