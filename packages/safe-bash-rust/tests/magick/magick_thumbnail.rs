use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

#[test]
fn thumbnail_gradient_and_resize_controls_match_native_pixels() {
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI controls, including Triangle and Point.
    let (mut shell, fs) = Shell::with_memory_fs();
    for line in include_str!("../fixtures/magick-thumbnail-native.txt").lines() {
        let fields: Vec<_> = line.split_whitespace().collect();
        let [kind, operation, filter, width, height, hex] = fields.as_slice() else {
            panic!("invalid native fixture")
        };
        let input = if *kind == "rgb" {
            include_bytes!("../fixtures/magick-thumbnail-gradient-rgb.png").as_slice()
        } else {
            include_bytes!("../fixtures/magick-thumbnail-gradient-rgba.png").as_slice()
        };
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            input,
            &Default::default(),
        ))
        .unwrap();
        let filter = if *filter == "default" {
            String::new()
        } else {
            format!("-filter {filter}")
        };
        let command =
            format!("magick /source.png {filter} -{operation} {width}x{height}! /out.png");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(result.stdout.is_empty() && result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
        let raster = png::decode(&bytes, 4096).unwrap();
        assert_eq!(
            (raster.width, raster.height),
            (width.parse().unwrap(), height.parse().unwrap())
        );
        let expected: Vec<_> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        assert_eq!(raster.pixels.as_flattened(), expected, "{kind} {command}");
    }
}

#[test]
fn saved_thumbnail_pixels_match_native_default_and_explicit_filters() {
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI RGBA8, from RGB and opaque RGBA PNGs.
    let cases = [
        ("", 2, 1, "a96a00ff006aa9ff"),
        (
            "",
            6,
            2,
            "ff000affd13b00ff40e200ff00e240ff003bd1ff0a00ffffff000affd13b00ff40e200ff00e240ff003bd1ff0a00ffff",
        ),
        ("-filter Lanczos", 2, 1, "a76b00ff006ba7ff"),
        (
            "-filter Lanczos",
            6,
            2,
            "ff000affd03f00ff43dd00ff00dd43ff003fd0ff0a00ffffff000affd03f00ff43dd00ff00dd43ff003fd0ff0a00ffff",
        ),
        ("-filter Mitchell", 2, 1, "9c6400ff00649cff"),
        (
            "-filter Mitchell",
            6,
            2,
            "ff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffffff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffff",
        ),
    ];
    for input in [
        include_bytes!("../fixtures/magick-thumbnail-rgb.png").as_slice(),
        include_bytes!("../fixtures/magick-thumbnail-rgba.png").as_slice(),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            input,
            &Default::default(),
        ))
        .unwrap();
        for (filter, width, height, hex) in cases {
            let command =
                format!("magick /source.png {filter} -thumbnail {width}x{height}! /out.png");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert!(result.stdout.is_empty() && result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                    .unwrap();
            let raster = png::decode(&bytes, 4096).unwrap();
            assert_eq!((raster.width, raster.height), (width, height));
            let expected: Vec<_> = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                .collect();
            assert_eq!(
                raster.pixels.as_flattened(),
                expected,
                "{command}, PNG color type {}",
                input[25]
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/source.png",
                    &Default::default()
                ))
                .unwrap(),
                input
            );
            assert_eq!(shell.exec("rm /out.png").unwrap().exit_code, 0);
            assert!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                    .is_err()
            );
        }
    }
}
