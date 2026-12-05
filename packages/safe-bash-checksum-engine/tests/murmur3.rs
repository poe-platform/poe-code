use safe_bash_checksum_engine::Digest;

#[test]
fn ffmpeg_murmur3_matches_every_tail_length_and_split_input() {
    for line in include_str!("fixtures/murmur3.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let (size, hex) = line.split_once(' ').unwrap();
        let size: usize = size.parse().unwrap();
        let input: Vec<u8> = (0..size).map(|i| (i * 37 + 11) as u8).collect();
        let expected: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        for chunk_size in [1, 7, 16, 17, 1024, size.max(1)] {
            let mut hash = Digest::checksum("murmur3", 128).unwrap();
            hash.update(&[]);
            for chunk in input.chunks(chunk_size) {
                hash.update(chunk);
            }
            hash.update(&[]);
            let mut output = [0; 16];
            hash.finish(&mut output);
            assert_eq!(
                output.as_slice(),
                expected,
                "length {size}, chunks {chunk_size}"
            );
        }
    }
}
