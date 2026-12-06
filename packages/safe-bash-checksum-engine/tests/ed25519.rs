use safe_bash_checksum_engine::{ed25519_pubkey_from_seed, ed25519_sign, ed25519_verify};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct MeasuredAllocator;
thread_local! {
    static ALLOCATED: Cell<Option<usize>> = const { Cell::new(None) };
}

unsafe impl GlobalAlloc for MeasuredAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCATED.try_with(|count| {
            if let Some(bytes) = count.get() {
                count.set(Some(bytes + layout.size()));
            }
        });
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: MeasuredAllocator = MeasuredAllocator;

fn hex<const N: usize>(input: &str) -> [u8; N] {
    assert_eq!(input.len(), N * 2);
    std::array::from_fn(|i| u8::from_str_radix(&input[i * 2..i * 2 + 2], 16).unwrap())
}

#[test]
fn rfc8032_signatures_and_public_keys() {
    for (seed, public, message, signature) in [
        (
            "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
            &b""[..],
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        ),
        (
            "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
            "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
            &b"\x72"[..],
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        ),
        (
            "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
            "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
            &b"\xaf\x82"[..],
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
        ),
    ] {
        let seed = hex(seed);
        let public = hex::<32>(public);
        let signature = hex::<64>(signature);
        assert_eq!(ed25519_pubkey_from_seed(&seed), public);
        assert_eq!(ed25519_sign(message, &seed), signature);
        assert!(ed25519_verify(&signature, message, &public));
        assert!(!ed25519_verify(&signature, b"altered message", &public));
        let mut damaged = signature;
        damaged[0] ^= 1;
        assert!(!ed25519_verify(&damaged, message, &public));
        assert!(!ed25519_verify(&signature[..63], message, &public));
        assert!(!ed25519_verify(&signature, message, &public[..31]));
    }
}

#[test]
fn rejects_low_order_points_and_noncanonical_scalars() {
    let mut identity = [0; 32];
    identity[0] = 1;
    let mut forged = [0; 64];
    forged[..32].copy_from_slice(&identity);
    assert!(!ed25519_verify(&forged, b"unauthorized", &identity));
    let seed = [7; 32];
    let public = ed25519_pubkey_from_seed(&seed);
    let mut signature = ed25519_sign(b"message", &seed);
    signature[32..].copy_from_slice(&hex::<32>(
        "edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010",
    ));
    assert!(!ed25519_verify(&signature, b"message", &public));
    signature[..32].copy_from_slice(&identity);
    assert!(!ed25519_verify(&signature, b"message", &public));
}

#[test]
fn signing_and_verification_do_not_copy_the_message() {
    // Independent Node/OpenSSL signature over 262145 bytes of 0xc5.
    let seed = [19; 32];
    let public = hex::<32>("66cd608b928b88e50e0efeaa33faf1c43cefe07294b0b87e9fe0aba6a3cf7633");
    let expected = hex::<64>(
        "b77f4bda3df991f218f7f636f58abd064b34c85aaf42c4e0841e104962ff953115fd2f03c185b53673789be93103cb2f459ca7735955e1a2e3f97e5bd4679400",
    );
    let message = vec![197; 262145];
    ALLOCATED.with(|count| count.set(Some(0)));
    let signature = ed25519_sign(&message, &seed);
    let signing_bytes = ALLOCATED.with(|count| count.take().unwrap());
    assert_eq!(signature, expected);
    ALLOCATED.with(|count| count.set(Some(0)));
    let valid = ed25519_verify(&signature, &message, &public);
    let verifying_bytes = ALLOCATED.with(|count| count.take().unwrap());
    assert!(valid);
    assert!(
        signing_bytes < 4096,
        "signing allocated {signing_bytes} bytes"
    );
    assert!(
        verifying_bytes < 4096,
        "verification allocated {verifying_bytes} bytes"
    );
}
