use safe_bash_byte_codec_engine::{Status, case};

#[test]
fn simple_case_maps_without_expanding_characters() {
    for (input, upper, lower) in [('ß', 'ß', 'ß'), ('İ', 'İ', 'i'), ('Σ', 'Σ', 'σ'), ('ᾀ', 'ᾈ', 'ᾀ'), ('ᾳ', 'ᾼ', 'ᾳ')] {
        assert_eq!(case::map(input, true, true), upper);
        assert_eq!(case::map(input, false, true), lower);
        assert_eq!(case::map(input, true, false), input);
    }
}

#[test]
fn case_conversion_stops_before_overflow_and_preserves_invalid_units() {
    let mut output = [0; 5];
    let step = case::convert("ȿa".as_bytes(), &mut output[..2], true, true, false);
    assert_eq!((step.read, step.written, step.status), (0, 0, Status::Output));
    let step = case::convert(b"\xffa\xc3", &mut output, true, true, false);
    assert_eq!((step.read, step.written), (3, 3));
    assert_eq!(&output[..step.written], b"\xffA\xc3");
    let step = case::convert("éabc".as_bytes(), &mut output, true, true, true);
    assert_eq!((step.read, step.written), (2, 2));
    assert_eq!(&output[..step.written], "É".as_bytes());
}
