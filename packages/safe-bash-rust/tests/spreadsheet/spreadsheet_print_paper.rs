use safe_bash_rust::commands::spreadsheet::print_paper_size;

fn close(actual: Option<[f64; 2]>, expected: [f64; 2]) {
    for (a, b) in actual.unwrap().into_iter().zip(expected) {
        assert!((a - b).abs() < 1e-8, "{a} != {b}");
    }
}
#[test]
fn excel_paper_ids_preserve_jis_iso_and_rotated_geometry() {
    // LibreOffice's MS-paper conversion cases, checked against Windows DMPAPER.
    // Unlike the old LibreOffice entry, 43 is a single Japanese postcard.
    for (id, size) in [
        (1, [612., 792.]),
        (4, [1224., 792.]),
        (5, [612., 1008.]),
        (20, [297., 684.]),
        (50, [684., 864.]),
        (54, [612., 792.]),
        (75, [792., 612.]),
    ] {
        close(
            print_paper_size(Some(&id.to_string()), None, None).unwrap(),
            size,
        );
    }
    for (id, size) in [
        (9, [210., 297.]),
        (12, [257., 364.]),
        (13, [182., 257.]),
        (33, [250., 353.]),
        (42, [250., 353.]),
        (43, [100., 148.]),
        (69, [200., 148.]),
        (71, [240., 332.]),
        (77, [297., 210.]),
        (84, [332., 240.]),
        (91, [105., 235.]),
        (93, [146., 215.]),
        (106, [215., 146.]),
        (118, [458., 324.]),
    ] {
        close(
            print_paper_size(Some(&id.to_string()), None, None).unwrap(),
            size.map(|n| n * 72. / 25.4),
        );
    }
    for id in 1..=118 {
        let result = print_paper_size(Some(&id.to_string()), None, None);
        if [48, 49].contains(&id) {
            assert!(result.is_err());
        } else {
            assert!(result.unwrap().unwrap().iter().all(|n| *n > 0.));
        }
    }
}
#[test]
fn custom_sizes_override_ids_in_all_ooxml_measure_units() {
    for size in ["25.4mm", "2.54cm", "1in", "72pt", "6pc", "6pi"] {
        close(
            print_paper_size(Some("9"), Some(size), Some("2in")).unwrap(),
            [72., 144.],
        );
    }
    close(
        print_paper_size(Some("999"), Some("210mm"), Some("297mm")).unwrap(),
        [210. * 72. / 25.4, 297. * 72. / 25.4],
    );
    close(
        print_paper_size(None, Some("720pt"), Some("360pt")).unwrap(),
        [720., 360.],
    );
}
#[test]
fn absent_paper_is_distinct_from_unsupported_or_malformed_settings() {
    assert_eq!(print_paper_size(None, None, None).unwrap(), None);
    assert_eq!(print_paper_size(Some("0"), None, None).unwrap(), None);
    for id in ["48", "49", "119", "256", "-1", "NaN", "9.5", "4294967296"] {
        assert!(print_paper_size(Some(id), None, None).is_err(), "{id}");
    }
    for size in [
        "", "0mm", "-1in", "NaNpt", "infpt", "1e309in", "1px", "1", "1.2.3mm",
    ] {
        assert!(
            print_paper_size(None, Some(size), Some("1in")).is_err(),
            "{size}"
        );
    }
    assert!(print_paper_size(Some("9"), Some("210mm"), None).is_err());
    assert!(print_paper_size(Some("9"), None, Some("297mm")).is_err());
}
