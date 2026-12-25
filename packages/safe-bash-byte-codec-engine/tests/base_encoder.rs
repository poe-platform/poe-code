use safe_bash_byte_codec_engine::{Status, base::Encoder};

#[test]
fn encoding_is_independent_of_input_and_output_windows() {
    for (name, expected) in [
        ("base64", "AAH+/w=="),
        ("base64url", "AAH-_w=="),
        ("base32", "AAA757Y="),
        ("base32hex", "000VTVO="),
        ("base16", "0001FEFF"),
        ("base2msbf", "00000000000000011111111011111111"),
        ("base2lsbf", "00000000100000000111111111111111"),
    ] {
        for wrap in [0, 1, 3, 8, 76, 4294967297] {
            let expected = if wrap == 0 {
                expected.to_string()
            } else {
                expected
                    .as_bytes()
                    .chunks(wrap as usize)
                    .map(|line| format!("{}\n", std::str::from_utf8(line).unwrap()))
                    .collect()
            };
            for window in [1, 3, 4] {
                for capacity in [1, 2, 7, 16] {
                    let mut encoder = Encoder::new(name, wrap).unwrap();
                    let input = [0, 1, 254, 255];
                    let mut at = 0;
                    let mut result = Vec::new();
                    loop {
                        let end = input.len().min(at + window);
                        let mut output = vec![0; capacity];
                        let step = encoder.push(&input[at..end], &mut output, end == input.len());
                        at += step.read;
                        result.extend_from_slice(&output[..step.written]);
                        if step.status == Status::End {
                            break;
                        }
                        assert!(step.read != 0 || step.written != 0);
                    }
                    assert_eq!(at, input.len());
                    assert_eq!(
                        result,
                        expected.as_bytes(),
                        "{name} wrap={wrap} window={window} capacity={capacity}"
                    );
                    let step = encoder.push(b"ignored", &mut [0; 16], true);
                    assert_eq!((step.read, step.written, step.status), (0, 0, Status::End));
                }
            }
        }
    }
}

#[test]
fn incomplete_symbols_wait_for_eof_but_complete_symbols_do_not() {
    let mut encoder = Encoder::new("base64", 0).unwrap();
    let mut output = [0; 16];
    let step = encoder.push(b"f", &mut output, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (1, 1, Status::Input)
    );
    assert_eq!(&output[..step.written], b"Z");
    let step = encoder.push(b"", &mut [], true);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Output)
    );
    let step = encoder.push(b"", &mut output, true);
    assert_eq!(step.status, Status::End);
    assert_eq!(&output[..step.written], b"g==");
    for name in ["base64", "base32", "base16", "base2lsbf"] {
        let mut empty = Encoder::new(name, 1).unwrap();
        assert_eq!(empty.push(b"", &mut [], true).status, Status::End);
    }
    assert!(Encoder::new("z85", 0).is_none());
}

#[test]
fn unwrapped_base64_matches_rfc4648_vectors() {
    for (input, expected) in [
        ("", ""),
        ("f", "Zg=="),
        ("fo", "Zm8="),
        ("foo", "Zm9v"),
        ("foob", "Zm9vYg=="),
        ("fooba", "Zm9vYmE="),
        ("foobar", "Zm9vYmFy"),
    ] {
        assert_eq!(
            safe_bash_byte_codec_engine::base::base64_encode(input.as_bytes()),
            expected
        );
    }
}

#[test]
fn base64_groups_preserve_tails_wrapping_and_bounded_output() {
    for (name, group, tails) in [
        ("base64", "+///", ["", "+w==", "+/8="]),
        ("base64url", "-___", ["", "-w==", "-_8="]),
    ] {
        for (tail, suffix) in tails.iter().enumerate() {
            let input: Vec<u8> = [251, 255, 255]
                .into_iter()
                .cycle()
                .take(96 + tail)
                .collect();
            let expected = group.repeat(32) + suffix;
            if name == "base64" {
                assert_eq!(
                    safe_bash_byte_codec_engine::base::base64_encode(&input),
                    expected
                );
            }
            for wrap in [0, 1, 3, 4, 5, 76] {
                let expected = if wrap == 0 {
                    expected.clone()
                } else {
                    expected
                        .as_bytes()
                        .chunks(wrap as usize)
                        .map(|line| format!("{}\n", std::str::from_utf8(line).unwrap()))
                        .collect()
                };
                for window in [1, 2, 3, 4, 7, input.len()] {
                    for capacity in [1, 2, 3, 4, 5, 7, 8, 128] {
                        let mut encoder = Encoder::new(name, wrap).unwrap();
                        // Start with pending output and a partial input quantum.
                        let first = encoder.push(&input[..1], &mut [], false);
                        assert_eq!(
                            (first.read, first.written, first.status),
                            (1, 0, Status::Output)
                        );
                        let mut at = first.read;
                        let mut result = Vec::new();
                        loop {
                            let end = input.len().min(at + window);
                            let mut buffer = vec![0xa5; capacity + 2];
                            let step = encoder.push(
                                &input[at..end],
                                &mut buffer[1..=capacity],
                                end == input.len(),
                            );
                            assert!(step.read <= end - at && step.written <= capacity);
                            assert_eq!(buffer[0], 0xa5);
                            assert!(buffer[step.written + 1..].iter().all(|&byte| byte == 0xa5));
                            at += step.read;
                            result.extend_from_slice(&buffer[1..=step.written]);
                            if step.status == Status::End {
                                break;
                            }
                            assert!(step.read != 0 || step.written != 0);
                        }
                        assert_eq!(at, input.len());
                        assert_eq!(
                            result,
                            expected.as_bytes(),
                            "{name}: tail={tail} wrap={wrap} window={window} capacity={capacity}"
                        );
                        let step = encoder.push(b"ignored", &mut [0; 16], true);
                        assert_eq!((step.read, step.written, step.status), (0, 0, Status::End));
                    }
                }
            }
        }
    }
}
