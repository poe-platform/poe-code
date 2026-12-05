use safe_bash_byte_codec_engine::{Status, packbits};

#[test]
fn preserves_literal_repeat_and_packet_boundaries() {
    let cases = [
        (vec![], vec![]),
        (vec![7], vec![0, 7]),
        (vec![7, 7], vec![1, 7, 7]),
        (vec![7, 7, 7], vec![254, 7]),
        (vec![7; 128], vec![129, 7]),
        (vec![7; 129], vec![129, 7, 0, 7]),
        (vec![1, 2, 7, 7, 7, 3, 3], vec![1, 1, 2, 254, 7, 1, 3, 3]),
        (
            (0..129).collect(),
            [vec![127], (0..128).collect(), vec![0, 128]].concat(),
        ),
    ];
    for (input, expected) in cases {
        let mut output = [0; 256];
        let step = packbits::encode(&input, &mut output, true, false);
        assert_eq!(step.status, Status::End);
        assert_eq!(step.read, input.len());
        assert_eq!(&output[..step.written], expected);
    }
}

#[test]
fn waits_for_lookahead_and_complete_packet_capacity() {
    let mut output = [0; 129];
    let step = packbits::encode(&[3; 129], &mut output, false, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Input)
    );
    let step = packbits::encode(&[3; 130], &mut output[..1], false, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Output)
    );
    let step = packbits::encode(&[3; 130], &mut output, false, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (128, 2, Status::Input)
    );
    assert_eq!(&output[..2], &[129, 3]);
}

#[test]
fn bounded_windows_preserve_packets() {
    let input: Vec<_> = (0..150_000)
        .map(|index| if index % 499 < 255 { 19 } else { index as u8 })
        .collect();
    let mut expected = vec![0; input.len() * 2];
    let step = packbits::encode(&input, &mut expected, true, false);
    assert_eq!(step.status, Status::End);
    expected.truncate(step.written);
    for window in [130, 131, 1024, 65536] {
        for capacity in [129, 130, 4096] {
            let mut result = Vec::new();
            let mut output = vec![0; capacity];
            let mut at = 0;
            while at < input.len() {
                let end = (at + window).min(input.len());
                let step =
                    packbits::encode(&input[at..end], &mut output, end == input.len(), false);
                assert!(step.read > 0);
                at += step.read;
                result.extend_from_slice(&output[..step.written]);
            }
            assert_eq!(result, expected);
        }
    }
}
