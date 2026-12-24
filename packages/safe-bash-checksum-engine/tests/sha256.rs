use safe_bash_checksum_engine::{Digest, sha256_bytes};

#[test]
fn sha256_matches_recorded_openssl_vectors_across_blocks_and_padding() {
    // Repeat this exact ASCII fixture, truncated to each length. OpenSSL SHA-256.
    let input: Vec<u8> = b"0123456789 alpha beta gamma delta\n"
        .iter()
        .copied()
        .cycle()
        .take(4 * 1024 * 1024)
        .collect();
    for (length, expected) in [
        (
            0,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        ),
        (
            1,
            "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b46729d73a27fb57e9",
        ),
        (
            55,
            "1ff4932a6ff8fd5c78716869fada68a67d814ef8782f5bc15af3380139454c72",
        ),
        (
            56,
            "52ed12efdee1a60ccd309e91a63d12bde6c9d106d46287ac234e62416f01e4fb",
        ),
        (
            63,
            "26c615008d4de9131d634b93dd2916d4f7699e14e5944c519deafb506c4b563b",
        ),
        (
            64,
            "db8216d839ea9b82b39ca8c36d70ddd4e3c0c616d025416e86cbe0dbed0343cb",
        ),
        (
            65,
            "a071ca0077234eba27b6ca9f7f1bb00be7a3afaee7bd0ecc15a0a2f935ccb1e2",
        ),
        (
            127,
            "f5215dec96020a40a549f7501dfbd91e7db81ca71d06b7c3bb1460032d95b7a4",
        ),
        (
            128,
            "30da2097426177f9d4cd07ee642f30abe72375c1f7612e4a4d3253c8e48e958f",
        ),
        (
            129,
            "398dbaf4da1b9e91a89b3900e39d688418446ac866e5c6a94999e816297caf61",
        ),
        (
            1024,
            "0a2df35b3704c0714399dbc731266c30e133b79a0a540d0802db553bab1b6f6c",
        ),
        (
            16384,
            "7708d6e57036d70ea1f4fbca2c084559ce48aefbb7a1d4116a4e03281d6178d6",
        ),
        (
            262144,
            "04aa00da17d90b2d1156c7fbd9da8d182fde561ffef2a200903d90b8608017d7",
        ),
        (
            4194304,
            "71c48da7ca0d5b2c4e118978223fc076adf564b78b333947f0d4550eb4bfb30b",
        ),
    ] {
        let expected: Vec<u8> = expected
            .as_bytes()
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect();
        assert_eq!(
            sha256_bytes(&input[..length]).as_slice(),
            expected,
            "length {length}"
        );
        // Keep large vectors fast, but exercise both the bridge and block boundaries.
        for chunk_size in if length <= 129 {
            &[1, 7, 63, 64, 65][..]
        } else {
            &[65535, 65536, 65537][..]
        } {
            let mut digest = Digest::checksum("sha256", 256).unwrap();
            for chunk in input[..length].chunks(*chunk_size) {
                digest.update(chunk);
                digest.update(&[]);
            }
            let copy = digest.clone();
            digest.clear();
            let mut output = [0; 32];
            copy.finish(&mut output);
            assert_eq!(
                output.as_slice(),
                expected,
                "length {length}, chunks {chunk_size}"
            );
        }
    }
}
