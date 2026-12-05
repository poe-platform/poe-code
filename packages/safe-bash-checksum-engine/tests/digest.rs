use safe_bash_checksum_engine::Digest;

#[test]
fn rejects_invalid_variable_digest_lengths() {
    for bits in [0, 1, 7, 9, 511, 513, 520, usize::MAX] {
        assert!(Digest::checksum("blake2b", bits).is_none(), "{bits}");
    }
    for bits in [0, 8, 128, 225, 257, 513, usize::MAX] {
        assert!(Digest::checksum("sha3", bits).is_none(), "{bits}");
    }
    for bits in (8..=512).step_by(8) {
        assert_eq!(
            Digest::checksum("blake2b", bits).unwrap().output_size,
            bits / 8
        );
    }
    for bits in [224, 256, 384, 512] {
        assert_eq!(
            Digest::checksum("sha3", bits).unwrap().output_size,
            bits / 8
        );
    }
    assert!(Digest::checksum("unknown", 256).is_none());
}

#[test]
fn streamed_digests_match_openssl_vectors() {
    // Node crypto/OpenSSL, 257 bytes with byte[i] = (i * 197 + 11) & 255.
    let input: Vec<u8> = (0..257).map(|i| (i * 197 + 11) as u8).collect();
    for (algorithm, bits, expected) in [
        ("md5", 128, "88f839ee423b5ab67220bdade13d0aef"),
        ("sha1", 160, "9d53cca063fa6142be55d8f96958fddc7e912a4e"),
        (
            "sha224",
            224,
            "c0c28f703d1a54c1d2f8e93c7fbad6732986ad7da04a8655d5e8bd15",
        ),
        (
            "sha256",
            256,
            "d07bcd7b020e1d81d6c21d815e026a26a371b4c93250348d90386f31f8677cbe",
        ),
        (
            "sha384",
            384,
            "e43da2bfc527dfdc4c850fcfd5483c5e67aa010a12f37ab34b6f95a4e2b2c5c0b8ab26dc56591cc1e4e2d541104ab3b4",
        ),
        (
            "sha512",
            512,
            "d62be8b03778f8b1d2cdd27e7bf822829deb938e997edf1116ef0bca638a062b7aec031bbff902635b1629192aeb428f67a96a41a1e787a5200b176969123745",
        ),
        (
            "sm3",
            256,
            "64bae2d0258fe90dccedfcbb224c5665c8f2bf9df69ae1e28a7502b0b1b8957e",
        ),
        (
            "sha512/224",
            224,
            "bb7b2f219bb4f0aebe4f7c87cf0ecdc5a00b41aaf92f1d9ccc88d348",
        ),
        (
            "sha512/256",
            256,
            "378e2834a114b9720458799a01ca11e4d22b09910a0a81530dfd3b03abdb6e3f",
        ),
        (
            "blake2b",
            512,
            "e54b35d74cae447471410e5b3496632dbe8114e50fb5c3b1fe7e440b58f4aff043cc43d290678d29ac2a91eb799751233a43b4b0411b7d7be6bb1c858a21ca2b",
        ),
        (
            "sha3",
            224,
            "2eba2db2bcdcc967c5d994091880de64ff251324ecde4b2edafd967e",
        ),
        (
            "sha3",
            256,
            "897807629f5e08dc77d2db1f2704cfea1d9e948ae70c421b27512179ee2891a9",
        ),
        (
            "sha3",
            384,
            "07a098061276a0e9b2dab73668179960f33f41af9fef6b8fae1a3222666f3fd5f77a53d076095d0637142156fec4eb2e",
        ),
        (
            "sha3",
            512,
            "a8d5faa89979fd6b903bbb12b33e5e7dcdc9b645ad60e27983efbb75e375292655544024675373c384ab86f894db85e5ac5ddf56ccbdb10d3f9887a2c5df7486",
        ),
    ] {
        for chunk_size in [1, 7, 64, 113, 257] {
            let mut digest = Digest::checksum(algorithm, bits).unwrap();
            for chunk in input.chunks(chunk_size) {
                digest.update(chunk);
                digest.update(&[]);
            }
            let mut output = vec![0; digest.output_size];
            digest.finish(&mut output);
            let actual: String = output.iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(actual, expected, "{algorithm}/{bits}, chunks {chunk_size}");
        }
    }
}
