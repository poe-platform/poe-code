use poe_tesseract::{Limits, Model, Options, recognize};

#[test]
fn english_recognition_includes_positioned_layout() {
    let result = recognize(include_bytes!("fixtures/english.png"), &Options::default()).unwrap();
    assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
    assert!(result.tsv.starts_with("level\tpage_num\tblock_num"));
    assert!(result.tsv.contains("HELLO"));
    assert!(result.hocr.contains("ocrx_word"));
    assert!(result.width > 0 && result.height > 0);
}

#[test]
fn injected_model_is_used_instead_of_implicitly_reading_host_files() {
    let options = Options {
        model: Model {
            language: "eng",
            data: b"not a traineddata file",
        },
        ..Options::default()
    };
    assert!(recognize(include_bytes!("fixtures/english.png"), &options).is_err());
}

#[test]
fn invalid_images_and_excessive_inputs_fail_before_recognition() {
    assert!(recognize(b"not an image", &Options::default()).is_err());
    let options = Options {
        limits: Limits {
            max_input_bytes: 1,
            ..Limits::default()
        },
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("input")
    );
    let options = Options {
        limits: Limits {
            max_pixels: 1,
            ..Limits::default()
        },
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("pixel")
    );
}

#[test]
fn invalid_language_names_are_rejected() {
    for language in ["", "../eng", "eng+kor", "eng\0"] {
        let options = Options {
            model: Model {
                language,
                data: poe_tesseract::ENGLISH,
            },
            ..Options::default()
        };
        assert!(recognize(include_bytes!("fixtures/english.png"), &options).is_err());
    }
}

fn with_model_config(config: &[u8]) -> Vec<u8> {
    let data = poe_tesseract::ENGLISH;
    let count = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
    let header = 4 + count * 8;
    let mut model = data[..header].to_vec();
    for i in 0..count {
        let start = 4 + i * 8;
        let offset = i64::from_le_bytes(model[start..start + 8].try_into().unwrap());
        if offset >= 0 {
            model[start..start + 8].copy_from_slice(&(offset + config.len() as i64).to_le_bytes());
        }
    }
    model[4..12].copy_from_slice(&(header as i64).to_le_bytes());
    model.extend_from_slice(config);
    model.extend_from_slice(&data[header..]);
    model
}

#[test]
fn embedded_model_configuration_cannot_request_host_file_writes() {
    let model =
        with_model_config(b"tessedit_write_params_to_file /poe-ocr-nonexistent-parent/params\n");
    let error = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            model: Model {
                language: "eng",
                data: &model,
            },
            ..Options::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("configuration"), "{error}");
}

#[test]
fn official_cjk_spacing_configuration_remains_supported() {
    let model = with_model_config(b"# Language spacing\npreserve_interword_spaces 1\n");
    let result = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            model: Model {
                language: "eng",
                data: &model,
            },
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.text.contains("HELLO WORLD"));
}

#[test]
fn malformed_model_tables_are_rejected_before_native_allocation() {
    let mut model = with_model_config(b"preserve_interword_spaces 1\n");
    // Native code uses offset differences as allocation sizes. Invalid offsets
    // must be rejected without reaching the C++ allocator.
    model[4..12].copy_from_slice(&i64::MAX.to_le_bytes());
    for data in [&[][..], &model[..]] {
        let error = recognize(
            include_bytes!("fixtures/english.png"),
            &Options {
                model: Model {
                    language: "eng",
                    data,
                },
                ..Options::default()
            },
        )
        .unwrap_err();
        assert!(error.contains("component table"), "{error}");
    }
}

#[test]
fn official_devanagari_configuration_remains_supported() {
    let model = with_model_config(b"tessedit_ocr_engine_mode 1\npageseg_devanagari_split_strategy 1\nsegment_nonalphabetic_script 1\ntosp_old_to_method T\ntosp_old_to_constrain_sp_kn T\ntosp_old_sp_kn_th_factor 4.0\ntosp_only_small_gaps_for_kern T\ntosp_use_pre_chopping T\nclassify_misfit_junk_penalty 0.125\nmerge_fragments_in_matrix F\ntessedit_char_blacklist 1\n");
    let result = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            model: Model {
                language: "hin",
                data: &model,
            },
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
}

#[test]
fn model_sublanguages_are_explicit_and_memory_only() {
    let parent = with_model_config(b"tessedit_load_sublangs child\n");
    let child = with_model_config(b"tessedit_load_sublangs parent\n");
    let mut options = Options {
        model: Model {
            language: "parent",
            data: &parent,
        },
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("sublanguage")
    );
    let children = [Model {
        language: "child",
        data: &child,
    }];
    options.sublanguages = &children;
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap()
            .text
            .contains("HELLO WORLD")
    );
    options.limits.max_model_bytes = parent.len();
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("model byte")
    );
}

