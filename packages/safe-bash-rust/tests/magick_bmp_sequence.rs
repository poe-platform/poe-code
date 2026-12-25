use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded ImageMagick 7.1.2-38 Q16-HDRI result for three 1x1 P6 inputs.
// BMP files are numbered by default; stdout contains one BMP record per input.
const RGB: [[u8; 4]; 3] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];

fn inputs() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (name, pixel) in ["r", "g", "b"].into_iter().zip(RGB) {
        let mut bytes = b"P6\n1 1\n255\n".to_vec();
        bytes.extend_from_slice(&pixel[..3]);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}.ppm").as_bytes(),
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

fn records(mut bytes: &[u8]) -> Vec<[u8; 4]> {
    let mut pixels = Vec::new();
    while !bytes.is_empty() {
        assert_eq!(&bytes[..2], b"BM");
        let size = u32::from_le_bytes(bytes[2..6].try_into().unwrap()) as usize;
        assert!(size >= 54 && size <= bytes.len());
        let image = terminal_png_rust::bmp::decode(&bytes[..size], 1 << 20).unwrap();
        assert_eq!((image.width, image.height), (1, 1));
        pixels.push(image.pixels[0]);
        bytes = &bytes[size..];
    }
    pixels
}

#[test]
fn bmp_files_keep_every_frame_with_native_scene_names() {
    for (options, numbered) in [
        ("bmp:/out.bmp", false),
        ("/out.bmp", false),
        ("-adjoin bmp:/out.bmp", false),
        ("+adjoin bmp:/out.bmp", false),
        ("bmp:/out-%02d.bmp", true),
        ("-write bmp:/out.bmp null:", false),
    ] {
        let (mut shell, fs) = inputs();
        let initial_files = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .len();
        let out = shell
            .exec(&format!("magick r.ppm g.ppm b.ppm -depth 8 {options}"))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{options}: {}", out.stderr);
        assert!(out.stdout.is_empty());
        assert!(out.stderr.is_empty());
        for (index, expected) in RGB.into_iter().enumerate() {
            let path = if numbered {
                format!("/out-{index:02}.bmp")
            } else {
                format!("/out-{index}.bmp")
            };
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default(),
            ))
            .unwrap_or_else(|e| panic!("{options}: {path}: {e}"));
            assert_eq!(records(&bytes), [expected], "{options}: {path}");
        }
        assert!(stat_fuse_path(&fs.fuse(), b"/out.bmp", &Default::default()).is_err());
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .len(),
            initial_files + 3,
            "{options}"
        );
    }
}

#[test]
fn bmp_stdout_contains_independently_decodable_records() {
    for options in ["", "-adjoin", "+adjoin"] {
        let (mut shell, fs) = inputs();
        let initial_files = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .len();
        let out = shell
            .exec(&format!(
                "magick r.ppm g.ppm b.ppm -depth 8 {options} bmp:-"
            ))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{options}: {}", out.stderr);
        assert!(out.stderr.is_empty());
        assert_eq!(
            records(&safe_bash_rust::vfs::stream_string_to_bytes(&out.stdout)),
            RGB
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .len(),
            initial_files
        );
    }
}

#[test]
fn bmp_single_frame_keeps_literal_filename_and_stream() {
    for command in ["magick", "convert", "magick convert"] {
        let (mut shell, fs) = inputs();
        let out = shell
            .exec(&format!("{command} r.ppm bmp:/out.bmp"))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{}", out.stderr);
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.bmp", &Default::default())).unwrap();
        assert_eq!(records(&bytes), [RGB[0]]);
        let out = shell.exec(&format!("{command} r.ppm bmp:-")).unwrap();
        assert_eq!(out.exit_code, 0, "{}", out.stderr);
        assert_eq!(
            records(&safe_bash_rust::vfs::stream_string_to_bytes(&out.stdout)),
            [RGB[0]]
        );
    }
}

#[test]
fn bmp_conversion_keeps_all_frames_from_one_gif() {
    let (mut shell, fs) = inputs();
    assert_eq!(
        shell
            .exec("magick r.ppm g.ppm b.ppm /input.gif")
            .unwrap()
            .exit_code,
        0
    );
    let out = shell.exec("magick /input.gif bmp:-").unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    assert_eq!(
        records(&safe_bash_rust::vfs::stream_string_to_bytes(&out.stdout)),
        RGB
    );
    let out = shell.exec("magick /input.gif bmp:/out.bmp").unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    for (index, expected) in RGB.into_iter().enumerate() {
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            format!("/out-{index}.bmp").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(records(&bytes), [expected]);
    }
}

#[test]
fn bmp_limits_and_cancellation_preserve_existing_outputs() {
    for limits in [
        ShellLimits {
            max_input_bytes: 16,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 57,
            ..Default::default()
        },
        ShellLimits {
            max_filesystem_operations: 0,
            ..Default::default()
        },
    ] {
        let (mut shell, fs) = inputs();
        for path in ["/out.bmp", "/out-0.bmp", "/out-1.bmp", "/out-2.bmp"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
        }
        let before = fs.export_entries().unwrap();
        shell.set_limits(limits.clone());
        let out = shell.exec("magick r.ppm g.ppm b.ppm bmp:/out.bmp");
        assert!(
            out.as_ref().is_err() || out.as_ref().unwrap().exit_code != 0,
            "{limits:?}: {out:?}"
        );
        assert_eq!(fs.export_entries().unwrap(), before);
        shell.set_limits(Default::default());
        let token = CancellationToken::new();
        token.cancel();
        assert!(
            shell
                .exec_cancellable(
                    "magick r.ppm g.ppm b.ppm bmp:/out.bmp",
                    Default::default(),
                    token
                )
                .unwrap_err()
                .contains("cancelled")
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn bmp_prior_write_survives_a_later_input_failure() {
    let (mut shell, fs) = inputs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/final.bmp",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let out = shell
        .exec("magick r.ppm g.ppm b.ppm -write bmp:/saved.bmp missing.ppm bmp:/final.bmp")
        .unwrap();
    assert_ne!(out.exit_code, 0);
    for (index, expected) in RGB.into_iter().enumerate() {
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            format!("/saved-{index}.bmp").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(records(&bytes), [expected]);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/final.bmp",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
}
