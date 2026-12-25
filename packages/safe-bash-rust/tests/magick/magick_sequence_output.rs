use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn split_pgm_uses_imagemagick_srgb_intensity() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    for (name, rgb) in ["r", "g", "b"].into_iter().zip(colors) {
        let mut input = b"P6\n1 1\n255\n".to_vec();
        input.extend_from_slice(&rgb);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}.ppm").as_bytes(),
            &input,
            &Default::default(),
        ))
        .unwrap();
    }
    // Recorded ImageMagick 7.1.2-38 Q16-HDRI sRGB, depth 8 samples.
    // PPM and PBM are passing neighbors of the PGM conversion.
    for (format, header, pixels) in [
        (
            "pgm",
            b"P5\n1 1\n255\n".as_slice(),
            vec![vec![54], vec![182], vec![18]],
        ),
        (
            "ppm",
            b"P6\n1 1\n255\n".as_slice(),
            colors.map(Vec::from).to_vec(),
        ),
        (
            "pbm",
            b"P4\n1 1\n".as_slice(),
            vec![vec![128], vec![0], vec![128]],
        ),
    ] {
        let out = shell
            .exec(&format!(
                "magick /r.ppm /g.ppm /b.ppm +adjoin -depth 8 {format}:/out.{format}"
            ))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{format}: {}", out.stderr);
        assert_eq!(out.stderr, "");
        assert!(!out.used_typescript_bridge);
        for (index, pixel) in pixels.into_iter().enumerate() {
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/out-{index}.{format}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(bytes, [header, &pixel].concat(), "{format} scene {index}");
        }
    }
}

#[test]
fn pgm_preserves_every_eight_bit_gray_sample() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let samples: Vec<u8> = (0..=255).collect();
    let expected = [b"P5\n256 1\n255\n".as_slice(), &samples].concat();
    for (magic, channels) in [("P5", 1), ("P6", 3)] {
        let mut input = format!("{magic}\n256 1\n255\n").into_bytes();
        for sample in &samples {
            input.extend(std::iter::repeat_n(*sample, channels));
        }
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pnm",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let out = shell
            .exec("magick /input.pnm -depth 8 pgm:/out.pgm")
            .unwrap();
        assert_eq!(out.exit_code, 0, "{magic}: {}", out.stderr);
        assert!(!out.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pgm", &Default::default())).unwrap(),
            expected,
            "{magic}"
        );
    }
}

fn word(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .rev()
        .fold(0, |n, b| (n << 8) | usize::from(*b))
}

fn pages(bytes: &[u8], format: &str) -> Vec<(usize, usize, [u8; 4])> {
    let mut result = Vec::new();
    if format == "tiff" {
        let mut directory = word(&bytes[4..8]);
        while directory != 0 {
            let mut page = bytes.to_vec();
            page[4..8].copy_from_slice(&(directory as u32).to_le_bytes());
            let image = terminal_png_rust::tiff::decode(&page, 1 << 20).unwrap();
            result.push((image.width, image.height, image.pixels[0]));
            let next = directory + 2 + 12 * word(&bytes[directory..directory + 2]);
            directory = word(&bytes[next..next + 4]);
            assert!(result.len() < 10, "cyclic TIFF directories");
        }
    } else {
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(word(&bytes[4..8]) + 8, bytes.len());
        let mut offset = 12;
        while offset < bytes.len() {
            let kind = &bytes[offset..offset + 4];
            let size = word(&bytes[offset + 4..offset + 8]);
            let data = &bytes[offset + 8..offset + 8 + size];
            if kind == b"ANMF" {
                let width = word(&data[6..9]) + 1;
                let height = word(&data[9..12]) + 1;
                let mut frame = b"RIFF".to_vec();
                frame.extend_from_slice(&((data.len() - 12) as u32).to_le_bytes());
                frame.extend_from_slice(b"WEBP");
                frame.extend_from_slice(&data[16..]);
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/frame.webp",
                    &frame,
                    &Default::default(),
                ))
                .unwrap();
                let out = shell.exec("magick /frame.webp rgba:/frame.rgba").unwrap();
                assert_eq!(out.exit_code, 0, "{}", out.stderr);
                let rgba = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/frame.rgba",
                    &Default::default(),
                ))
                .unwrap();
                result.push((width, height, rgba[..4].try_into().unwrap()));
            }
            offset += 8 + size.next_multiple_of(2);
        }
    }
    result
}

