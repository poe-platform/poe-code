use terminal_png_rust::tiff;

#[test]
fn owned_tiff_reuses_pixels_and_preserves_the_strip_and_tags() {
    for (width, height) in [(1, 1), (1, 13), (17, 1), (33, 19)] {
        for orientation in 1..=8 {
            let mut pixels = Vec::with_capacity(width * height + 55);
            pixels.extend((0..width * height).map(|i| {
                [
                    (i * 37) as u8,
                    (i * 59) as u8,
                    (i * 83) as u8,
                    (i * 101) as u8,
                ]
            }));
            let expected = pixels.clone();
            let pointer = pixels.as_ptr().cast::<u8>();
            let size = pixels.len() * 4 + 218;
            let output =
                tiff::encode_owned(width, height, pixels, 300, Some(orientation), size).unwrap();
            assert_eq!(
                output.as_ptr(),
                pointer,
                "TIFF replaced its pixel allocation"
            );
            assert_eq!(output.len(), size);
            assert_eq!(&output[..4], b"II\x2a\x00");
            let directory = u32::from_le_bytes(output[4..8].try_into().unwrap()) as usize;
            assert_eq!(directory, 8 + expected.len() * 4);
            assert_eq!(&output[8..directory], expected.as_flattened());
            assert_eq!(
                u16::from_le_bytes(output[directory..directory + 2].try_into().unwrap()),
                15
            );
            let decoded = tiff::decode(&output, 1 << 20).unwrap();
            assert_eq!(
                (
                    decoded.width,
                    decoded.height,
                    decoded.density,
                    decoded.orientation
                ),
                (width, height, 300, Some(orientation))
            );
            assert_eq!(decoded.pixels, expected);
        }
    }
}

#[test]
fn owned_tiff_checks_dimensions_pixels_and_exact_output_limits() {
    for (width, height, pixels) in [
        (0, 1, vec![]),
        (1, 0, vec![]),
        (1, 1, vec![]),
        (1, 1, vec![[0; 4]; 2]),
        (usize::MAX, 2, vec![]),
    ] {
        assert!(tiff::encode_owned(width, height, pixels, 72, None, usize::MAX).is_err());
    }
    assert!(tiff::encode_owned(1, 1, vec![[255; 4]], 72, None, 221).is_err());
    let encoded = tiff::encode_owned(1, 1, vec![[255; 4]], 72, None, 222).unwrap();
    let decoded = tiff::decode(&encoded, 1024).unwrap();
    assert_eq!(decoded.orientation, Some(1));
    assert_eq!(decoded.density, 72);
    assert_eq!(decoded.pixels, [[255; 4]]);
}

#[test]
fn appending_rgba_directories_checks_offsets_and_preserves_existing_bytes() {
    let mut output = tiff::encode_owned(1, 1, vec![[1, 2, 3, 4]], 72, None, 222).unwrap();
    let first = output.clone();
    let strip = output.len();
    output.extend_from_slice(&[5, 6, 7, 8, 9, 10, 11, 12]);
    let before = output.clone();
    let size = output.len() + 210;
    for (width, height, offset, limit) in [
        (2, 1, strip, size - 1),
        (3, 1, strip, size),
        (2, 1, output.len() + 1, size),
        (2, 1, 0, size),
    ] {
        assert!(
            tiff::finish_rgba_page(&mut output, width, height, 144, Some(6), offset, limit)
                .is_err()
        );
        assert_eq!(output, before);
    }
    let directory = tiff::finish_rgba_page(&mut output, 2, 1, 144, Some(6), strip, size).unwrap();
    assert_eq!(&output[..first.len()], first);
    assert_eq!(directory, before.len());
    assert_eq!(output.len(), size);
    let first_directory = u32::from_le_bytes(output[4..8].try_into().unwrap()) as usize;
    let next = first_directory + 2 + 15 * 12;
    output[next..next + 4].copy_from_slice(&(directory as u32).to_le_bytes());
    // Inspect the second page independently, including absolute offsets.
    let tags: std::collections::BTreeMap<_, _> = output[directory + 2..directory + 2 + 15 * 12]
        .as_chunks::<12>()
        .0
        .iter()
        .map(|entry| {
            (
                u16::from_le_bytes(entry[..2].try_into().unwrap()),
                u32::from_le_bytes(entry[8..12].try_into().unwrap()),
            )
        })
        .collect();
    assert_eq!(
        (tags[&256], tags[&257], tags[&273], tags[&274], tags[&279]),
        (2, 1, strip as u32, 6, 8)
    );
    assert_eq!(&output[strip..strip + 8], &[5, 6, 7, 8, 9, 10, 11, 12]);
}
