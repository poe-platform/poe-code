use safe_bash_byte_codec_engine::{Status, z85::Codec};

fn convert(
    decode: bool,
    ignore: bool,
    wrap: u64,
    input: &[u8],
    window: usize,
    capacity: usize,
) -> (Vec<u8>, Status) {
    let mut codec = Codec::new(decode, ignore, wrap);
    let mut at = 0;
    let mut result = Vec::new();
    loop {
        let end = input.len().min(at + window);
        let mut output = vec![0; capacity];
        let step = codec.push(&input[at..end], &mut output, end == input.len());
        at += step.read;
        result.extend_from_slice(&output[..step.written]);
        if matches!(step.status, Status::End | Status::Invalid) {
            return (result, step.status);
        }
        assert!(step.read != 0 || step.written != 0);
    }
}

#[test]
fn zmq_vector_and_gnu_failures_survive_fragmentation() {
    let vector = [0x86, 0x4f, 0xd2, 0x6f, 0xb5, 0x59, 0xf7, 0x5b];
    for window in [1, 3, 8, 65536] {
        for capacity in [1, 4, 11, 65536] {
            assert_eq!(
                convert(false, false, 0, &vector, window, capacity),
                (b"HelloWorld".to_vec(), Status::End)
            );
            assert_eq!(
                convert(true, false, 0, b"HelloWorld", window, capacity),
                (vector.to_vec(), Status::End)
            );
            for (input, ignore, expected, status) in [
                (b"00000#####".as_slice(), false, vec![0; 4], Status::Invalid),
                (b"00000\0", true, vec![0; 4], Status::Invalid),
                (b"00\r000", false, vec![], Status::Invalid),
                (b"00\r000", true, vec![0; 4], Status::End),
                (b"00\n000", false, vec![0; 4], Status::End),
                (b"00000a", false, vec![0; 4], Status::Invalid),
            ] {
                assert_eq!(
                    convert(true, ignore, 0, input, window, capacity),
                    (expected, status)
                );
            }
        }
    }
}

#[test]
fn wrapping_waits_for_the_next_symbol_or_successful_finalization() {
    let mut codec = Codec::new(false, false, 5);
    let mut output = [0; 16];
    let step = codec.push(&[0; 4], &mut output, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (4, 5, Status::Input)
    );
    assert_eq!(&output[..step.written], b"00000");
    let step = codec.push(&[], &mut [], true);
    assert_eq!(step.status, Status::Output);
    let step = codec.push(&[], &mut output, true);
    assert_eq!((step.read, step.written, step.status), (0, 1, Status::End));
    assert_eq!(output[0], b'\n');
    assert_eq!(codec.push(&[0; 4], &mut output, true).written, 0);
    assert_eq!(
        convert(false, false, 1, &[0; 4], 1, 1),
        (b"0\n0\n0\n0\n0\n".to_vec(), Status::End)
    );
    assert_eq!(convert(false, false, 1, &[], 1, 1), (vec![], Status::End));
}
