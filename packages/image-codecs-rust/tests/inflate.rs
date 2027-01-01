use image_codecs_rust::inflate::inflate_raw_bounded;
#[test]
fn recorded_stored_fixed_and_dynamic_streams_are_bounded() {
    let expected = b"bounded first-party inflate\n".to_vec();
    let input = &[
        1, 28, 0, 227, 255, 98, 111, 117, 110, 100, 101, 100, 32, 102, 105, 114, 115, 116, 45, 112,
        97, 114, 116, 121, 32, 105, 110, 102, 108, 97, 116, 101, 10,
    ];
    let (out, used) = inflate_raw_bounded(input, expected.len()).unwrap();
    assert_eq!(out, expected);
    assert_eq!(used, input.len());
    assert!(inflate_raw_bounded(input, expected.len() - 1).is_err());
    assert!(inflate_raw_bounded(&input[..input.len() - 1], expected.len()).is_err());
    let expected = b"bounded first-party inflate\n".repeat(300);
    let input = &[
        75, 202, 47, 205, 75, 73, 77, 81, 72, 203, 44, 42, 46, 209, 45, 72, 44, 42, 169, 84, 200,
        204, 75, 203, 73, 44, 73, 229, 74, 26, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149,
        27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149,
        27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149,
        27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 149, 27, 0, 57, 0,
    ];
    let (out, used) = inflate_raw_bounded(input, expected.len()).unwrap();
    assert_eq!(out, expected);
    assert_eq!(used, input.len());
    assert!(inflate_raw_bounded(input, expected.len() - 1).is_err());
    assert!(inflate_raw_bounded(&input[..input.len() - 1], expected.len()).is_err());
    let expected = b"bounded first-party inflate\n".repeat(300);
    let input = &[
        237, 201, 177, 13, 128, 32, 16, 0, 192, 222, 41, 88, 192, 161, 32, 64, 66, 98, 208, 224,
        91, 184, 189, 99, 216, 220, 181, 87, 206, 103, 214, 86, 83, 31, 235, 142, 253, 202, 43,
        222, 52, 102, 63, 114, 180, 173, 56, 231, 156, 115, 206, 57, 231, 156, 115, 206, 57, 231,
        156, 115, 206, 57, 231, 156, 115, 206, 253, 112, 31,
    ];
    let (out, used) = inflate_raw_bounded(input, expected.len()).unwrap();
    assert_eq!(out, expected);
    assert_eq!(used, input.len());
    assert!(inflate_raw_bounded(input, expected.len() - 1).is_err());
    assert!(inflate_raw_bounded(&input[..input.len() - 1], expected.len()).is_err());
}