#[test]
fn joined_tiff_and_webp_keep_every_input_page_in_order() {
    for format in ["tiff", "webp"] {
        for command in ["magick", "convert", "magick convert"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            for setup in [
                "magick -size 8x6 xc:red /a.png",
                "magick -size 8x6 xc:blue /b.png",
            ] {
                assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
            }
            for destination in [format!("/packet.{format}"), format!("{format}:/packet.bin")] {
                let out = shell
                    .exec(&format!("{command} /a.png /b.png {destination}"))
                    .unwrap();
                assert_eq!(out.exit_code, 0, "{}", out.stderr);
                let path = destination
                    .split_once(':')
                    .map_or(destination.as_str(), |(_, path)| path);
                assert_eq!(
                    pages(
                        &run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            (path).as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        format
                    ),
                    [(8, 6, [255, 0, 0, 255]), (8, 6, [0, 0, 255, 255])]
                );
            }
        }
    }
}

#[test]
fn gif_conversion_and_write_keep_every_page() {
    for format in ["tiff", "webp"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        assert_eq!(
            shell
                .exec("magick -size 8x6 xc:red xc:blue /input.gif")
                .unwrap()
                .exit_code,
            0
        );
        for command in [
            format!("magick /input.gif /out.{format}"),
            format!("magick /input.gif -write /out.{format} null:"),
            format!("magick /input.gif {format}:- > /out.{format}"),
        ] {
            let out = shell.exec(&command).unwrap();
            assert_eq!(out.exit_code, 0, "{command}: {}", out.stderr);
            assert_eq!(
                pages(
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/out.{format}").as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    format
                ),
                [(8, 6, [255, 0, 0, 255]), (8, 6, [0, 0, 255, 255])],
                "{command}"
            );
        }
    }
}

#[test]
fn tiff_pages_keep_individual_dimensions_alpha_and_write_position() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let out = shell.exec("magick -size 2x3 'xc:#ff000080' -size 5x4 xc:blue -write /before.tif -reverse /after.tif").unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    let expected = [(2, 3, [255, 0, 0, 128]), (5, 4, [0, 0, 255, 255])];
    assert_eq!(
        pages(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/before.tif",
                &Default::default()
            ))
            .unwrap(),
            "tiff"
        ),
        expected
    );
    assert_eq!(
        pages(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/after.tif",
                &Default::default()
            ))
            .unwrap(),
            "tiff"
        ),
        expected.into_iter().rev().collect::<Vec<_>>()
    );
}

#[test]
fn sequence_output_limits_do_not_replace_existing_files() {
    for format in ["tiff", "webp"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            // Admit six in-memory scenes, including their property maps,
            // while keeping both encoded sequences above the output budget.
            max_input_bytes: 1200,
            ..Default::default()
        });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let out = shell
            .exec(&format!(
                "magick -size 1x1 xc:red xc:blue xc:red xc:blue xc:red xc:blue {format}:/out"
            ))
            .unwrap();
        assert_ne!(out.exit_code, 0, "{format}");
        assert!(
            out.stderr.contains("output byte limit exceeded"),
            "{}",
            out.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn split_destinations_still_write_one_image_per_file() {
    for format in ["tiff", "webp"] {
        for options in [
            format!("+adjoin /page.{format}"),
            format!("/page-%d.{format}"),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let out = shell
                .exec(&format!("magick xc:red xc:blue {options}"))
                .unwrap();
            assert_eq!(out.exit_code, 0, "{}", out.stderr);
            for (index, expected) in [[255, 0, 0, 255], [0, 0, 255, 255]].into_iter().enumerate() {
                let out = shell
                    .exec(&format!("magick /page-{index}.{format} rgba:/pixels"))
                    .unwrap();
                assert_eq!(out.exit_code, 0, "{}", out.stderr);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                        .unwrap(),
                    expected
                );
            }
            assert!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/page.{format}").as_bytes(),
                    &Default::default()
                ))
                .is_err()
            );
        }
    }
}

#[test]
fn animated_webp_preserves_alpha_dimensions_delay_and_loop_count() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let out = shell
        .exec("magick -delay 17 -loop 3 -size 2x3 'xc:#ff000080' -size 5x4 xc:blue /animation.webp")
        .unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/animation.webp",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        pages(&bytes, "webp"),
        [(2, 3, [255, 0, 0, 128]), (5, 4, [0, 0, 255, 255])]
    );
    let mut offset = 12;
    while offset < bytes.len() {
        let kind = &bytes[offset..offset + 4];
        let size = word(&bytes[offset + 4..offset + 8]);
        let data = &bytes[offset + 8..offset + 8 + size];
        match kind {
            b"VP8X" => {
                assert_eq!(data[0] & 18, 18);
                assert_eq!(word(&data[4..7]) + 1, 5);
                assert_eq!(word(&data[7..10]) + 1, 4);
            }
            b"ANIM" => assert_eq!(word(&data[4..6]), 3),
            b"ANMF" => assert_eq!(word(&data[12..15]), 170),
            _ => {}
        }
        offset += 8 + size.next_multiple_of(2);
    }
}
