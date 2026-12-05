use terminal_png_rust::lzw::{MsbBitWriter, decode};

fn codes(values: &[u64]) -> Vec<u8> {
    let mut writer = MsbBitWriter::new();
    for &value in values {
        writer.write_bits(value, 9);
    }
    writer.finish()
}

#[test]
fn output_limits_preserve_prefix_and_error_precedence() {
    for (values, limit, expected, error) in [
        (vec![256, 65, 258, 257], 4, vec![42, 65, 65, 65], None),
        (
            vec![256, 65, 258, 257],
            3,
            vec![42, 65, 65],
            Some("LZW output exceeds byte limit"),
        ),
        (
            vec![256, 65, 511],
            2,
            vec![42, 65],
            Some("LZW output exceeds byte limit"),
        ),
        (
            vec![256, 65, 511],
            3,
            vec![42, 65],
            Some("Invalid LZW code"),
        ),
        (vec![256, 65], 2, vec![42, 65], Some("Truncated LZW stream")),
        (vec![256, 257], 0, vec![42], None),
    ] {
        let mut output = vec![42];
        assert_eq!(decode(&codes(&values), 1., limit, &mut output).err(), error);
        assert_eq!(output, expected);
    }
}
