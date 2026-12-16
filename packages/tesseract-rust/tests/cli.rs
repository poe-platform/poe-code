use poe_tesseract::cli::{Action, parse_tesseract};
use poe_tesseract::cli::{PdfAction, parse_ocrmypdf};

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|s| (*s).into()).collect()
}

#[test]
fn parses_tesseract_language_layout_and_output() {
    let Action::Recognize(request) = parse_tesseract(&args(&[
        "scan.png",
        "stdout",
        "-l",
        "kor",
        "--psm",
        "6",
        "--dpi",
        "300",
        "--tessdata-dir",
        "/models",
        "tsv",
    ]))
    .unwrap() else {
        panic!("expected recognition")
    };
    assert_eq!(request.language, "kor");
    assert_eq!(request.psm, 6);
    assert_eq!(request.output, "stdout");
    assert_eq!(request.format, "tsv");
    assert_eq!(request.tessdata_dir.as_deref(), Some("/models"));
}

#[test]
fn invalid_cli_does_not_silently_ignore_arguments() {
    for argv in [
        vec!["image.png"],
        vec!["image.png", "stdout", "--psm", "99"],
        vec!["image.png", "stdout", "--unknown"],
        vec!["image.png", "stdout", "-l"],
        vec!["image.png", "stdout", "txt", "tsv"],
    ] {
        assert!(parse_tesseract(&args(&argv)).is_err(), "{argv:?}");
    }
}

#[test]
fn tesseract_resolution_matches_the_native_signed_integer_range() {
    for dpi in ["36", "3000", "2147483647"] {
        let Action::Recognize(request) =
            parse_tesseract(&args(&["image.png", "stdout", "--dpi", dpi])).unwrap()
        else {
            panic!("expected recognition")
        };
        assert_eq!(request.dpi.to_string(), dpi);
    }
    for dpi in ["0", "-1", "2147483648"] {
        assert!(parse_tesseract(&args(&["image.png", "stdout", "--dpi", dpi])).is_err());
    }
}

#[test]
fn information_commands_need_no_input_image() {
    assert!(matches!(
        parse_tesseract(&args(&["--help"])),
        Ok(Action::Help)
    ));
    assert!(matches!(
        parse_tesseract(&args(&["--version"])),
        Ok(Action::Version)
    ));
    assert!(matches!(
        parse_tesseract(&args(&["--list-langs"])),
        Ok(Action::Languages)
    ));
}

#[test]
fn pdf_cli_explicitly_handles_existing_text_and_sidecar_output() {
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args(&[
        "--skip-text",
        "--sidecar",
        "out.txt",
        "scan.pdf",
        "out.pdf",
    ]))
    .unwrap() else {
        panic!("expected PDF recognition")
    };
    assert!(request.skip_text);
    assert_eq!(request.sidecar.as_deref(), Some("out.txt"));
    assert_eq!(request.output, "out.pdf");
}

#[test]
fn pdf_cli_matches_upstream_modes_and_output_options() {
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args(&[
        "--force-ocr",
        "--deskew",
        "--output-type=pdfa-2",
        "--optimize",
        "3",
        "--oversample",
        "1200",
        "scan.pdf",
        "out.pdf",
        "--sidecar",
    ]))
    .unwrap() else {
        panic!("expected recognition")
    };
    assert!(request.force_ocr);
    assert!(request.deskew);
    assert_eq!(request.output_type, "pdfa-2");
    assert_eq!(request.optimize, 3);
    assert_eq!(request.oversample, 1200);
    assert_eq!(request.sidecar.as_deref(), Some("out.pdf.txt"));
    for mode in ["--skip-text", "--redo-ocr"] {
        assert!(parse_ocrmypdf(&args(&["--force-ocr", mode, "in.pdf", "out.pdf"])).is_err());
    }
    assert!(parse_ocrmypdf(&args(&["--sidecar", "-", "in.pdf", "-"])).is_err());
}

#[test]
fn pdf_cli_accepts_image_resolution_and_rejects_invalid_values() {
    for args in [
        vec!["--image-dpi", "300", "scan.png", "out.pdf"],
        vec!["--image-dpi=300", "scan.jpg", "out.pdf"],
    ] {
        assert!(parse_ocrmypdf(&args.iter().map(|s| (*s).into()).collect::<Vec<_>>()).is_ok());
    }
    for dpi in ["0", "-1", "5001", "1.5", "wrong"] {
        assert!(parse_ocrmypdf(&args(&["--image-dpi", dpi, "scan.png", "out.pdf"])).is_err());
    }
}
