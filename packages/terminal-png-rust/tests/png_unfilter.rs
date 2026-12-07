use terminal_png_rust::png::{crc32, unfilter_row};

#[test]
fn filters_match_independent_vectors_across_rows_and_chunks() {
    for line in include_str!("../../safe-bash-byte-codec-engine/tests/fixtures/png-unfilter.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<usize> = line
            .split_whitespace()
            .map(|n| n.parse().unwrap())
            .collect();
        let previous: Vec<u8> = (0..fields[1]).map(|i| (i * 73 + 91) as u8).collect();
        for offset in [0, 1] {
            let mut row = vec![0; offset];
            row.extend((0..fields[0]).map(|i| (i * 197 + 11) as u8));
            unfilter_row(&mut row[offset..], &previous, fields[2], fields[3] as u8).unwrap();
            assert_eq!(
                crc32(&row[offset..]),
                fields[4] as u32,
                "{line}, offset={offset}"
            );
        }
        if fields[2] == 9999 {
            let mut row: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
            unfilter_row(&mut row, &previous, usize::MAX, fields[3] as u8).unwrap();
            assert_eq!(crc32(&row), fields[4] as u32, "{line}, maximal stride");
        }
    }
}

#[test]
fn empty_rows_and_invalid_filters_keep_existing_behavior() {
    for filter in 0..=255 {
        assert_eq!(unfilter_row(&mut [], &[1, 2], usize::MAX, filter), Ok(()));
        if filter > 4 {
            let mut row = [1, 2, 3];
            assert_eq!(
                unfilter_row(&mut row, &[4, 5, 6], 1, filter),
                Err("Invalid PNG filter")
            );
            assert_eq!(row, [1, 2, 3]);
        }
    }
}
