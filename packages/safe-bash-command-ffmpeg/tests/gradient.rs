use safe_bash_command_ffmpeg::{Format, Operation, filter};

fn decode(hex: &str) -> Vec<u8> {
    hex.as_bytes()
        .as_chunks::<2>().0.iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn native_gradient_frames_across_tiles() {
    for line in include_str!("fixtures/gradient.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let width: usize = fields[1].parse().unwrap();
        let height: usize = fields[2].parse().unwrap();
        let scale = fields[3].parse().unwrap();
        let delta = fields[4].parse().unwrap();
        let operation = match fields[0] {
            "sobel" => Operation::Sobel { scale, delta },
            "prewitt" => Operation::Prewitt { scale, delta },
            "roberts" => Operation::Roberts { scale, delta },
            "kirsch" => Operation::Kirsch { scale, delta },
            _ => panic!("unknown gradient"),
        };
        let input = decode(fields[5]);
        let expected = decode(fields[6]);
        for tile in [1, 2, 3, 7, 1024, width] {
            let mut output = vec![0; input.len()];
            for y in 0..height {
                let top = if y == 0 { 1.min(height - 1) } else { y - 1 };
                let bottom = (y + 1).min(height - 1);
                for x in (0..width).step_by(tile) {
                    let end = (x + tile).min(width);
                    let left = x.saturating_sub(1);
                    let right = (end + 1).min(width);
                    let rows =
                        [top, y, bottom].map(|row| &input[row * width + left..row * width + right]);
                    filter(
                        rows,
                        &mut output[y * width + x..y * width + end],
                        x - left,
                        Format::Gray8,
                        operation,
                        0,
                        0,
                    );
                }
            }
            assert_eq!(
                output, expected,
                "{} {width}x{height} scale={scale} delta={delta} tile={tile}",
                fields[0]
            );
        }
    }
}
