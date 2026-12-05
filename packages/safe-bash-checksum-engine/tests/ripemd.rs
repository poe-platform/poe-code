use safe_bash_checksum_engine::Digest;

#[test]
fn ripemd_matches_published_empty_vectors() {
    // RIPEMD specification: https://homes.esat.kuleuven.be/~bosselae/ripemd160.html
    for (algorithm, expected) in [
        ("ripemd128", "cdf26213a150dc3ecb610f18f6b38b46"),
        ("ripemd160", "9c1185a5c5e9fc54612808977ee8f548b2258d31"),
        (
            "ripemd256",
            "02ba4c4e5f8ecd1877fc52d64d30e37a2d9774fb1e5d026380ae0168e3c5522d",
        ),
        (
            "ripemd320",
            "22d65d5661536cdc75c1fdf5c6de7b41b9f27325ebc61e8557177d705a0ec880151c3a32a00899b8",
        ),
    ] {
        let mut hash = Digest::checksum(algorithm, 512).unwrap();
        hash.update(&[]);
        let mut output = vec![0; hash.output_size];
        hash.finish(&mut output);
        assert_eq!(
            output
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            expected,
            "{algorithm}"
        );
    }
}

#[test]
fn ripemd_streaming_matches_ffmpeg_vectors() {
    // FFmpeg 7.0.2: -f u8 -ar 8000 -ac 1 -i pipe:0 -c:a copy -f hash -hash RIPEMD<bits> -
    let input: Vec<u8> = (0..129).map(|i| (i * 17 + 31) as u8).collect();
    for (algorithm, expected) in [
        ("ripemd128", "e5f6682d00c0009051fe809638f02e13"),
        (
            "ripemd256",
            "56d7f6e46e14bd4938a377f39546f133bc6f963851fd7c0661530a9f5e230cff",
        ),
        (
            "ripemd320",
            "7067d9fc0eecbbbb81b15a9f274f8f00c068ee4ecf2c0e9a28b75a88e7b8aca0a750799dfb4d3f60",
        ),
    ] {
        for size in [1, 7, 63, 64, 65, 129] {
            let mut hash = Digest::checksum(algorithm, 512).unwrap();
            for chunk in input.chunks(size) {
                hash.update(chunk);
            }
            let mut output = vec![0; hash.output_size];
            hash.finish(&mut output);
            assert_eq!(
                output
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>(),
                expected,
                "{algorithm}, chunks {size}"
            );
        }
    }
}
