use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(mode: BackendMode) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/red.ppm";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"P6\n2 1\n255\n\xff\x00\x00\xff\x00\x00",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/blue.ppm";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"P6\n2 1\n255\n\x00\x00\xff\x00\x00\xff",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn native_qoi_encoding_matches_independent_color_index_and_run_vectors() {
    let (mut shell, fs) = fixture(BackendMode::NativeOnly);
    for line in include_str!("../../safe-bash-byte-codec-engine/tests/fixtures/qoi-encode.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let hex = |s: &str| -> Vec<u8> {
            (0..s.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
                .collect()
        };
        let pixels = hex(fields[1]);
        let png = terminal_png_rust::png::encode((pixels.len() / 4) as u32, 1, &pixels).unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/input.png";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &png,
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let pixel_format = if fields[0] == "1" { "rgba" } else { "rgb24" };
        let result = shell
            .exec(&format!(
                "ffmpeg -y -i input.png -pix_fmt {pixel_format} output.qoi"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output.qoi",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(&bytes[..4], b"qoif");
        assert_eq!(&bytes[14..bytes.len() - 8], hex(fields[2]), "{line}");
        let result = shell.exec("magick output.qoi rgba:decoded.bin").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let mut expected = pixels;
        if fields[0] == "0" {
            for pixel in expected.chunks_exact_mut(4) {
                pixel[3] = 255;
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/decoded.bin",
                &Default::default()
            ))
            .unwrap(),
            expected,
            "{line}"
        );
    }
}

#[test]
fn native_magick_qoi_destinations_preserve_pixels_and_existing_files_on_error() {
    let (mut shell, fs) = fixture(BackendMode::NativeOnly);
    let pixels = [18, 52, 86, 0, 1, 2, 3, 255];
    let png = terminal_png_rust::png::encode(2, 1, &pixels).unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.png";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            &png,
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/bad.png";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"\x89PNG\r\n\x1a\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    for (spec, path) in [
        ("output.qoi", "output.qoi"),
        ("output.QOI", "output.QOI"),
        ("qoi:output.bin", "output.bin"),
    ] {
        for alpha in [true, false] {
            let setting = if alpha { "on" } else { "off" };
            let result = shell
                .exec(&format!("magick input.png -alpha {setting} {spec}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{spec}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let original = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                (&format!("/work/{path}")).as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(&original[..4], b"qoif", "{spec}");
            assert_eq!(original[12], if alpha { 4 } else { 3 });
            let result = shell
                .exec(&format!("magick {spec} rgba:recovered.bin"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let mut expected = pixels;
            if !alpha {
                expected[3] = 255;
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/work/recovered.bin",
                    &Default::default()
                ))
                .unwrap(),
                expected
            );
            let result = shell.exec(&format!("magick bad.png {spec}")).unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    (&format!("/work/{path}")).as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                original
            );
        }
    }
}

#[test]
fn hybrid_montage_retains_real_pixels_without_replaying_prior_commands() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    let result = shell.exec("printf once >> visits; montage red.ppm blue.ppm -tile 2x1 -geometry 2x1+0+0 -depth 8 'sheet with space.ppm'; printf after").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/visits",
            &Default::default()
        ))
        .unwrap(),
        b"once"
    );
    assert_eq!(result.stdout, "after");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/sheet with space.ppm",
            &Default::default()
        ))
        .unwrap(),
        b"P6\n4 1\n255\n\xff\x00\x00\xff\x00\x00\x00\x00\xff\x00\x00\xff"
    );
    assert!(result.used_typescript_bridge);
    assert!(!shell.exec("printf native").unwrap().used_typescript_bridge);
}

#[test]
fn native_only_image_conversion_round_trips_pixels_and_preserves_output_on_invalid_input() {
    let (mut shell, fs) = fixture(BackendMode::NativeOnly);
    let result = shell
        .exec("convert red.ppm output.png && convert output.png recovered.ppm")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/recovered.ppm",
            &Default::default()
        ))
        .unwrap(),
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/red.ppm",
            &Default::default()
        ))
        .unwrap()
    );
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/work/output.png",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/bad.ppm";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"P6\n2 1\n255\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("convert bad.ppm output.png").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(!result.stderr.is_empty());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output.png",
            &Default::default()
        ))
        .unwrap(),
        original
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn office_aliases_convert_documents_and_spreadsheets_through_the_shell() {
    let mut reference = None;
    for mode in [BackendMode::Hybrid, BackendMode::NativeOnly] {
        let (mut shell, fs) = fixture(mode);
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/source sheet.csv";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"Name,Value,Total\nAda,2,=B2+3\n",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = "/work/note.html";
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                b"<h1>Report</h1><p>Two &amp; three</p>",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let result = shell.exec("printf once >> visits; soffice --headless --convert-to xlsx --outdir exports 'source sheet.csv' && libreoffice --convert-to csv --outdir reopened 'exports/source sheet.xlsx' && soffice --convert-to docx --outdir exports note.html && libreoffice --cat exports/note.docx").unwrap();
        assert_eq!(result.exit_code, 0, "{mode:?}: {}", result.stderr);
        assert_eq!(result.used_typescript_bridge, mode == BackendMode::Hybrid);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/visits",
                &Default::default()
            ))
            .unwrap(),
            b"once"
        );
        let csv = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/reopened/source sheet.csv",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(csv, b"Name,Value,Total\nAda,2,5\n");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/source sheet.csv",
                &Default::default()
            ))
            .unwrap(),
            b"Name,Value,Total\nAda,2,=B2+3\n"
        );
        assert!(result.stdout.ends_with("\u{feff}Report\nTwo & three\n"));
        let actual = (result.stdout, result.stderr, csv);
        if let Some(expected) = &reference {
            assert_eq!(&actual, expected);
        } else {
            reference = Some(actual);
        }
    }
}

