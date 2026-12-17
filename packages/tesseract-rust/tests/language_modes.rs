use poe_tesseract::cli::{Action, parse_tesseract};
use poe_tesseract::{ENGLISH, Model, Options, recognize};

#[test]
fn cli_accepts_language_lists_scripts_and_all_page_modes() {
    for language in ["eng", "eng+deu", "script/Latin", "script/Latin+eng"] {
        for psm in [0, 1, 2, 3, 12, 13] {
            let args = [
                "in.png",
                "stdout",
                "-l",
                language,
                "--psm",
                &psm.to_string(),
            ]
            .map(String::from);
            let Action::Recognize(request) = parse_tesseract(&args).unwrap() else {
                panic!()
            };
            assert_eq!(request.language, language);
            assert_eq!(request.psm, psm);
        }
    }
    for language in [
        "../eng",
        "script/../eng",
        "/eng",
        "eng+",
        "eng//deu",
        "eng\\deu",
    ] {
        assert!(parse_tesseract(&["in", "out", "-l", language].map(String::from)).is_err());
    }
}

#[test]
fn script_models_are_caller_owned_bytes() {
    let options = Options {
        model: Model {
            language: "script/Latin",
            data: ENGLISH,
        },
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap()
            .text
            .contains("HELLO WORLD")
    );
}

#[test]
fn automatic_orientation_modes_recognize_and_charge_the_osd_model() {
    let mut rotated = std::io::Cursor::new(Vec::new());
    image::load_from_memory(include_bytes!("fixtures/orientation.png"))
        .unwrap()
        .rotate90()
        .write_to(&mut rotated, image::ImageFormat::Png)
        .unwrap();
    for psm in [1, 12] {
        let mut options = Options {
            psm,
            ..Options::default()
        };
        let result = recognize(rotated.get_ref(), &options).unwrap();
        assert!(result.text.contains("Delivery note"), "{}", result.text);
        options.limits.max_model_bytes = ENGLISH.len();
        assert!(
            recognize(include_bytes!("fixtures/orientation.png"), &options)
                .unwrap_err()
                .contains("model byte")
        );
    }
}

#[test]
fn layout_only_does_not_recognize_characters_or_create_artifacts() {
    let result = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            psm: 2,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.text.is_empty());
    assert!(result.artifacts.is_empty());
    assert!(result.diagnostics.starts_with("Orientation: 0\n"));
}

#[test]
fn orientation_only_returns_upstream_osd_fields() {
    let result = recognize(
        include_bytes!("fixtures/orientation.png"),
        &Options {
            model: Model {
                language: "osd",
                data: include_bytes!("../assets/osd.traineddata"),
            },
            psm: 0,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.text.contains("Orientation in degrees:"));
    assert!(result.text.contains("Script:"));
    assert_eq!(result.artifacts[0].extension, "osd");
}

#[test]
fn broken_osd_models_do_not_silently_disable_orientation() {
    // English has no legacy OSD classifier; it must not silently fall back to OCR.
    let models = [Model {
        language: "osd",
        data: ENGLISH,
    }];
    let options = Options {
        psm: 1,
        sublanguages: &models,
        ..Options::default()
    };
    assert!(recognize(include_bytes!("fixtures/orientation.png"), &options).is_err());
}

#[test]
fn orientation_and_layout_keep_output_and_cancellation_limits() {
    let cancelled = std::sync::atomic::AtomicBool::new(true);
    for psm in [0, 2] {
        let mut options = Options {
            psm,
            ..Options::default()
        };
        if psm == 0 {
            options.model = Model {
                language: "osd",
                data: poe_tesseract::OSD,
            };
        }
        options.limits.max_output_bytes = 1;
        assert!(
            recognize(include_bytes!("fixtures/orientation.png"), &options)
                .unwrap_err()
                .contains("output byte")
        );
        options.cancellation = Some(&cancelled);
        assert!(
            recognize(include_bytes!("fixtures/orientation.png"), &options)
                .unwrap_err()
                .contains("cancelled")
        );
    }
}

#[test]
fn orientation_budget_counts_api_text_and_the_osd_artifact_together() {
    let mut options = Options {
        model: Model {
            language: "osd",
            data: poe_tesseract::OSD,
        },
        psm: 0,
        ..Options::default()
    };
    let image = include_bytes!("fixtures/orientation.png");
    let result = recognize(image, &options).unwrap();
    let total = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result
            .artifacts
            .iter()
            .map(|item| item.data.len())
            .sum::<usize>();
    options.limits.max_output_bytes = total - 1;
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("output byte")
    );
    options.limits.max_output_bytes = total;
    assert!(recognize(image, &options).is_ok());
}
