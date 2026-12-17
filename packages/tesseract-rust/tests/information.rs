use poe_tesseract::cli::parse_tesseract;

#[test]
fn informational_options_do_not_require_an_image() {
    // Tesseract 5.5.2 documents these standalone information commands.
    for flag in [
        "--help-extra",
        "--help-psm",
        "--help-oem",
        "--print-parameters",
        "--help",
        "--version",
    ] {
        for argv in [vec![flag], vec!["--tessdata-dir", "/models", flag]] {
            let args: Vec<String> = argv.iter().map(|value| (*value).into()).collect();
            assert!(parse_tesseract(&args).is_ok(), "{argv:?}");
        }
    }
}

#[test]
fn parameter_listing_uses_the_native_table_and_keeps_configuration_sandboxed() {
    use poe_tesseract::cli::Action;
    let args = ["--print-parameters", "-c", "tessedit_char_whitelist=ABC"].map(String::from);
    let Action::Information(text) = parse_tesseract(&args).unwrap() else {
        panic!("expected parameter output");
    };
    assert!(text.starts_with("Tesseract parameters:\n"));
    assert!(text.contains("tessedit_pageseg_mode\t6\t"));
    assert!(text.contains("tessedit_char_whitelist\tABC\t"));
    assert!(text.contains("tessedit_create_pdf\t0\t"));
    assert!(text.len() < 256 * 1024);
    for assignment in ["debug_file=/denied", "user_words_file=/denied"] {
        let args = ["--print-parameters", "-c", assignment].map(String::from);
        assert!(
            parse_tesseract(&args)
                .unwrap_err()
                .contains("Unsupported OCR configuration")
        );
    }
}

#[test]
fn information_flags_still_respect_option_values_and_the_option_terminator() {
    use poe_tesseract::cli::Action;
    let args = ["--list-langs", "--tessdata-dir", "--help"].map(String::from);
    assert!(matches!(parse_tesseract(&args), Ok(Action::Languages(Some(dir))) if dir == "--help"));
    let args = ["--", "--help", "stdout"].map(String::from);
    assert!(
        matches!(parse_tesseract(&args), Ok(Action::Recognize(request)) if request.input == "--help")
    );
    assert!(parse_tesseract(&["--unknown".into(), "--help".into()]).is_err());
}
