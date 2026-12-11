use safe_bash_command_ffmpeg::{Format, Operation, filter};

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>().0.iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn native_ffmpeg_frames_and_horizontal_tiles() {
    for line in include_str!("fixtures/morphology.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let operation = match fields[0] {
            "deflate" => Operation::Deflate,
            "inflate" => Operation::Inflate,
            "erosion" => Operation::Erosion,
            "dilation" => Operation::Dilation,
            _ => panic!("unknown operation"),
        };
        let width: usize = fields[1].parse().unwrap();
        let height: usize = fields[2].parse().unwrap();
        let threshold: u16 = fields[3].parse().unwrap();
        let coordinates: u8 = fields[4].parse().unwrap();
        let input = decode(fields[5]);
        let expected = decode(fields[6]);
        for tile in 1..=width {
            let mut output = vec![0; input.len()];
            for y in 0..height {
                for x in (0..width).step_by(tile) {
                    let end = (x + tile).min(width);
                    let left = x.saturating_sub(1);
                    let right = (end + 1).min(width);
                    let rows = [y.saturating_sub(1), y, (y + 1).min(height - 1)]
                        .map(|row| &input[row * width + left..row * width + right]);
                    filter(
                        rows,
                        &mut output[y * width + x..y * width + end],
                        x - left,
                        Format::Gray8,
                        operation,
                        threshold,
                        coordinates,
                    );
                }
            }
            assert_eq!(
                output, expected,
                "{} threshold={threshold} mask={coordinates} tile={tile}",
                fields[0]
            );
        }
    }
}

#[test]
fn sixteen_bit_endianness_and_saturating_thresholds() {
    for format in [Format::Gray16Le, Format::Gray16Be] {
        let encode = |value: u16| match format {
            Format::Gray16Be => value.to_be_bytes(),
            _ => value.to_le_bytes(),
        };
        let input: Vec<_> = [65535, 0, 500].into_iter().flat_map(encode).collect();
        for (operation, expected) in [
            (Operation::Dilation, [65535, 12, 500]),
            (Operation::Erosion, [65523, 0, 488]),
        ] {
            let mut output = vec![0; input.len()];
            filter([&input; 3], &mut output, 0, format, operation, 12, 255);
            assert_eq!(
                output,
                expected.into_iter().flat_map(encode).collect::<Vec<_>>()
            );
        }
    }
}

#[test]
fn grayscale_rgba_keeps_alpha_and_supports_packed_output() {
    let input = [20, 20, 20, 1, 200, 200, 200, 2];
    let mut output = [0; 8];
    filter(
        [&input; 3],
        &mut output,
        0,
        Format::Rgba8,
        Operation::Dilation,
        65535,
        255,
    );
    assert_eq!(output, [200, 200, 200, 1, 200, 200, 200, 2]);
    let mut packed = [0; 2];
    filter(
        [&input; 3],
        &mut packed,
        0,
        Format::RgbaToGray8,
        Operation::Deflate,
        65535,
        255,
    );
    assert_eq!(packed, [20, 65]);
}

#[test]
fn one_pixel_rows_and_disabled_coordinates() {
    for operation in [
        Operation::Deflate,
        Operation::Inflate,
        Operation::Erosion,
        Operation::Dilation,
    ] {
        let mut output = [0];
        filter(
            [&[173]; 3],
            &mut output,
            0,
            Format::Gray8,
            operation,
            65535,
            255,
        );
        assert_eq!(output, [173]);
    }
    let input = [0, 255, 7];
    for operation in [Operation::Erosion, Operation::Dilation] {
        let mut output = [0; 3];
        filter(
            [&input; 3],
            &mut output,
            0,
            Format::Gray8,
            operation,
            65535,
            0,
        );
        assert_eq!(output, input);
    }
}