#[test]
fn bundled_english_is_available_as_a_secondary_model_and_counts_toward_limits() {
    let parent = with_model_config(b"tessedit_load_sublangs eng\n");
    for (language, data) in [
        ("other+eng", poe_tesseract::ENGLISH),
        ("other", parent.as_slice()),
    ] {
        let mut options = Options {
            model: Model { language, data },
            limits: Limits {
                max_model_bytes: data.len() + poe_tesseract::ENGLISH.len(),
                ..Limits::default()
            },
            ..Options::default()
        };
        let result = recognize(include_bytes!("fixtures/english.png"), &options).unwrap();
        assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
        options.limits.max_model_bytes -= 1;
        assert!(
            recognize(include_bytes!("fixtures/english.png"), &options)
                .unwrap_err()
                .contains("model byte")
        );
    }
}

#[test]
fn bundled_secondary_models_do_not_replace_supplied_bytes_or_load_when_unused() {
    let mut options = Options {
        model: Model {
            language: "other",
            data: poe_tesseract::ENGLISH,
        },
        limits: Limits {
            max_model_bytes: poe_tesseract::ENGLISH.len(),
            ..Limits::default()
        },
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap()
            .text
            .contains("HELLO WORLD")
    );
    let supplied = [Model {
        language: "eng",
        data: b"invalid traineddata",
    }];
    options.model.language = "other+eng";
    options.sublanguages = &supplied;
    options.limits.max_model_bytes = 64 << 20;
    assert_eq!(
        recognize(include_bytes!("fixtures/english.png"), &options).unwrap_err(),
        "Invalid Tesseract model component table"
    );
}

#[test]
fn sublanguages_are_validated_before_native_initialization() {
    let parent = with_model_config(b"tessedit_load_sublangs child\n");
    let unsafe_child = with_model_config(b"debug_file /poe-ocr-nonexistent-parent/log\n");
    for (name, data) in [
        ("child", unsafe_child.as_slice()),
        ("../child", poe_tesseract::ENGLISH),
    ] {
        let children = [Model {
            language: name,
            data,
        }];
        let options = Options {
            model: Model {
                language: "parent",
                data: &parent,
            },
            sublanguages: &children,
            ..Options::default()
        };
        assert!(recognize(include_bytes!("fixtures/english.png"), &options).is_err());
    }
}

#[test]
fn native_sublanguage_failure_is_not_silently_ignored() {
    let parent = with_model_config(b"tessedit_load_sublangs child\n");
    let mut broken = 1u32.to_le_bytes().to_vec();
    broken.extend_from_slice(&12i64.to_le_bytes());
    broken.extend_from_slice(b"preserve_interword_spaces 1\n");
    let children = [Model {
        language: "child",
        data: &broken,
    }];
    let options = Options {
        model: Model {
            language: "parent",
            data: &parent,
        },
        sublanguages: &children,
        ..Options::default()
    };
    assert!(
        recognize(include_bytes!("fixtures/english.png"), &options)
            .unwrap_err()
            .contains("initialize")
    );
    assert!(recognize(include_bytes!("fixtures/english.png"), &Options::default()).is_ok());
}

#[test]
fn concurrent_model_readers_do_not_share_sublanguages() {
    let tasks: Vec<_> = (0..4)
        .map(|index| {
            std::thread::spawn(move || {
                let language = format!("child_{index}");
                let parent =
                    with_model_config(format!("tessedit_load_sublangs {language}\n").as_bytes());
                let children = [Model {
                    language: &language,
                    data: poe_tesseract::ENGLISH,
                }];
                let options = Options {
                    model: Model {
                        language: "parent",
                        data: &parent,
                    },
                    sublanguages: &children,
                    ..Options::default()
                };
                assert!(
                    recognize(include_bytes!("fixtures/english.png"), &options)
                        .unwrap()
                        .text
                        .contains("HELLO WORLD")
                );
            })
        })
        .collect();
    for task in tasks {
        task.join().unwrap();
    }
}

#[test]
fn hindi_digit_blacklist_is_applied_to_lstm_recognition() {
    let image = include_bytes!("fixtures/digits.png");
    let mut options = Options {
        psm: 6,
        ..Options::default()
    };
    assert!(recognize(image, &options).unwrap().text.contains("12345"));
    let model = with_model_config(b"tessedit_char_blacklist 1\n");
    options.model = Model {
        language: "hin",
        data: &model,
    };
    let result = recognize(image, &options).unwrap();
    assert!(!result.text.contains('1'), "{}", result.text);
    assert!(result.text.contains("2345"), "{}", result.text);
}
