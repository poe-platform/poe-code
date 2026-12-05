use safe_bash_byte_codec_engine::{Decoder, Status};

fn codes(values: &[u16], minimum: u8) -> Vec<u8> {
    let clear = 1 << minimum;
    let (mut width, mut next, mut previous) = (minimum + 1, clear + 2, false);
    let (mut bits, mut buffer) = (0, 0u32);
    let mut bytes = Vec::new();
    for &code in values {
        buffer |= u32::from(code) << bits;
        bits += width;
        while bits >= 8 {
            bytes.push(buffer as u8);
            buffer >>= 8;
            bits -= 8;
        }
        if code == clear {
            (width, next, previous) = (minimum + 1, clear + 2, false);
        } else if code != clear + 1 {
            if previous && next < 4096 {
                next += 1;
                if width < 12 && next == 1 << width {
                    width += 1;
                }
            }
            previous = true;
        }
    }
    if bits != 0 {
        bytes.push(buffer as u8);
    }
    bytes
}

#[test]
fn gif_codes_keep_their_dictionary_across_bounded_transfers() {
    for minimum in 2..=8 {
        let clear = 1u16 << minimum;
        let pixels: Vec<u16> = (0..70000).map(|i| (i % 4) as u16).collect();
        let packed = codes(
            &[vec![clear], pixels.clone(), vec![clear + 1]].concat(),
            minimum,
        );
        for chunk in [1, 7, 65536] {
            let mut decoder = Decoder::gif(minimum);
            let (mut at, mut written) = (0, 0);
            loop {
                let mut output = [255; 17];
                let step = decoder.push(&packed[at..packed.len().min(at + chunk)], &mut output);
                assert_ne!(step.status, Status::Invalid);
                for (index, &value) in output[..step.written].iter().enumerate() {
                    assert_eq!(u16::from(value), pixels[written + index]);
                }
                at += step.read;
                written += step.written;
                if step.status == Status::End {
                    break;
                }
                assert!(step.read != 0 || step.written != 0);
            }
            assert_eq!(written, pixels.len());
        }
    }
}

#[test]
fn gif_next_code_clear_and_invalid_code_keep_completed_pixels() {
    for (values, expected, status) in [
        (vec![4, 1, 6, 7, 5], vec![1; 6], Status::End),
        (vec![4, 1, 6, 4, 2, 5], vec![1, 1, 1, 2], Status::End),
        (vec![4, 1, 7], vec![1], Status::Invalid),
        (vec![4, 6], vec![], Status::Invalid),
        (vec![4, 5], vec![], Status::End),
    ] {
        let mut decoder = Decoder::gif(2);
        let mut output = [0; 16];
        let step = decoder.push(&codes(&values, 2), &mut output);
        assert_eq!(step.status, status);
        assert_eq!(output[..step.written], expected);
    }
}

#[test]
fn gif_work_counts_codes_and_dictionary_links_without_charging_output_twice() {
    let mut decoder = Decoder::gif(2);
    let packed = codes(&[4, 1, 6, 7, 5], 2);
    let mut output = [0; 4];
    let step = decoder.push(&packed, &mut output);
    assert_eq!(step.status, Status::Output);
    assert_eq!(decoder.work(), 5); // Four codes and the prefix link for code 7.
    let step = decoder.push(&packed[step.read..], &mut output);
    assert_eq!(step.status, Status::End);
    assert_eq!(step.written, 2);
    assert_eq!(decoder.work(), 1); // Only the end code; pending output was already charged.
}
