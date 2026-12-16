use poe_tesseract::cli::{PdfAction, parse_ocrmypdf};
use poe_tesseract::{ENGLISH, Model, Options, recognize};

#[test]
fn pdf_language_flags_compose_and_deduplicate() {
    for flags in [
        vec!["-l", "eng+deu"],
        vec!["-l", "eng", "--language=deu", "-l", "eng"],
    ] {
        let args: Vec<String> = flags
            .into_iter()
            .chain(["in.pdf", "out.pdf"])
            .map(str::to_owned)
            .collect();
        let PdfAction::Recognize(request) = parse_ocrmypdf(&args).unwrap() else {
            panic!()
        };
        assert_eq!(request.language, "eng+deu");
    }
}

#[test]
fn explicit_languages_share_the_existing_model_budget() {
    // Reuse English under a second identifier to exercise native composition
    // without another multi-megabyte fixture or a network dependency.
    let models = [Model {
        language: "second",
        data: ENGLISH,
    }];
    let mut options = Options {
        model: Model {
            language: "eng+second",
            data: ENGLISH,
        },
        sublanguages: &models,
        ..Options::default()
    };
    let image = include_bytes!("fixtures/english.png");
    assert!(
        recognize(image, &options)
            .unwrap()
            .text
            .contains("HELLO WORLD")
    );
    options.limits.max_model_bytes = ENGLISH.len();
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("model byte")
    );
    options = Options {
        model: Model {
            language: "eng+missing",
            data: ENGLISH,
        },
        ..Options::default()
    };
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("Missing OCR")
    );
}

#[test]
fn pdf_accepts_ocr_layout_engine_and_repeated_config_files() {
    let args = [
        "--tesseract-pagesegmode",
        "6",
        "--tesseract-oem=1",
        "--tesseract-config",
        "digits",
        "--tesseract-config=spacing",
        "in.pdf",
        "out.pdf",
    ]
    .map(str::to_owned);
    let PdfAction::Recognize(request) = parse_ocrmypdf(&args).unwrap() else {
        panic!()
    };
    assert_eq!(request.psm, 6);
    assert_eq!(request.oem, 1);
    assert_eq!(request.config_files, ["digits", "spacing"]);
}

#[test]
fn recognition_configuration_changes_output_and_rejects_host_access() {
    let image = include_bytes!("fixtures/digits.png");
    let config = vec!["tessedit_char_blacklist 1\npreserve_interword_spaces 1\n".into()];
    let options = Options {
        psm: 6,
        oem: 3,
        config: &config,
        ..Options::default()
    };
    let text = recognize(image, &options).unwrap().text;
    assert!(!text.contains('1'), "{text}");
    assert!(text.contains("2345"), "{text}");
    for text in [
        "debug_file /denied\n".to_owned(),
        "tessedit_write_params_to_file /denied\n".into(),
        "#".repeat(65537),
        "tessedit_char_whitelist 1\0".into(),
    ] {
        let config = [text];
        let options = Options {
            config: &config,
            ..options
        };
        assert!(
            recognize(image, &options)
                .unwrap_err()
                .contains("configuration")
        );
    }
}

#[test]
fn invalid_language_lists_and_ocr_modes_fail_in_the_parser() {
    for flags in [
        vec!["-l", "eng+"],
        vec!["-l", "../eng"],
        vec!["--tesseract-pagesegmode", "99"],
        vec!["--tesseract-pagesegmode", "0"],
        vec!["--tesseract-oem", "4"],
    ] {
        let args: Vec<String> = flags
            .into_iter()
            .chain(["in.pdf", "out.pdf"])
            .map(str::to_owned)
            .collect();
        assert!(parse_ocrmypdf(&args).is_err());
    }
}

#[test]
fn selected_legacy_engine_does_not_silently_use_lstm() {
    let options = Options {
        oem: 0,
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("initialize")
    );
}
