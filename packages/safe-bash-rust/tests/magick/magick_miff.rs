use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{CancellationToken, Shell, ShellLimits};

// ImageMagick 7.1.2-38 Q16-HDRI records for three opaque 1x1 P6 inputs.
const COLORS: [[u8; 3]; 3] = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];

fn pixels(mut bytes: &[u8]) -> Vec<[u8; 3]> {
    let mut pixels = Vec::new();
    while !bytes.is_empty() {
        let end = bytes.windows(4).position(|b| b == b"\x0c\n:\x1a").unwrap();
        let header = std::str::from_utf8(&bytes[..end]).unwrap();
        for field in [
            "id=ImageMagick",
            "class=DirectClass",
            "colorspace=sRGB",
            "depth=8",
            "matte=False",
        ] {
            assert!(header.split_whitespace().any(|s| s == field), "{header}");
        }
        let number = |key: &str| {
            header
                .split_whitespace()
                .find_map(|s| s.strip_prefix(key))
                .unwrap()
                .parse::<usize>()
                .unwrap()
        };
        let count = number("columns=") * number("rows=");
        bytes = &bytes[end + 4..];
        pixels.extend(
            bytes[..count * 3]
                .chunks_exact(3)
                .map(|p| <[u8; 3]>::try_from(p).unwrap()),
        );
        bytes = &bytes[count * 3..];
    }
    pixels
}

#[test]
fn miff_sequence_routes_keep_recorded_rgb_order() {
    for destination in [
        "miff:/out",
        "/out.miff",
        "MIFF:/out",
        "miff:- > /out",
        "-write miff:/out null:",
        "+adjoin miff:/out-%d",
        "miff:/out-%d",
        "+adjoin miff:/out",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        for (index, color) in COLORS.iter().enumerate() {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{index}.ppm").as_bytes(),
                &[b"P6\n1 1\n255\n".as_slice(), color].concat(),
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec(&format!(
                "magick /0.ppm /1.ppm /2.ppm -depth 8 {destination}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{destination}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        if destination.contains("%d") || destination.starts_with("+adjoin") {
            for (index, color) in COLORS.iter().enumerate() {
                let bytes = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/out-{index}").as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(pixels(&bytes), [*color], "{destination}");
            }
        } else {
            let path = if destination == "/out.miff" {
                b"/out.miff".as_slice()
            } else {
                b"/out"
            };
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
            assert_eq!(pixels(&bytes), COLORS, "{destination}");
        }
    }
}

#[test]
fn miff_keeps_single_frames_dimensions_and_write_position() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for command in ["magick", "convert", "magick convert"] {
        let result = shell
            .exec(&format!("{command} -size 2x3 xc:red -depth 8 miff:/single"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            pixels(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/single", &Default::default()))
                    .unwrap()
            ),
            [COLORS[0]; 6]
        );
    }
    let result = shell
        .exec("magick xc:red -size 2x1 xc:blue -write miff:/before -reverse miff:/after")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    for (path, expected) in [
        (b"/before".as_slice(), [COLORS[0], COLORS[2], COLORS[2]]),
        (b"/after", [COLORS[2], COLORS[2], COLORS[0]]),
    ] {
        assert_eq!(
            pixels(
                &run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
            ),
            expected
        );
    }
    assert_eq!(
        shell
            .exec("magick xc:red xc:blue /input.gif")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec("magick /input.gif miff:/from-gif").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        pixels(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/from-gif",
                &Default::default()
            ))
            .unwrap()
        ),
        [COLORS[0], COLORS[2]]
    );
}

#[test]
fn miff_failures_preserve_existing_output() {
    for failure in ["output", "encoding", "memory", "work", "cancel", "alpha"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let mut limits = ShellLimits::default();
        match failure {
            "output" => limits.max_output_bytes = 128,
            "encoding" => limits.max_input_bytes = 128,
            "memory" => limits.max_input_bytes = 64,
            "work" => limits.max_commands = 0,
            _ => {}
        }
        shell.set_limits(limits);
        let token = CancellationToken::new();
        if failure == "cancel" {
            token.cancel();
        }
        let input = match failure {
            "alpha" => "xc:none",
            "encoding" => "xc:red",
            _ => "xc:red xc:blue",
        };
        let result = shell.exec_cancellable(
            &format!("magick {input} -depth 8 miff:/out"),
            Default::default(),
            token,
        );
        match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{failure}");
                assert!(!result.used_typescript_bridge);
                assert!(result.stdout.is_empty());
                if failure == "encoding" {
                    assert!(
                        result.stderr.contains("output byte limit exceeded"),
                        "{}",
                        result.stderr
                    );
                }
            }
            Err(error) => assert!(
                error.contains("limit") || error.contains("cancel"),
                "{failure}: {error}"
            ),
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP",
            "{failure}"
        );
    }
}
