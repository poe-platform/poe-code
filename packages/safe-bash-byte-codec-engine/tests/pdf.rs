use safe_bash_byte_codec_engine::{
    Status,
    pdf::{Decoder, Format},
};

fn decode(
    format: Format,
    bytes: &[u8],
    input_size: usize,
    output_size: usize,
) -> Result<Vec<u8>, Status> {
    let mut decoder = Decoder::new(format);
    let mut at = 0;
    let mut result = Vec::new();
    let mut finalize = false;
    loop {
        let end = bytes.len().min(at + input_size);
        let mut output = vec![0; output_size];
        let step = decoder.push(&bytes[at..end], &mut output, finalize || end == bytes.len());
        at += step.read;
        result.extend_from_slice(&output[..step.written]);
        match step.status {
            Status::End => return Ok(result),
            Status::Finalize => finalize = true,
            Status::Input | Status::Output => assert!(step.read > 0 || step.written > 0),
            error => return Err(error),
        }
    }
}

#[test]
fn fragmented_pdf_filters_preserve_recovery_and_end_markers() {
    for (format, input, expected) in [
        (
            Format::Hex,
            b"00 \nAf9>ignored".as_slice(),
            vec![0, 175, 144],
        ),
        (Format::Hex, b"1", vec![16]),
        (Format::Ascii85, b"z!!~ignored", vec![0; 5]),
        (Format::Ascii85, b"uuuuu", vec![8, 120, 14, 196]),
        (Format::RunLength, &[0, 1, 254], vec![1, 0, 0, 0]),
        (Format::RunLength, &[129, 255, 128, 9], vec![255; 128]),
        (Format::RunLength, &[3, 7, 9], vec![7, 9]),
    ] {
        for input_size in [1, 7, 65536] {
            for output_size in [1, 7, 65536] {
                assert_eq!(
                    decode(format, input, input_size, output_size),
                    Ok(expected.clone())
                );
            }
        }
    }
}

#[test]
fn errors_distinguish_pdf_ascii85_groups() {
    assert_eq!(
        decode(Format::Ascii85, b"!z", 1, 1),
        Err(Status::MisplacedZero)
    );
    assert_eq!(
        decode(Format::Ascii85, b"!~", 1, 1),
        Err(Status::SingleDigit)
    );
    assert_eq!(
        decode(Format::Ascii85, b"v", 1, 1),
        Err(Status::InvalidAscii85)
    );
    assert_eq!(decode(Format::Hex, b"x", 1, 1), Err(Status::InvalidHex));
}

#[test]
fn text_delimiters_defer_partial_groups_until_input_is_closed() {
    for (format, bytes, expected, status) in [
        (Format::Hex, b"A>ignored".as_slice(), vec![160], Status::End),
        (Format::Ascii85, b"!!~ignored", vec![0], Status::End),
        (Format::Ascii85, b"!~ignored", vec![], Status::SingleDigit),
    ] {
        let mut decoder = Decoder::new(format);
        let mut output = [0; 4];
        let step = decoder.push(bytes, &mut output, false);
        assert_eq!(step.status, Status::Finalize);
        assert_eq!(step.written, 0);
        let waiting = decoder.push(b"ignored", &mut output, false);
        assert_eq!(
            (waiting.read, waiting.written, waiting.status),
            (0, 0, Status::Finalize)
        );
        let step = decoder.push(&[], &mut output, true);
        assert_eq!(step.status, status);
        assert_eq!(&output[..step.written], expected);
    }
}

#[test]
fn zero_output_space_accepts_empty_streams_and_bounds_repeats() {
    for (format, bytes) in [
        (Format::Hex, b">".as_slice()),
        (Format::Ascii85, b"~"),
        (Format::RunLength, &[128]),
    ] {
        let mut decoder = Decoder::new(format);
        assert_eq!(decoder.push(bytes, &mut [], true).status, Status::End);
        let step = decoder.push(&[255], &mut [], false);
        assert_eq!((step.read, step.written, step.status), (0, 0, Status::End));
    }
    let mut decoder = Decoder::new(Format::RunLength);
    let mut output = [0; 10];
    let step = decoder.push(&[129, 65, 128], &mut output, true);
    assert_eq!(
        (step.read, step.written, step.status),
        (2, 10, Status::Output)
    );
    assert_eq!(output, [65; 10]);
}

#[test]
fn packbits_reuses_run_length_packets_with_noop_instead_of_end() {
    for input_size in [1, 7, 65536] {
        for output_size in [1, 7, 65536] {
            assert_eq!(
                decode(
                    Format::PackBits,
                    &[128, 2, 1, 2, 3, 129, 9, 128, 255, 7],
                    input_size,
                    output_size
                ),
                Ok([vec![1, 2, 3], vec![9; 128], vec![7; 2]].concat())
            );
            assert_eq!(
                decode(Format::PackBits, &[128], input_size, output_size),
                Ok(vec![])
            );
            assert_eq!(
                decode(Format::PackBits, &[2, 1, 2], input_size, output_size),
                Err(Status::TruncatedLiteral)
            );
            assert_eq!(
                decode(Format::PackBits, &[255], input_size, output_size),
                Err(Status::TruncatedRepeat)
            );
        }
    }
}

#[test]
fn packbits_validates_a_whole_literal_before_publishing_pixels() {
    let mut decoder = Decoder::new(Format::PackBits);
    let mut output = [255; 2];
    let step = decoder.push(&[2, 10, 20], &mut output, false);
    assert_eq!(
        (step.read, step.written, step.status),
        (3, 0, Status::Input)
    );
    assert_eq!(output, [255; 2]);
    let step = decoder.push(&[], &mut output, true);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::TruncatedLiteral)
    );
    assert_eq!(output, [255; 2]);
}

#[test]
fn packbits_stops_at_output_boundary_before_malformed_following_packet() {
    let mut decoder = Decoder::new(Format::PackBits);
    let mut output = [0; 2];
    let step = decoder.push(&[1, 10, 20, 255], &mut output, true);
    assert_eq!(
        (step.read, step.written, step.status),
        (3, 2, Status::Output)
    );
    assert_eq!(output, [10, 20]);
    assert_eq!(
        decoder.push(&[255], &mut output, true).status,
        Status::TruncatedRepeat
    );
}
