use poe_tesseract::cli::parse_ocrmypdf;

#[test]
fn accepts_page_selection_redo_orientation_and_cleanup() {
    for flags in [
        vec!["--redo-ocr"],
        vec!["--mode=redo"],
        vec!["--pages=1,3-5"],
        vec!["--rotate-pages", "--rotate-pages-threshold=2"],
        vec!["--clean"],
        vec!["--clean-final"],
        vec!["--remove-background"],
    ] {
        let args: Vec<String> = flags
            .iter()
            .chain(["input.pdf", "output.pdf"].iter())
            .map(|s| (*s).into())
            .collect();
        assert!(parse_ocrmypdf(&args).is_ok(), "{flags:?}");
    }
}

#[test]
fn rejects_invalid_ranges_and_conflicting_processing_modes() {
    for flags in [
        vec!["--pages=0"],
        vec!["--pages=3-1"],
        vec!["--pages=1,,2"],
        vec!["--pages=1-2-3"],
        vec!["--rotate-pages-threshold=NaN"],
        vec!["--rotate-pages-threshold=-1"],
        vec!["--rotate-pages=yes"],
        vec!["--redo-ocr", "--skip-text"],
        vec!["--redo-ocr", "--force-ocr"],
        vec!["--redo-ocr", "--deskew"],
        vec!["--redo-ocr", "--clean-final"],
        vec!["--redo-ocr", "--remove-background"],
    ] {
        let args: Vec<String> = flags
            .iter()
            .chain(["input.pdf", "output.pdf"].iter())
            .map(|s| (*s).into())
            .collect();
        assert!(parse_ocrmypdf(&args).is_err(), "{flags:?}");
    }
    assert_eq!(
        poe_tesseract::cli::page_ranges("1,3-4294967295").unwrap(),
        vec![(1, 1), (3, u32::MAX)]
    );
}
