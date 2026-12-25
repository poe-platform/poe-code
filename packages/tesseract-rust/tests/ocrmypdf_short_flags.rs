use poe_tesseract::cli::{PdfAction, parse_ocrmypdf};

// Recorded with OCRmyPDF 16.10.4's unchanged cli.get_parser and optimize.add_options.
// PyPI wheel SHA-256: 061f3165d09ffafac975cea00803802b8a75551ada9965292ea86ea382673688.
// Only parser definitions were executed; no native OCR or upstream command runs in CI.
#[test]
fn recorded_upstream_boolean_clusters_and_separated_controls() {
    // skip_text, deskew, quiet, force_ocr, rotate_pages, clean
    for (flags, expected) in [
        (vec!["-sd"], [true, true, false, false, false, false]),
        (vec!["-s", "-d"], [true, true, false, false, false, false]),
        (vec!["-qs"], [true, false, true, false, false, false]),
        (vec!["-q", "-s"], [true, false, true, false, false, false]),
        (vec!["-qsrcd"], [true, true, true, false, true, true]),
        (vec!["-frcd"], [false, true, false, true, true, true]),
        (vec!["-sss"], [true, false, false, false, false, false]),
    ] {
        let args: Vec<_> = flags
            .iter()
            .chain([&"in.pdf", &"out.pdf"])
            .map(|s| s.to_string())
            .collect();
        let PdfAction::Recognize(request) = parse_ocrmypdf(&args).unwrap() else {
            panic!("expected recognition: {args:?}");
        };
        assert_eq!(
            [
                request.skip_text,
                request.deskew,
                request.quiet,
                request.force_ocr,
                request.rotate_pages,
                request.clean
            ],
            expected,
            "{args:?}"
        );
        assert_eq!(request.input, "in.pdf");
        assert_eq!(request.output, "out.pdf");
    }
}

#[test]
fn recorded_upstream_clusters_stop_at_an_option_that_takes_a_value() {
    for (flags, deskew, optimize, verbose) in [
        (vec!["-sdO0"], true, 0, 0),
        (vec!["-sleng"], false, 1, 0),
        (vec!["-sl", "eng"], false, 1, 0),
        (vec!["-sj2"], false, 1, 0),
        (vec!["-sv2"], false, 1, 2),
        (vec!["-sv", "--"], false, 1, 1),
    ] {
        let args: Vec<_> = flags
            .iter()
            .chain([&"in.pdf", &"out.pdf"])
            .map(|s| s.to_string())
            .collect();
        let PdfAction::Recognize(request) = parse_ocrmypdf(&args).unwrap() else {
            panic!("expected recognition: {args:?}");
        };
        assert!(request.skip_text);
        assert_eq!(request.deskew, deskew);
        assert_eq!(request.language, "eng");
        assert_eq!(request.optimize, optimize);
        assert_eq!(request.verbose, verbose);
        assert_eq!(request.input, "in.pdf");
        assert_eq!(request.output, "out.pdf");
    }
    // Upstream treats the suffix as the value of -v, not another boolean flag.
    for flag in [
        "-svs", "-sv", "-sZ", "-Zs", "-sé", "-s=1", "-s-", "-s--jobs", "-sj257",
    ] {
        let args = [flag, "in.pdf", "out.pdf"].map(String::from);
        assert_eq!(parse_ocrmypdf(&args).unwrap_err().exit_code, 2, "{args:?}");
    }
}

#[test]
fn clusters_preserve_mode_validation_and_option_terminator() {
    // Upstream argparse accepts these spellings; processing-mode validation
    // must still reject them with bad_args, just like their separated forms.
    for flags in [
        vec!["-sf"],
        vec!["-fs"],
        vec!["-s", "-f"],
        vec!["--redo-ocr", "-sd"],
        vec!["--redo-ocr", "-qd"],
    ] {
        let args: Vec<_> = flags
            .iter()
            .chain([&"in.pdf", &"out.pdf"])
            .map(|s| s.to_string())
            .collect();
        assert_eq!(parse_ocrmypdf(&args).unwrap_err().exit_code, 1, "{args:?}");
    }
    let args = ["--", "-sd", "out.pdf"].map(String::from);
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args).unwrap() else {
        panic!("expected recognition");
    };
    assert_eq!(request.input, "-sd");
    assert!(!request.skip_text);
    assert!(!request.deskew);
    assert!(matches!(
        parse_ocrmypdf(&["-sh".into()]),
        Ok(PdfAction::Help)
    ));
}