#[test]
fn hybrid_ffmpeg_preserves_audio_samples() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    let samples = [0i16, 1200, -2400, 3600, -4800, 6000];
    let pcm: Vec<u8> = samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36u32 + pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00");
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&16000u32.to_le_bytes());
    wav.extend_from_slice(b"\x02\x00\x10\x00data");
    wav.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(&pcm);
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.wav";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            &wav,
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("ffmpeg -i input.wav output.wav").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/work/output.wav",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(&output[..4], b"RIFF");
    assert_eq!(&output[8..12], b"WAVE");
    let mut chunks = &output[12..];
    loop {
        let size = u32::from_le_bytes(chunks[4..8].try_into().unwrap()) as usize;
        if &chunks[..4] == b"data" {
            assert_eq!(&chunks[8..8 + size], &pcm);
            break;
        }
        chunks = &chunks[8 + size + size % 2..];
    }
    assert!(result.used_typescript_bridge);
}

#[test]
fn bridge_usage_propagates_through_command_substitution_and_preserves_quoted_paths() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    let result = shell.exec("name=\"red 'copy'.ppm\"; cp red.ppm \"$name\"; printf '%s' \"$(magick identify -format '%w' \"$name\")\"").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "2");
    assert!(result.used_typescript_bridge);
    assert!(stat_fuse_path(&fs.fuse(), b"/work/red 'copy'.ppm", &Default::default()).is_ok());
}

#[test]
fn image_pipes_preserve_binary_bytes_across_the_bridge() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    run_fuse_future(link_fuse_path(
        &fs.fuse(),
        b"/work/red.ppm",
        b"/work/red-alias.ppm",
        false,
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "magick red.ppm ppm:- > result.ppm",
        "cat red.ppm | magick ppm:- result.ppm",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/result.ppm",
                &Default::default()
            ))
            .unwrap(),
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/work/red.ppm",
                &Default::default()
            ))
            .unwrap(),
            "{command}"
        );
        assert!(result.used_typescript_bridge);
    }
}

#[test]
fn hybrid_pandoc_writes_wordprocessingml_and_reads_document_content() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/guide.md";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"# Welcome\n\nMeet Maya at 09:00.\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell
        .exec("pandoc guide.md -f markdown -t docx -o guide.docx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let document = shell.exec("unzip -p guide.docx word/document.xml").unwrap();
    assert!(
        document
            .stdout
            .contains("http://schemas.openxmlformats.org/wordprocessingml/2006/main"),
        "{}",
        document.stdout
    );
    assert!(document.stdout.contains("Meet Maya at 09:00."));
    let relationships = shell.exec("unzip -p guide.docx _rels/.rels").unwrap();
    assert!(
        relationships
            .stdout
            .contains("relationships/officeDocument"),
        "{}",
        relationships.stderr
    );
    let text = shell.exec("pandoc guide.docx -t plain").unwrap();
    assert_eq!(text.exit_code, 0, "{}", text.stderr);
    assert!(
        text.stdout.contains("Welcome") && text.stdout.contains("Meet Maya at 09:00."),
        "{}",
        text.stdout
    );
    assert!(result.used_typescript_bridge && text.used_typescript_bridge);
}

#[test]
fn native_only_pandoc_preserves_existing_document() {
    let (mut shell, fs) = fixture(BackendMode::NativeOnly);
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/guide.md";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"# Welcome\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let created = shell
        .exec("pandoc guide.md -o guide.docx && pandoc guide.docx -t plain")
        .unwrap();
    assert_eq!(created.exit_code, 0, "{}", created.stderr);
    assert!(created.stdout.contains("Welcome"));
    assert!(!created.used_typescript_bridge);
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/work/guide.docx",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/bad.docx";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"invalid Word document",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("pandoc bad.docx -o guide.docx").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("couldn't parse docx"));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/guide.docx",
            &Default::default()
        ))
        .unwrap(),
        original
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn rsvg_convert_renders_files_and_piped_svg_in_every_backend() {
    for mode in [
        BackendMode::NativeOnly,
        BackendMode::Hybrid,
        BackendMode::TypeScriptOnly,
    ] {
        let (mut shell, fs) = fixture(mode);
        run_fuse_future(async { let fixture_fs = fs.fuse(); let fixture_path = "/work/input.svg"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), b"<svg width=\"2\" height=\"1\"><rect width=\"2\" height=\"1\" fill=\"red\"/></svg>", &Default::default()).await })
        .unwrap();
        for command in [
            "rsvg-convert input.svg -o 'output image.png'",
            "cat input.svg | rsvg-convert -o 'output image.png'",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                result.used_typescript_bridge,
                mode != BackendMode::NativeOnly
            );
            let result = shell.exec("convert 'output image.png' output.ppm").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/work/output.ppm",
                    &Default::default()
                ))
                .unwrap(),
                b"P6\n2 1\n255\n\xff\x00\x00\xff\x00\x00"
            );
        }
    }
}

#[test]
fn hybrid_rsvg_convert_reports_renderer_errors_without_replacing_output() {
    let (mut shell, fs) = fixture(BackendMode::Hybrid);
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.svg";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"<svg width=\"2\" height=\"1\"><image/></svg>",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/output.png";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"existing output",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("rsvg-convert input.svg -o output.png").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result.stderr.contains("Unsupported SVG element image"),
        "{}",
        result.stderr
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output.png",
            &Default::default()
        ))
        .unwrap(),
        b"existing output"
    );
    assert!(result.used_typescript_bridge);
}
