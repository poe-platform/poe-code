use super::*;

#[test]
fn empty_stream_matches_bzip2() {
    assert_eq!(compress(b"", 9), b"BZh9\x17\x72\x45\x38\x50\x90\0\0\0\0");
}

#[test]
fn streaming_input_and_output_match_whole_input_encoding() {
    let input = b"streamed bzip2 data\0\xff".repeat(3000);
    let expected = compress(&input, 6);
    for capacity in [1, 13, 65536] {
        let mut stream = Stream::new(false, 6, usize::MAX, false, 0).unwrap();
        let mut offset = 0;
        let mut actual = Vec::new();
        let mut buffer = vec![0; capacity];
        loop {
            let end = (offset + 731).min(input.len());
            let action = if end == input.len() {
                BZ_FINISH
            } else {
                BZ_RUN
            };
            let (read, written, status) = stream.step(&input[offset..end], &mut buffer, action);
            offset += read;
            actual.extend_from_slice(&buffer[..written]);
            if status == BZ_STREAM_END {
                break;
            }
            assert!(matches!(status, BZ_RUN_OK | BZ_FINISH_OK));
            assert!(read > 0 || written > 0);
        }
        assert_eq!(actual, expected);
    }
}

#[test]
fn small_decoder_uses_less_memory_and_releases_allocations() {
    let input = b"small decoder\0\xff".repeat(100);
    let encoded = compress(&input, 9);
    let mut peaks = Vec::new();
    for small in [false, true] {
        let mut stream = Stream::new(true, 9, 8 * 1024 * 1024, small, 0).unwrap();
        let mut output = vec![0; input.len()];
        let (read, written, status) = stream.step(&encoded, &mut output, BZ_RUN);
        assert_eq!(
            (read, written, status),
            (encoded.len(), input.len(), BZ_STREAM_END)
        );
        assert_eq!(output, input);
        peaks.push(stream.memory.peak);
        stream.close();
        assert_eq!(stream.memory.used, 0);
    }
    assert!(peaks[1] < peaks[0]);
    for limit in [1024, 65536, 500000, 4000000] {
        assert!(Stream::new(false, 9, limit, false, 0).is_err());
    }
}

#[test]
fn decoder_releases_partial_allocations_when_the_block_exceeds_its_limit() {
    let encoded = compress(b"bounded decode", 9);
    let mut stream = Stream::new(true, 9, 65536, false, 0).unwrap();
    let (_, _, status) = stream.step(&encoded, &mut [0; 64], BZ_RUN);
    assert_eq!(status, BZ_MEM_ERROR);
    stream.close();
    assert_eq!(stream.memory.used, 0);
}
