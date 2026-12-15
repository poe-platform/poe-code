use safe_bash_command_awk::format_number;

#[test]
fn numeric_fields_admit_signs_prefixes_and_padding_before_allocation() {
    for conversion in ['d', 'i', 'u', 'o', 'x', 'X', 'f', 'F', 'e', 'E', 'g', 'G', 'a', 'A'] {
        for flags in ["", "+0", " #", "-#"] {
            for number in [0.0, -0.5, 1.0, -1.0, 1e20, f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
                let expected = format_number(number, conversion, Some(10), flags, 24, |_| true).unwrap();
                assert_eq!(format_number(number, conversion, Some(10), flags, 24, |length| length <= expected.len()).unwrap(), expected);
                assert!(format_number(number, conversion, Some(10), flags, 24, |length| length < expected.len()).is_err());
                assert!(format_number(number, conversion, None, flags, 1_000_000_000, |length| length <= 1024).is_err());
            }
            for precision in [1_000_000_000, usize::MAX] {
                if flags.contains('#') || !matches!(conversion, 'g' | 'G') {
                    assert!(format_number(1.0, conversion, Some(precision), flags, 0, |length| length <= 1024).is_err());
                }
            }
        }
    }
}
