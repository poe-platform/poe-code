use poe_tesseract::cli::{PdfAction, parse_ocrmypdf};

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|s| (*s).into()).collect()
}

// Recorded OCRmyPDF 16.10.4 get_parser results (allow_abbrev=True):
// --lang eng => languages=["eng"]; --output-ty pdf => output_type="pdf";
// --tit Audit => title="Audit". Full option names produce the same values.
#[test]
fn pdf_cli_matches_recorded_long_option_abbreviations() {
    for flags in [
        ["--lang", "eng", "--output-ty", "pdf", "--tit", "Audit"],
        [
            "--language",
            "eng",
            "--output-type",
            "pdf",
            "--title",
            "Audit",
        ],
    ] {
        let mut argv = args(&flags);
        argv.extend(args(&["in.pdf", "out.pdf"]));
        let PdfAction::Recognize(request) = parse_ocrmypdf(&argv).unwrap() else {
            panic!("expected recognition")
        };
        assert_eq!(request.language, "eng");
        assert_eq!(request.output_type, "pdf");
        assert_eq!(request.title.as_deref(), Some("Audit"));
    }
}

#[test]
fn pdf_cli_abbreviations_support_inline_values_flags_and_information() {
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args(&[
        "--lang=deu",
        "--output-ty=pdf",
        "--tit=Audit",
        "--ski",
        "--clean-f",
        "--verb=2",
        "--side=out.txt",
        "in.pdf",
        "out.pdf",
    ]))
    .unwrap() else {
        panic!("expected recognition")
    };
    assert_eq!(request.language, "deu");
    assert_eq!(request.output_type, "pdf");
    assert_eq!(request.title.as_deref(), Some("Audit"));
    assert!(request.skip_text);
    assert!(request.clean);
    assert_eq!(request.verbose, 2);
    assert_eq!(request.sidecar.as_deref(), Some("out.txt"));
    assert!(matches!(
        parse_ocrmypdf(&args(&["--hel"])),
        Ok(PdfAction::Help)
    ));
    assert!(matches!(
        parse_ocrmypdf(&args(&["--vers"])),
        Ok(PdfAction::Version)
    ));
}

#[test]
fn pdf_cli_refuses_ambiguous_prefixes_but_prefers_exact_names() {
    // Upstream --o is ambiguous among --output-type, --optimize, --oversample.
    for option in ["--o", "--o=pdf", "--ver", "--rotate-p", "--j", "--unknown"] {
        assert_eq!(
            parse_ocrmypdf(&args(&[option, "in.pdf", "out.pdf"]))
                .unwrap_err()
                .exit_code,
            2,
            "{option}"
        );
    }
    let PdfAction::Recognize(request) =
        parse_ocrmypdf(&args(&["--clean", "--rotate-pages", "in.pdf", "out.pdf"])).unwrap()
    else {
        panic!("expected recognition")
    };
    assert!(request.clean);
    assert!(!request.clean_final);
    assert!(request.rotate_pages);
}

#[test]
fn pdf_cli_does_not_expand_values_or_arguments_after_termination() {
    for input in ["--lang", "--o", "--help", "--vers", "--tit=Audit"] {
        let PdfAction::Recognize(request) =
            parse_ocrmypdf(&args(&["--tit", "--lang", "--", input, "out.pdf"])).unwrap()
        else {
            panic!("expected recognition")
        };
        assert_eq!(request.title.as_deref(), Some("--lang"));
        assert_eq!(request.input, input);
        assert_eq!(request.output, "out.pdf");
    }
    let error = parse_ocrmypdf(&args(&["--plug=untrusted.py", "in.pdf", "out.pdf"])).unwrap_err();
    assert_eq!(error.exit_code, 1);
    assert!(error.message.contains("Python plugins are unavailable"));
}
