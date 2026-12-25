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
    ] {
        assert!(parse_tesseract(&args(&argv)).is_err(), "{argv:?}");
    }
}

#[test]
fn tesseract_resolution_matches_the_native_signed_integer_range() {
    let Action::Recognize(request) = parse_tesseract(&args(&["image.png", "stdout"])).unwrap()
    else {
        panic!("expected recognition")
    };
    assert_eq!(request.dpi, None);
    for dpi in ["36", "3000", "2147483647"] {
        let Action::Recognize(request) =
            parse_tesseract(&args(&["image.png", "stdout", "--dpi", dpi])).unwrap()
        else {
            panic!("expected recognition")
        };
        assert_eq!(request.dpi.unwrap().to_string(), dpi);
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
        Ok(Action::Languages(None))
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
    assert_eq!(request.output_type, "pdfa");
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

#[test]
fn pdf_cli_accepts_metadata_and_bounded_automation_controls() {
    for flags in [
        vec![
            "--title",
            "Résumé",
            "--author=Writer",
            "--subject",
            "",
            "--keywords=a,b",
        ],
        vec!["--jobs", "2", "--quiet", "--pdf-renderer", "auto"],
        vec!["-j", "0", "--verbose=2", "--progress-bar", "--use-threads"],
        vec!["-v", "--no-progress-bar", "--pdf-renderer=sandwich"],
    ] {
        let mut argv = flags;
        argv.extend(["in.pdf", "out.pdf"]);
        assert!(
            matches!(parse_ocrmypdf(&args(&argv)), Ok(PdfAction::Recognize(_))),
            "{argv:?}"
        );
    }
}

#[test]
fn pdf_cli_accepts_recorded_upstream_attached_short_values() {
    // OCRmyPDF 16.10.4 argparse recordings: language=eng, jobs=2,
    // optimize=0 and verbose=2. Jobs is validated but this engine runs serially.
    for (flags, language, optimize, verbose) in [
        (vec!["-leng"], "eng", 1, 0),
        (vec!["-l", "eng"], "eng", 1, 0),
        (vec!["-j2"], "eng", 1, 0),
        (vec!["-j", "2"], "eng", 1, 0),
        (vec!["-j+2"], "eng", 1, 0),
        (vec!["-j", "+2"], "eng", 1, 0),
        (vec!["-O0"], "eng", 0, 0),
        (vec!["-O", "0"], "eng", 0, 0),
        (vec!["-v2"], "eng", 1, 2),
        (vec!["-v", "2"], "eng", 1, 2),
        (vec!["-lkor", "-leng"], "kor+eng", 1, 0),
    ] {
        let mut argv = flags;
        argv.extend(["in.pdf", "out.pdf"]);
        let PdfAction::Recognize(request) =
            parse_ocrmypdf(&args(&argv)).unwrap_or_else(|error| panic!("{argv:?}: {error:?}"))
        else {
            panic!("expected PDF recognition: {argv:?}")
        };
        assert_eq!(request.language, language, "{argv:?}");
        assert_eq!(request.optimize, optimize, "{argv:?}");
        assert_eq!(request.verbose, verbose, "{argv:?}");
        assert_eq!(request.input, "in.pdf", "{argv:?}");
        assert_eq!(request.output, "out.pdf", "{argv:?}");
    }
}

#[test]
fn pdf_cli_attached_short_values_keep_validation_and_option_terminator() {
    for (flag, value) in [
        ("-l", "../eng"),
        ("-l", "eng+"),
        ("-j", "wrong"),
        ("-j", "-1"),
        ("-j", "257"),
        ("-O", "wrong"),
        ("-O", "4"),
        ("-v", "wrong"),
        ("-v", "3"),
        ("-v", "256"),
    ] {
        for flags in [vec![format!("{flag}{value}")], args(&[flag, value])] {
            let mut argv = flags;
            argv.extend(args(&["in.pdf", "out.pdf"]));
            assert_eq!(parse_ocrmypdf(&argv).unwrap_err().exit_code, 2, "{argv:?}");
        }
    }
    for filename in ["-leng", "-j2", "-O0", "-v2", "-é"] {
        let PdfAction::Recognize(request) =
            parse_ocrmypdf(&args(&["--", filename, "out.pdf"])).unwrap()
        else {
            panic!("expected PDF recognition")
        };
        assert_eq!(request.input, filename);
        assert_eq!(request.language, "eng");
        assert_eq!(request.optimize, 1);
        assert_eq!(request.verbose, 0);
    }
    assert_eq!(
        parse_ocrmypdf(&args(&["-é", "in.pdf", "out.pdf"]))
            .unwrap_err()
            .exit_code,
        2
    );
}

#[test]
fn pdf_cli_retains_metadata_and_rejects_unsafe_or_invalid_controls() {
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args(&[
        "--title=Résumé",
        "--author",
        "Writer",
        "--subject=",
        "--keywords=a,b",
        "in.pdf",
        "out.pdf",
    ]))
    .unwrap() else {
        panic!("expected PDF request")
    };
    assert_eq!(request.title.as_deref(), Some("Résumé"));
    assert_eq!(request.author.as_deref(), Some("Writer"));
    assert_eq!(request.subject.as_deref(), Some(""));
    assert_eq!(request.keywords.as_deref(), Some("a,b"));
    for flags in [
        vec!["--jobs=-1"],
        vec!["--jobs=257"],
        vec!["--verbose=3"],
        vec!["--quiet", "--verbose"],
        vec!["--quiet=true"],
        vec!["--pdf-renderer=unknown"],
    ] {
        let mut argv = flags;
        argv.extend(["in.pdf", "out.pdf"]);
        assert!(parse_ocrmypdf(&args(&argv)).is_err(), "{argv:?}");
    }
    for (flag, message) in [
        ("--plugin=untrusted.py", "Python plugins are unavailable"),
        ("--pdf-renderer=hocr", "hocr PDF renderer is unavailable"),
    ] {
        assert!(
            parse_ocrmypdf(&args(&[flag, "in.pdf", "out.pdf"]))
                .unwrap_err()
                .message
                .contains(message)
        );
    }
}

#[test]
fn pdf_help_describes_the_archival_default_and_output_choices() {
    let help = poe_tesseract::cli::PDF_HELP;
    assert!(help.contains("pdfa (default, PDF/A-2b)"));
    for mode in ["auto", "pdfa-1", "pdfa-2", "pdfa-3", "pdf", "none"] {
        assert!(help.contains(mode), "missing output type {mode}");
    }
}

#[test]
fn pdf_cli_separates_syntax_errors_from_incompatible_options() {
    for argv in [
        vec![],
        vec!["--unknown"],
        vec!["--jobs=257", "in.pdf", "out.pdf"],
    ] {
        assert_eq!(parse_ocrmypdf(&args(&argv)).unwrap_err().exit_code, 2);
    }
    let error =
        parse_ocrmypdf(&args(&["--force-ocr", "--skip-text", "in.pdf", "out.pdf"])).unwrap_err();
    assert_eq!(error.exit_code, 1);
    assert!(error.message.contains("Choose only one"));
}
