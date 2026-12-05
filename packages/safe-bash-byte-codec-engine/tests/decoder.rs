use safe_bash_byte_codec_engine::{Decoder, Encoder, Status};

fn encoded(input: &[u8]) -> Vec<u8> {
    let mut encoder = Encoder::default();
    let mut output = Vec::new();
    encoder.push(input, &mut output);
    encoder.finish(&mut output);
    output
}

#[test]
fn output_windows_bound_expansion_before_copying() {
    let bytes = encoded(&vec![65; 65536]);
    let mut decoder = Decoder::new(1.0);
    let mut output = [0; 10];
    let step = decoder.push(&bytes, &mut output);
    assert_eq!(step.status, Status::Output);
    assert_eq!(step.written, 10);
    assert!(step.read < bytes.len());
    assert_eq!(output, [65; 10]);
}

#[test]
fn clear_and_end_codes_need_no_output_space() {
    let mut decoder = Decoder::new(1.0);
    let step = decoder.push(&[128, 64, 64], &mut []);
    assert_eq!(step.status, Status::End);
    assert_eq!((step.read, step.written), (3, 0));
}

#[test]
fn malformed_codes_preserve_only_the_completed_prefix() {
    let mut decoder = Decoder::new(1.0);
    let mut output = [0; 16];
    let step = decoder.push(&[32, 255, 192], &mut output);
    assert_eq!(step.status, Status::Invalid);
    assert_eq!(step.written, 1);
    assert_eq!(output[0], 65);
}

#[test]
fn phrases_and_widths_survive_input_and_output_boundaries() {
    for length in [254, 1528, 7152, 65537] {
        let input: Vec<_> = (0..length).map(|i| (i * 37 + i / 256) as u8).collect();
        let bytes = encoded(&input);
        for input_chunk in [1, 7, 65536] {
            for output_chunk in [1, 7, 65536] {
                let mut decoder = Decoder::new(1.0);
                let mut output = Vec::new();
                let mut at = 0;
                loop {
                    let mut window = vec![0; output_chunk];
                    let step =
                        decoder.push(&bytes[at..bytes.len().min(at + input_chunk)], &mut window);
                    at += step.read;
                    output.extend_from_slice(&window[..step.written]);
                    if step.status == Status::End {
                        break;
                    }
                    assert_ne!(step.status, Status::Invalid);
                    assert!(step.read > 0 || step.written > 0);
                }
                assert_eq!(output, input);
            }
        }
    }
}
