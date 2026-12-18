use safe_bash_byte_codec_engine::{Status, base::Decoder};

fn decode(
    name: &str,
    input: &[u8],
    ignore: bool,
    window: usize,
    capacity: usize,
) -> (Vec<u8>, Status) {
    let mut decoder = Decoder::new(name, ignore).unwrap();
    let mut result = Vec::new();
    let mut at = 0;
    loop {
        let end = input.len().min(at + window);
        let mut output = vec![0; capacity];
        let step = decoder.push(&input[at..end], &mut output, end == input.len());
        at += step.read;
        result.extend_from_slice(&output[..step.written]);
        if matches!(step.status, Status::End | Status::Invalid) {
            return (result, step.status);
        }
        assert!(step.read != 0 || step.written != 0);
    }
}

#[test]
fn base_decoders_preserve_partial_output_and_padding_across_windows() {
    for (name, input, expected, status) in [
        ("base64", "Zm9vZg", b"foof".as_slice(), Status::End),
        ("base64", "Zg=", b"f", Status::Invalid),
        ("base64", "Zh==", b"f", Status::Invalid),
        ("base64", "Zg==Zg==", b"ff", Status::End),
        ("base64", "Zg\0=", b"f", Status::Invalid),
        ("base64url", "_w==", &[255], Status::End),
        ("base32", "MY", b"", Status::Invalid),
        ("base32", "MZXW6", b"", Status::Invalid),
        ("base32", "MZXW6YTBMY", b"fooba", Status::Invalid),
        ("base32", "MY======", b"f", Status::End),
        ("base32", "MZXW6===", b"foo", Status::End),
        ("base32", "MZXW6YTB", b"fooba", Status::End),
        ("base32hex", "CO======", b"f", Status::End),
        ("base32", "MY=", b"", Status::Invalid),
        ("base32", "MZ======", b"f", Status::Invalid),
        ("base32hex", "CO", b"", Status::Invalid),
        ("base16", "fF0", &[255], Status::Invalid),
        ("base2msbf", "011001100", b"f", Status::Invalid),
        ("base2lsbf", "10000000", &[1], Status::End),
    ] {
        for window in [1, 3, 65536] {
            for capacity in [1, 7, 65536] {
                assert_eq!(
                    decode(name, input.as_bytes(), false, window, capacity),
                    (expected.to_vec(), status),
                    "{name}: {input}"
                );
            }
        }
    }
}

#[test]
fn garbage_ignoring_does_not_change_padding_validation() {
    for (name, input, expected, status) in [
        ("base64", "Z\rg\0==", b"f".as_slice(), Status::End),
        ("base32", "M\rY", b"", Status::Invalid),
        ("base32", "M\rY=", b"", Status::Invalid),
        ("base32", "M\rY======", b"f", Status::End),
        ("base16", "a!b:c?d", &[171, 205], Status::End),
    ] {
        assert_eq!(
            decode(name, input.as_bytes(), true, 1, 1),
            (expected.to_vec(), status)
        );
    }
    assert!(Decoder::new("z85", false).is_none());
}

#[test]
fn permissive_base64_preserves_quantum_boundaries_and_partial_padding() {
    for (input, expected) in [
        ("Zg=AZm8=", b"ffo".as_slice()),
        ("Zh==Zm9=", b"ffo"),
        ("Zg=", b"f"),
        ("Zm9v====Zm8=", b"foo"),
        ("Z=9v", b""),
        ("/_8=", &[255, 255]),
        ("A😊QI D!BA\r\n", &[1, 2, 3, 4]),
    ] {
        for window in [1, 3, 65536] {
            for capacity in [1, 7, 65536] {
                let mut decoder = Decoder::base64_permissive();
                let mut at = 0;
                let mut result = Vec::new();
                loop {
                    let end = input.len().min(at + window);
                    let mut output = vec![0; capacity];
                    let step = decoder.push(&input.as_bytes()[at..end], &mut output, end == input.len());
                    at += step.read;
                    result.extend_from_slice(&output[..step.written]);
                    if step.status == Status::End {
                        break;
                    }
                    assert!(step.read != 0 || step.written != 0);
                }
                assert_eq!(result, expected, "{input}: {window}/{capacity}");
            }
        }
    }
}

#[test]
fn terminal_status_waits_for_bounded_pending_output() {
    let mut decoder = Decoder::new("base64", false).unwrap();
    let step = decoder.push(b"Zm9vZh==", &mut [], true);
    assert_eq!(
        (step.read, step.written, step.status),
        (4, 0, Status::Output)
    );
    let mut output = [0; 8];
    let step = decoder.push(b"Zh==", &mut output, true);
    assert_eq!(
        (step.read, step.written, step.status),
        (4, 4, Status::Invalid)
    );
    assert_eq!(&output[..4], b"foof");
    let step = decoder.push(b"ignored", &mut output, true);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Invalid)
    );
    let mut empty = Decoder::new("base32", false).unwrap();
    assert_eq!(empty.push(b"\n", &mut [], true).status, Status::End);
}

#[test]
fn base32hex_preserves_gnu_911_passthrough_aliases_before_garbage_filtering() {
    // GNU 9.11 basenc.c translates 0..V then calls gnulib's Base32 decoder.
    // W/X/Y/Z pass through as Base32 values 22..25, unless -i removes them.
    // Recorded byte/status expectations from that source behavior, not RFC aliases.
    for (input, ignore, expected, status) in [
        ("W0======", false, &[0xb0][..], Status::End),
        ("X0======", false, &[0xb8][..], Status::End),
        ("Y0======", false, &[0xc0][..], Status::End),
        ("Z0======", false, &[0xc8][..], Status::End),
        ("M0======", false, &[0xb0][..], Status::End),
        ("N0======", false, &[0xb8][..], Status::End),
        ("O0======", false, &[0xc0][..], Status::End),
        ("P0======", false, &[0xc8][..], Status::End),
        ("W0======", true, &[][..], Status::Invalid),
        ("X0======", true, &[][..], Status::Invalid),
        ("Y0======", true, &[][..], Status::Invalid),
        ("Z0======", true, &[][..], Status::Invalid),
        ("M0======", true, &[0xb0][..], Status::End),
        ("N0======", true, &[0xb8][..], Status::End),
        ("O0======", true, &[0xc0][..], Status::End),
        ("P0======", true, &[0xc8][..], Status::End),
        ("WXYZM0======", true, &[0xb0][..], Status::End),
        ("W0======X0======", false, &[0xb0, 0xb8][..], Status::End),
        ("0W000000", false, &[5, 128, 0, 0, 0][..], Status::End),
        ("W1======", false, &[0xb0][..], Status::Invalid),
        ("X1======", false, &[0xb8][..], Status::Invalid),
        ("Y1======", false, &[0xc0][..], Status::Invalid),
        ("Z1======", false, &[0xc8][..], Status::Invalid),
        ("W0=W====", false, &[0xb0][..], Status::Invalid),
        ("=W0=====", false, &[][..], Status::Invalid),
        ("W0=====", false, &[][..], Status::Invalid),
    ] {
        for window in [1, input.len()] {
            for capacity in [1, 2, 5] {
                assert_eq!(
                    decode("base32hex", input.as_bytes(), ignore, window, capacity),
                    (expected.to_vec(), status),
                    "{input}: ignore={ignore}, window={window}, capacity={capacity}"
                );
            }
        }
    }
    for ignore in [false, true] {
        assert_eq!(
            decode("base32", b"WA======", ignore, 1, 1),
            (vec![0xb0], Status::End)
        );
    }
}
