use safe_bash_rust::{SafeBashFs, Shell, commands::archive::crop_png};
use terminal_png_rust::png;

fn tagged_png(source: &[u8], orientation: u8) -> Vec<u8> {
    let mut output = source[..33].to_vec();
    let mut density = 11811u32.to_be_bytes().to_vec();
    density.extend(11811u32.to_be_bytes());
    density.push(1);
    let mut exif = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    exif.extend(u16::from(orientation).to_le_bytes());
    exif.extend([0; 6]);
    for (kind, data) in [(b"pHYs", density), (b"eXIf", exif)] {
        output.extend((data.len() as u32).to_be_bytes());
        let at = output.len();
        output.extend(kind);
        output.extend(data);
        output.extend(png::crc32(&output[at..]).to_be_bytes());
    }
    output.extend(&source[33..]);
    output
}

#[test]
fn direct_crop_matches_magick_pixels_channels_and_metadata() {
    for (width, height) in [(1, 1), (1, 17), (17, 1), (33, 17)] {
        let rgba: Vec<_> = (0..width * height)
            .flat_map(|i| {
                [
                    (i * 73) as u8,
                    (i * 59 + 11) as u8,
                    (i * 31 + 17) as u8,
                    (i * 47) as u8,
                ]
            })
            .collect();
        let original = tagged_png(&png::encode(width, height, &rgba).unwrap(), 6);
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/original.png", &original).unwrap();
        for channels in [
            "",
            "-alpha off",
            "-colorspace gray",
            "-colorspace gray -alpha off",
        ] {
            let result = shell
                .exec(&format!("magick /original.png {channels} /input.png"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let input = fs.read_file("/input.png").unwrap();
            for [left, top, w, h] in [
                [0, 0, width, height],
                [width - 1, height - 1, 1, 1],
                [0, 0, 1, height],
                [0, 0, width, 1],
                [
                    width / 2,
                    height / 2,
                    width - width / 2,
                    height - height / 2,
                ],
            ] {
                let result = shell
                    .exec(&format!(
                        "magick /input.png -crop {w}x{h}+{left}+{top} +repage /output.png"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let expected = fs.read_file("/output.png").unwrap();
                for output in [
                    crop_png(&input, [left, top, w, h], 1 << 20, expected.len()).unwrap(),
                    crop_png(input.clone(), [left, top, w, h], 1 << 20, expected.len()).unwrap(),
                ] {
                    assert_eq!(
                        output, expected,
                        "{width}x{height} {channels}: {left},{top} {w}x{h}"
                    );
                    let decoded = png::decode(&output, 1 << 20).unwrap();
                    assert_eq!((decoded.width, decoded.height), (w as usize, h as usize));
                    assert_eq!(decoded.density, 300);
                    assert_eq!(decoded.orientation, Some(6));
                }
                assert!(crop_png(&input, [left, top, w, h], 1 << 20, expected.len() - 1).is_err());
            }
        }
    }
}

#[test]
fn direct_crop_preserves_all_orientation_tags_without_rotating_pixels() {
    let pixels: Vec<_> = (0..15).flat_map(|i| [i, i * 7, i * 11, i * 17]).collect();
    let original = png::encode(5, 3, &pixels).unwrap();
    for orientation in 1..=8 {
        let source = tagged_png(&original, orientation);
        let output = crop_png(source, [2, 1, 2, 2], 1 << 20, 1 << 20).unwrap();
        let decoded = png::decode(&output, 1 << 20).unwrap();
        assert_eq!(decoded.orientation, Some(orientation));
        assert_eq!(decoded.density, 300);
        assert_eq!(
            decoded.pixels.as_flattened(),
            [pixels[28..36].to_vec(), pixels[48..56].to_vec()].concat()
        );
    }
}

#[test]
fn direct_crop_rejects_invalid_bounds_and_budgets() {
    let input = png::encode(3, 2, &[17, 29, 51, 127].repeat(6)).unwrap();
    for rect in [
        [0, 0, 0, 1],
        [0, 0, 1, 0],
        [3, 0, 1, 1],
        [0, 2, 1, 1],
        [2, 1, 2, 1],
        [u32::MAX, 0, 2, 1],
    ] {
        assert!(crop_png(&input, rect, 1 << 20, 1 << 20).is_err());
    }
    for end in 0..input.len() {
        assert!(crop_png(&input[..end], [0, 0, 1, 1], 1 << 20, 1 << 20).is_err());
    }
    assert!(crop_png(&input, [0, 0, 1, 1], input.len() - 1, 1 << 20).is_err());
    assert!(crop_png(&input, [0, 0, 1, 1], 1 << 20, 0).is_err());
    assert!(crop_png(b"not a PNG", [0, 0, 1, 1], 1 << 20, 1 << 20).is_err());
    let large = png::encode(256, 256, &[17, 29, 51, 127].repeat(256 * 256)).unwrap();
    assert!(crop_png(&large, [0, 0, 1, 1], 256 * 256 * 4 - 1, 1 << 20).is_err());
}
