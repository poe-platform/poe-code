use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
use terminal_png_rust::png;

fn unhex(value: &str) -> Vec<u8> {
    (0..value.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn default_resize_selects_native_filter_for_saved_rgb_and_rgba_pngs() {
    // ImageMagick 7.1.2-32 Q16-HDRI: identical opaque red/green/blue pixels,
    // encoded as RGB and RGBA. Expected bytes are decoded native RGBA8 output.
    let mut failures = Vec::new();
    for (alpha, input) in [
        (
            false,
            "89504e470d0a1a0a0000000d4948445200000003000000010802000000948283e30000000e49444154789c63f8cfc0c000c6000efb02fe091c16340000000049454e44ae426082",
        ),
        (
            true,
            "89504e470d0a1a0a0000000d49484452000000030000000108060000001be014b40000001249444154789c63f8cfc0f01f0c19feff070023e905fb70959d620000000049454e44ae426082",
        ),
    ] {
        let input = unhex(input);
        assert_eq!(input[25], if alpha { 6 } else { 2 });
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for filter in ["", "-filter Lanczos", "-filter Mitchell"] {
            for (width, height) in [(2, 1), (6, 2)] {
                let command =
                    format!("magick /input.png {filter} -resize {width}x{height}! /output.png");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert!(
                    result.stdout.is_empty() && result.stderr.is_empty(),
                    "{result:?}"
                );
                assert!(!result.used_typescript_bridge);
                let output = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.png",
                    &Default::default(),
                ))
                .unwrap();
                let decoded = png::decode(&output, 4096).unwrap();
                assert_eq!((decoded.width, decoded.height), (width, height));
                let expected = match (filter, alpha, width) {
                    ("-filter Mitchell", _, 2) | ("", true, 2) => "9c6400ff00649cff",
                    (_, _, 2) => "a76b00ff006ba7ff",
                    ("-filter Lanczos", _, _) => "ff000affd03f00ff43dd00ff00dd43ff003fd0ff0a00ffff",
                    _ => "ff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffff",
                };
                let expected = unhex(expected).repeat(height);
                if decoded.pixels.as_flattened() != expected {
                    failures.push(format!(
                        "alpha={alpha}, {command}: {:?} != {expected:?}",
                        decoded.pixels.as_flattened()
                    ));
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    input
                );
                let cleanup = shell.exec("rm /output.png; test ! -e /output.png").unwrap();
                assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
                assert!(cleanup.stdout.is_empty() && cleanup.stderr.is_empty());
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn default_resize_in_image_stacks_matches_recorded_native_pixels() {
    // ImageMagick 7.1.2-35 Q16-HDRI, decoded RGBA8. For the mixed stack,
    // resize the exact saved, alpha-bearing 6x3 stack to 6x4. For GIF frame
    // normalization, resize the saved alpha-bearing 2x3 gradient to 4x2.
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let colors = png::encode(3, 1, &[255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/colors.png",
        &colors,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        shell
            .exec("magick -size 4x2 gradient:red-blue /in.png")
            .unwrap()
            .exit_code,
        0
    );
    for (command, width, height, expected) in [
        (
            "magick /colors.png[2x1!] /output.png",
            2,
            1,
            "9c6400ff00649cff",
        ),
        (
            "magick /colors.png[6x2!] /output.png",
            6,
            2,
            "ff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffffff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffff",
        ),
        (
            "magick /in.png -channel RGB -negate -size 2x3 gradient:red-blue +append -resize 6x4! /output.png",
            6,
            4,
            "02fffdff02fffdff02fffdff10f1effff00e0ffffe0001ff9dff59ff9dff59ff9dff59ff9ff158ffb40e4bffb5004bffffff59ffffff59ffffff59fffdf15eff550eb0ff4b00b5fffffffdfffffffdfffffffdfff1f1fdff0f0efeff0100feff",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stdout.is_empty() && result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.png",
            &Default::default(),
        ))
        .unwrap();
        let image = png::decode(&bytes, 4096).unwrap();
        assert_eq!((image.width, image.height), (width, height), "{command}");
        assert_eq!(image.pixels.as_flattened(), unhex(expected), "{command}");
    }
    assert_eq!(
        shell
            .exec("magick /in.png -delay 7 -loop 3 /in.gif")
            .unwrap()
            .exit_code,
        0
    );
    let command = "magick /in.gif -channel RGB -negate -size 2x3 gradient:red-blue /output.gif";
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert!(result.stdout.is_empty() && result.stderr.is_empty());
    assert!(!result.used_typescript_bridge);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.gif",
        &Default::default(),
    ))
    .unwrap();
    let mut frames = Vec::new();
    let image = terminal_png_rust::gif::decode(&bytes, usize::MAX, 4096, |pixels, _| {
        frames.push(pixels.to_vec());
        Ok(())
    })
    .unwrap();
    assert_eq!((image.width, image.height), (4, 2));
    assert_eq!(frames.len(), 2);
    assert_eq!(
        frames[0],
        [[0, 255, 255, 255]; 4]
            .into_iter()
            .chain([[255, 255, 0, 255]; 4])
            .collect::<Vec<_>>()
    );
    assert_eq!(
        frames[1],
        [[207, 0, 49, 255]; 4]
            .into_iter()
            .chain([[49, 0, 207, 255]; 4])
            .collect::<Vec<_>>()
    );
    let delays: Vec<_> = bytes
        .windows(8)
        .filter(|block| block.starts_with(&[0x21, 0xf9, 4]))
        .map(|block| u16::from_le_bytes([block[4], block[5]]))
        .collect();
    // Preserve the first frame's delay; the new canvas keeps the default.
    assert_eq!(delays, [7, 10]);
    assert!(
        bytes
            .windows(16)
            .any(|block| block == b"NETSCAPE2.0\x03\x01\x02\x00\x00")
    );
}

#[test]
fn append_preserves_alpha_state_for_default_resize() {
    // ImageMagick 7.1.2 Q16-HDRI, decoded RGBA8. Appending these RGB
    // inputs gives the same red/green/blue strip as the single-image controls.
    let blue = unhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c636060f80f00010301000889c2ec0000000049454e44ae426082",
    );
    let mut failures = Vec::new();
    for (append, width, height, input) in [
        (
            "+append",
            2,
            1,
            "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
        ),
        (
            "-append",
            1,
            2,
            "89504e470d0a1a0a0000000d494844520000000100000002080200000016e321700000000e49444154789c63f8cf0004ff190008ff01ff40212c2e0000000049454e44ae426082",
        ),
    ] {
        let input = unhex(input);
        for (first_alpha, second_alpha, options, alpha) in [
            (false, false, "", false),
            (true, false, "", true),
            (false, true, "", true),
            (true, true, "", true),
            (true, true, "-alpha off", false),
            (false, false, "-alpha on", true),
            (false, false, "-background none", true),
        ] {
            let first = if first_alpha {
                png::encode(width, height, &[255, 0, 0, 255, 0, 255, 0, 255]).unwrap()
            } else {
                input.clone()
            };
            let second = if second_alpha {
                png::encode(1, 1, &[0, 0, 255, 255]).unwrap()
            } else {
                blue.clone()
            };
            let fs = MemoryVfs::new();
            for (path, bytes) in [(b"/first.png".as_slice(), &first), (b"/blue.png", &second)] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for filter in ["", "-filter Lanczos", "-filter Mitchell", "-alpha off"] {
                for size in [2, 3, 6] {
                    let cross = if size == 6 { 2 } else { 1 };
                    let (w, h) = if append == "+append" {
                        (size, cross)
                    } else {
                        (cross, size)
                    };
                    let resize = if size == 3 {
                        String::new()
                    } else {
                        format!("-resize {w}x{h}!")
                    };
                    let command = format!(
                        "magick /first.png /blue.png {options} {append} {filter} {resize} /output.png"
                    );
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                    assert!(
                        result.stdout.is_empty() && result.stderr.is_empty(),
                        "{result:?}"
                    );
                    assert!(!result.used_typescript_bridge);
                    let output = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/output.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    let image = png::decode(&output, 4096).unwrap();
                    assert_eq!((image.width, image.height), (w, h));
                    let expected = unhex(match (filter, alpha, size) {
                        (_, _, 3) => "ff0000ff00ff00ff0000ffff",
                        ("-filter Mitchell", _, 2) | ("", true, 2) => "9c6400ff00649cff",
                        (_, _, 2) => "a76b00ff006ba7ff",
                        ("-filter Lanczos", _, _) => {
                            "ff000affd03f00ff43dd00ff00dd43ff003fd0ff0a00ffff"
                        }
                        _ => "ff0000ffc34000ff40c500ff00c540ff0040c3ff0000ffff",
                    });
                    let expected = if append == "+append" {
                        expected.repeat(cross)
                    } else {
                        expected
                            .as_chunks::<4>()
                            .0
                            .iter()
                            .flat_map(|pixel| pixel.repeat(cross))
                            .collect()
                    };
                    if image.pixels.as_flattened() != expected {
                        failures.push(format!("first_alpha={first_alpha} second_alpha={second_alpha} {command}: {:?} != {expected:?}", image.pixels.as_flattened()));
                    }
                }
            }
            for (path, bytes) in [(b"/first.png".as_slice(), &first), (b"/blue.png", &second)] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    *bytes
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn append_keeps_transparent_background_padding() {
    let fs = MemoryVfs::new();
    let input = png::encode(2, 1, &[255, 0, 0, 255, 0, 255, 0, 255]).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.png",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (background, padding) in [
        ("white", [255, 255, 255, 255]),
        ("none", [0, 0, 0, 0]),
        ("'#12345670'", [18, 52, 86, 112]),
    ] {
        let command = format!(
            "magick /input.png xc:blue -alpha off -background {background} -append /output.png"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stdout.is_empty() && result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.png",
            &Default::default(),
        ))
        .unwrap();
        let image = png::decode(&bytes, 4096).unwrap();
        assert_eq!((image.width, image.height), (2, 2));
        assert_eq!(
            image.pixels,
            [
                [255, 0, 0, 255],
                [0, 255, 0, 255],
                [0, 0, 255, 255],
                padding
            ]
        );
    }
}

#[test]
fn append_resize_preserves_readers_aliases_modes_and_cleanup() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };

    let input = unhex(
        "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    );
    let blue = unhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c636060f80f00010301000889c2ec0000000049454e44ae426082",
    );
    for profile in ["memory", "mount", "overlay"] {
        for mask in ["022", "077"] {
            let memory: Arc<dyn FuseFileSystem> = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: memory,
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => {
                    Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
                }
                _ => memory,
            };
            for (path, bytes) in [
                (b"/input.png".as_slice(), &input),
                (b"/blue.png", &blue),
                (b"/output.png", &input),
            ] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&format!("umask {mask}; chmod 640 /input.png /output.png; ln /input.png /alias.png; ln /output.png /old.png; exec 3</input.png; exec 4</output.png; magick /input.png /blue.png +append -resize 2x1! /output.png && magick /input.png /blue.png +append -resize 2x1! /new.png && cat <&3 >/reader.png && cat <&4 >/old-reader.png; status=$?; exec 3<&-; exec 4<&-; exit $status")).unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {mask}: {result:?}");
            assert!(result.stdout.is_empty() && result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            let output = run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/output.png",
                &Default::default(),
            ))
            .unwrap();
            let image = png::decode(&output, 4096).unwrap();
            assert_eq!((image.width, image.height), (2, 1));
            assert_eq!(image.pixels.as_flattened(), unhex("a76b00ff006ba7ff"));
            for path in [
                b"/input.png".as_slice(),
                b"/alias.png",
                b"/old.png",
                b"/reader.png",
                b"/old-reader.png",
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    input,
                    "{profile} {mask} {path:?}"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/blue.png",
                    &Default::default()
                ))
                .unwrap(),
                blue
            );
            let input_stat =
                stat_fuse_path(fs.as_ref(), b"/input.png", &Default::default()).unwrap();
            let alias_stat =
                stat_fuse_path(fs.as_ref(), b"/alias.png", &Default::default()).unwrap();
            assert!(input_stat.metadata.identity.is_some());
            assert_eq!(input_stat.metadata.identity, alias_stat.metadata.identity);
            assert_eq!(input_stat.metadata.nlink, Some(2));
            assert_eq!(input_stat.metadata.mode & 0o777, 0o640);
            let output_stat =
                stat_fuse_path(fs.as_ref(), b"/output.png", &Default::default()).unwrap();
            let old_stat = stat_fuse_path(fs.as_ref(), b"/old.png", &Default::default()).unwrap();
            assert_ne!(output_stat.metadata.identity, old_stat.metadata.identity);
            assert_eq!(output_stat.metadata.nlink, Some(1));
            assert_eq!(old_stat.metadata.nlink, Some(1));
            assert_eq!(old_stat.metadata.mode & 0o777, 0o640);
            assert_eq!(output_stat.metadata.mode & 0o777, 0o640);
            let new_stat = stat_fuse_path(fs.as_ref(), b"/new.png", &Default::default()).unwrap();
            assert_eq!(new_stat.metadata.nlink, Some(1));
            assert_eq!(
                new_stat.metadata.mode & 0o777,
                if mask == "022" { 0o644 } else { 0o600 }
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/new.png",
                    &Default::default()
                ))
                .unwrap(),
                output
            );
            let cleanup = shell.exec("rm /input.png /blue.png /output.png /alias.png /old.png /reader.png /old-reader.png /new.png; ls -A /").unwrap();
            assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
            assert!(cleanup.stderr.is_empty());
            assert_eq!(cleanup.stdout, "dev\n");
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}
