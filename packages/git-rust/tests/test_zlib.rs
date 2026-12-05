use git_rust::utils::zlib::zlib_inflate_bounded;
use git_rust::utils::{
    adler32, from_hex, inflate_raw_from, zlib_deflate, zlib_inflate_with_consumed,
};

#[test]
fn reads_independent_deflate_blocks_with_offsets_limits_and_unread_suffixes() {
    for line in include_str!("fixtures/deflate.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let length: usize = fields[1].parse().unwrap();
        let raw = from_hex(fields[2]).unwrap();
        let expected: Vec<u8> = (0..length)
            .map(|i| ((i * 17 + i / 7) % 251) as u8)
            .collect();
        for offset in [0, 1, 17] {
            let mut input = vec![0xff; offset];
            input.extend_from_slice(&raw);
            input.extend_from_slice(b"unread suffix");
            assert_eq!(
                inflate_raw_from(&input, offset).unwrap(),
                (expected.clone(), raw.len()),
                "{} {length}",
                fields[0]
            );
        }
        let mut wrapped = vec![0x78, 0x9c];
        wrapped.extend_from_slice(&raw);
        wrapped.extend_from_slice(&adler32(&expected).to_be_bytes());
        let consumed = wrapped.len();
        wrapped.extend_from_slice(b"unread suffix");
        assert_eq!(
            zlib_inflate_bounded(&wrapped, length).unwrap(),
            (expected.clone(), consumed)
        );
        assert_eq!(
            zlib_inflate_with_consumed(&wrapped).unwrap(),
            (expected.clone(), consumed)
        );
        if length > 0 {
            assert!(zlib_inflate_bounded(&wrapped, length - 1).is_err());
        }
        for end in 0..raw.len() {
            assert!(
                inflate_raw_from(&raw[..end], 0).is_err(),
                "accepted truncated {} {length} at {end}",
                fields[0]
            );
        }
        let encoded = zlib_deflate(&expected);
        assert_eq!(
            zlib_inflate_bounded(&encoded, length).unwrap(),
            (expected, encoded.len())
        );
    }
}

#[test]
fn rejects_invalid_offsets_and_reserved_literal_code_counts() {
    assert!(inflate_raw_from(&[3, 0], usize::MAX).is_err());
    for encoded in [
        "f5c00104000000001000000000000000000100000000000000000000000000000000000000000000800000004001",
        "fdc00104000000001000000000000000000100000000000000000000000000000000000000000000800000008002",
    ] {
        let raw = from_hex(encoded).unwrap();
        assert!(
            inflate_raw_from(&raw, 0).is_err(),
            "accepted reserved literal codes"
        );
    }
}
