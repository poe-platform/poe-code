use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

fn page(bytes: &[u8]) -> [i64; 4] {
    let mut result = [0; 4];
    let mut at = 8;
    while at + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let data = &bytes[at + 8..at + 8 + len];
        let kind = &bytes[at + 4..at + 8];
        assert_eq!(
            png::crc32(&bytes[at + 4..at + 8 + len]),
            u32::from_be_bytes(bytes[at + 8 + len..at + 12 + len].try_into().unwrap())
        );
        if kind == b"IHDR" || kind == b"vpAg" {
            result[0] = u32::from_be_bytes(data[..4].try_into().unwrap()).into();
            result[1] = u32::from_be_bytes(data[4..8].try_into().unwrap()).into();
        } else if kind == b"oFFs" {
            result[2] = i32::from_be_bytes(data[..4].try_into().unwrap()).into();
            result[3] = i32::from_be_bytes(data[4..8].try_into().unwrap()).into();
        }
        at += len + 12;
    }
    result
}

fn tagged(input: &[u8], canvas: [i32; 4]) -> Vec<u8> {
    let mut out = input[..33].to_vec();
    for (kind, values) in [(b"vpAg", &canvas[..2]), (b"oFFs", &canvas[2..])] {
        out.extend(9u32.to_be_bytes());
        let start = out.len();
        out.extend(kind);
        for value in values {
            out.extend(value.to_be_bytes());
        }
        out.push(0);
        out.extend(png::crc32(&out[start..]).to_be_bytes());
    }
    out.extend(&input[33..]);
    out
}

#[test]
fn saved_png_preserves_virtual_canvas_and_explicit_resets() {
    use safe_bash_rust::vfs::fuse::FuseFileSystem;
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;
    let colors = [
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
        [0, 255, 255, 255],
        [255, 0, 255, 255],
    ];
    let plain = png::encode(2, 3, colors.as_flattened()).unwrap();
    let offset = tagged(&plain, [6, 5, 2, 1]);
    // Recorded ImageMagick 6.9.12-98 Q16 results: raster dimensions, page, and source pixel indices.
    let cases = &[
        ("-crop 1x1+0+0", false, [1, 1], [2, 3, 0, 0], &[0usize][..]),
        ("-crop 1x1+1+1", false, [1, 1], [2, 3, 1, 1], &[3]),
        ("-crop 2x1+0+2", false, [2, 1], [2, 3, 0, 2], &[4, 5]),
        ("-crop 1x1+1+1 +repage", false, [1, 1], [1, 1, 0, 0], &[3]),
        (
            "-transpose",
            false,
            [3, 2],
            [2, 3, 0, 0],
            &[0, 2, 4, 1, 3, 5],
        ),
        (
            "-transpose +repage",
            false,
            [3, 2],
            [3, 2, 0, 0],
            &[0, 2, 4, 1, 3, 5],
        ),
        (
            "-crop 1x3+1+0 -transpose",
            false,
            [3, 1],
            [1, 6, 0, 3],
            &[1, 3, 5],
        ),
        (
            "-transverse",
            false,
            [3, 2],
            [2, 3, -1, 1],
            &[5, 3, 1, 4, 2, 0],
        ),
        (
            "-transpose -flop",
            false,
            [3, 2],
            [2, 3, -1, 0],
            &[4, 2, 0, 5, 3, 1],
        ),
        (
            "-transpose -flip",
            false,
            [3, 2],
            [2, 3, 0, 1],
            &[1, 3, 5, 0, 2, 4],
        ),
        (
            "-transpose -flop -crop 2x2+0+0",
            false,
            [2, 2],
            [2, 3, 0, 0],
            &[2, 0, 3, 1],
        ),
        (
            "-transpose -flop +repage -crop 2x2+0+0",
            false,
            [2, 2],
            [3, 2, 0, 0],
            &[4, 2, 5, 3],
        ),
        (
            "-transpose",
            true,
            [3, 2],
            [3, 9, 1, 1],
            &[0, 2, 4, 1, 3, 5],
        ),
        (
            "-transverse",
            true,
            [3, 2],
            [3, 9, -1, 6],
            &[5, 3, 1, 4, 2, 0],
        ),
        ("-crop 2x2+1+1", true, [1, 2], [6, 5, 2, 1], &[0, 2]),
        (
            "-gravity center -crop 2x2+1+1",
            true,
            [1, 2],
            [6, 5, 2, 1],
            &[0, 2],
        ),
        (
            "-gravity southeast -crop 2x2-3+0",
            true,
            [1, 2],
            [6, 5, 3, 1],
            &[1, 3],
        ),
        ("-crop 1x1+3+2", true, [1, 1], [6, 5, 3, 2], &[3]),
        (
            "-thumbnail 2x3!",
            true,
            [2, 3],
            [2, 3, 0, 0],
            &[0, 1, 2, 3, 4, 5],
        ),
        (
            "-thumbnail 2x3!",
            false,
            [2, 3],
            [2, 3, 0, 0],
            &[0, 1, 2, 3, 4, 5],
        ),
        (
            "-resize 2x3!",
            true,
            [2, 3],
            [6, 5, 2, 1],
            &[0, 1, 2, 3, 4, 5],
        ),
        (
            "-filter point -thumbnail 1x1!",
            true,
            [1, 1],
            [1, 1, 0, 0],
            &[3],
        ),
        ("", true, [2, 3], [6, 5, 2, 1], &[0, 1, 2, 3, 4, 5]),
        ("+repage", true, [2, 3], [2, 3, 0, 0], &[0, 1, 2, 3, 4, 5]),
        ("", false, [2, 3], [2, 3, 0, 0], &[0, 1, 2, 3, 4, 5]),
        (
            "-rotate 90",
            false,
            [3, 2],
            [3, 2, 0, 0],
            &[4, 2, 0, 5, 3, 1],
        ),
    ];
    for profile in ["memory", "mount", "overlay"] {
        for mask in ["022", "077"] {
            for &(op, has_offset, dimensions, expected, indices) in cases {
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
                    "overlay" => Arc::new(
                        OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => memory,
                };
                let input = if has_offset { &offset } else { &plain };
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/input.png",
                    input,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec(&format!("umask {mask}; magick /input.png {op} /output.png"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{profile} {mask} {op}: {result:?}");
                assert!(result.stderr.is_empty(), "{result:?}");
                assert!(!result.used_typescript_bridge);
                let output = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.png",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(page(&output), expected, "{profile} {mask} {op}");
                let raster = png::decode(&output, 4096).unwrap();
                assert_eq!([raster.width, raster.height], dimensions);
                assert_eq!(
                    raster.pixels,
                    indices.iter().map(|&i| colors[i]).collect::<Vec<_>>()
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    *input
                );
                let check = shell.exec("stat -c %a /output.png; ls -A /").unwrap();
                assert_eq!(
                    check.stdout,
                    format!(
                        "{}\ndev\ninput.png\noutput.png\n",
                        if mask == "022" { "644" } else { "600" }
                    )
                );
            }
        }
    }
}

#[test]
fn offset_png_roundtrips_signed_offsets_in_all_png_coders() {
    let plain = png::encode(2, 3, &[255; 24]).unwrap();
    for canvas in [[9, 7, -2, 3], [6, 5, 2, -1]] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = tagged(&plain, canvas);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for format in ["png", "png24", "png32"] {
            let result = shell
                .exec(&format!("magick /input.png {format}:/output.png"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.png",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(page(&output), canvas.map(i64::from));
        }
    }
}

#[test]
fn right_angle_rotations_save_rotated_png_canvas_and_pixels() {
    let colors = [
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
        [0, 255, 255, 255],
        [255, 0, 255, 255],
    ];
    let plain = png::encode(2, 3, colors.as_flattened()).unwrap();
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI results, ordered by quarter turns.
    let dimensions = [[2, 3], [3, 2], [2, 3], [3, 2]];
    let indices = [
        [0, 1, 2, 3, 4, 5],
        [4, 2, 0, 5, 3, 1],
        [5, 4, 3, 2, 1, 0],
        [1, 3, 5, 0, 2, 4],
    ];
    let reset_pages = [[2, 3, 0, 0], [3, 2, 0, 0], [2, 3, 0, 0], [3, 2, 0, 0]];
    for (input, reset, expected_pages) in [
        (plain.clone(), "", reset_pages),
        (
            tagged(&plain, [6, 5, 2, 1]),
            "",
            [[6, 5, 2, 1], [5, 6, 1, 2], [6, 5, 2, 1], [5, 6, 1, 2]],
        ),
        (
            tagged(&plain, [9, 8, 1, 2]),
            "",
            [[9, 8, 1, 2], [8, 9, 3, 1], [9, 8, 6, 3], [8, 9, 2, 6]],
        ),
        (tagged(&plain, [9, 8, 1, 2]), "+repage", reset_pages),
    ] {
        for (angle, turn) in [
            (0, 0),
            (90, 1),
            (180, 2),
            (270, 3),
            (-90, 3),
            (450, 1),
            (360, 0),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.png",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!(
                    "magick /input.png {reset} -rotate {angle} /output.png"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stdout.is_empty(), "{result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.png",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(
                page(&output),
                expected_pages[turn],
                "{reset} -rotate {angle}"
            );
            let raster = png::decode(&output, 4096).unwrap();
            assert_eq!([raster.width, raster.height], dimensions[turn]);
            assert_eq!(raster.pixels, indices[turn].map(|i| colors[i]));
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.png",
                    &Default::default(),
                ))
                .unwrap(),
                input
            );
            let check = shell.exec("ls -A /").unwrap();
            assert_eq!(check.stdout, "dev\ninput.png\noutput.png\n");
        }
    }
}

#[test]
fn resize_scales_saved_png_canvas_without_changing_pixels_or_input() {
    use safe_bash_rust::vfs::fuse::FuseFileSystem;
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    let colors: Vec<[u8; 4]> = (0..3)
        .flat_map(|y| (0..4).map(move |x| [x * 60, y * 90, (x + y) * 30, 255]))
        .collect();
    let plain = png::encode(4, 3, colors.as_flattened()).unwrap();
    let up: Vec<_> = (0..6)
        .flat_map(|y| (0..8).map(move |x| (y / 2) * 4 + x / 2))
        .map(|i| colors[i])
        .collect();
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI pixels and saved page geometry.
    let cases = [
        ("-sample", vec![colors[0], colors[2], colors[8], colors[10]]),
        (
            "-scale",
            vec![
                [30, 30, 25, 255],
                [150, 30, 85, 255],
                [30, 150, 65, 255],
                [150, 150, 125, 255],
            ],
        ),
        (
            "-filter point -resize",
            vec![colors[1], colors[3], colors[9], colors[11]],
        ),
    ];
    for profile in ["memory", "mount", "overlay"] {
        for mask in ["022", "077"] {
            for has_offset in [false, true] {
                for (op, down) in &cases {
                    for (geometry, dimensions, expected_page, pixels) in [
                        ("8x6!", [8, 6], [18, 16, 4, 2], &up),
                        ("2x2!", [2, 2], [5, 5, 1, 0], down),
                        ("4x3!", [4, 3], [9, 8, 2, 1], &colors),
                    ] {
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
                            "overlay" => Arc::new(
                                OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse()))
                                    .unwrap(),
                            ),
                            _ => memory,
                        };
                        let input = if has_offset {
                            tagged(&plain, [9, 8, 2, 1])
                        } else {
                            plain.clone()
                        };
                        run_fuse_future(write_fuse_file(
                            fs.as_ref(),
                            b"/input.png",
                            &input,
                            &Default::default(),
                        ))
                        .unwrap();
                        let mut shell = Shell::new(
                            fs.clone(),
                            ShellOptions {
                                mode: BackendMode::NativeOnly,
                                ..Default::default()
                            },
                        );
                        let result = shell.exec(&format!(
                            "umask {mask}; chmod 640 /input.png; ln /input.png /alias; exec 3</input.png; magick /input.png {op} '{geometry}' /output.png; cat <&3 >/retained.png; exec 3<&-"
                        )).unwrap();
                        let context =
                            format!("{profile} {mask} offset={has_offset} {op} {geometry}");
                        assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                        assert!(
                            result.stdout.is_empty() && result.stderr.is_empty(),
                            "{context}: {result:?}"
                        );
                        assert!(!result.used_typescript_bridge);
                        let output = run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/output.png",
                            &Default::default(),
                        ))
                        .unwrap();
                        let raster = png::decode(&output, 4096).unwrap();
                        assert_eq!([raster.width, raster.height], dimensions, "{context}");
                        assert_eq!(&raster.pixels, pixels, "{context}");
                        assert_eq!(
                            page(&output),
                            if has_offset {
                                expected_page
                            } else {
                                [dimensions[0] as i64, dimensions[1] as i64, 0, 0]
                            },
                            "{context}"
                        );
                        for path in [b"/input.png".as_slice(), b"/alias", b"/retained.png"] {
                            assert_eq!(
                                run_fuse_future(read_fuse_file(
                                    fs.as_ref(),
                                    path,
                                    &Default::default()
                                ))
                                .unwrap(),
                                input,
                                "{context}"
                            );
                        }
                        let check = shell
                            .exec("stat -c '%a %h' /input.png /alias /output.png; ls -A /")
                            .unwrap();
                        assert_eq!(
                            check.stdout,
                            format!(
                                "640 2\n640 2\n{} 1\nalias\ndev\ninput.png\noutput.png\nretained.png\n",
                                if mask == "022" { "644" } else { "600" }
                            ),
                            "{context}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn resize_rounds_signed_page_offsets_and_preserves_identity_geometry() {
    let plain = png::encode(4, 3, &[255; 48]).unwrap();
    for op in [
        "-sample",
        "-scale",
        "-filter point -resize",
        "-filter triangle -resize",
        "-resize",
    ] {
        for (geometry, expected) in [
            ("2x2!", [5, 5, -1, -1]),
            ("8x6!", [18, 16, -4, -2]),
            ("4x3!", [9, 8, -2, -1]),
            ("6x6!", [14, 16, -3, -2]),
            ("12x3!", [27, 8, -6, -1]),
            ("3x3!", [7, 8, -2, -1]),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let input = tagged(&plain, [9, 8, -2, -1]);
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.png",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("magick /input.png {op} '{geometry}' /output.png"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.png",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(page(&output), expected, "{op} {geometry}");
        }
    }
}

#[test]
fn borders_grow_saved_canvas_without_moving_offsets() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    let colors: Vec<[u8; 4]> = (0..12).map(|i| [i * 20, 100, 200, 255]).collect();
    let plain = png::encode(4, 3, colors.as_flattened()).unwrap();
    for profile in ["memory", "mount", "overlay"] {
        for canvas in [None, Some([9, 8, 2, 1])] {
            for (x, y) in [(1, 2), (0, 0), (0, 2), (1, 0)] {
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
                    "overlay" => Arc::new(
                        OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => memory,
                };
                let input = canvas.map_or_else(|| plain.clone(), |page| tagged(&plain, page));
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/input.png",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec(&format!(
                        "magick /input.png -bordercolor white -border {x}x{y} /output.png"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.is_empty() && result.stderr.is_empty());
                assert!(!result.used_typescript_bridge);
                let output = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.png",
                    &Default::default(),
                ))
                .unwrap();
                let [w, h, ox, oy] = canvas.unwrap_or([4, 3, 0, 0]).map(i64::from);
                assert_eq!(
                    page(&output),
                    [w + 2 * x, h + 2 * y, ox, oy],
                    "{profile} {canvas:?} {x}x{y}"
                );
                let raster = png::decode(&output, 4096).unwrap();
                let (width, height) = ((4 + 2 * x) as usize, (3 + 2 * y) as usize);
                assert_eq!((raster.width, raster.height), (width, height));
                let mut expected = vec![[255; 4]; width * height];
                for row in 0..3 {
                    let start = (row + y as usize) * width + x as usize;
                    expected[start..start + 4].copy_from_slice(&colors[row * 4..row * 4 + 4]);
                }
                assert_eq!(raster.pixels, expected);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    input
                );
                assert_eq!(
                    shell.exec("rm /output.png; ls -A /").unwrap().stdout,
                    "dev\ninput.png\n"
                );
            }
        }
    }
}

#[test]
fn extent_saves_scaled_page_without_changing_source_pixels() {
    use safe_bash_rust::vfs::fuse::FuseFileSystem;
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    let colors: Vec<_> = (0..12)
        .map(|i| [(i % 4) * 60, (i / 4) * 90, (i % 4 + i / 4) * 30, 255])
        .collect();
    let plain = png::encode(4, 3, colors.as_flattened()).unwrap();
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI saved PNG geometry.
    for (w, h, scaled) in [
        (7, 6, [16, 16, 3, 2]),
        (4, 3, [9, 8, 2, 1]),
        (2, 2, [5, 5, 1, 0]),
        (20, 3, [45, 8, 10, 1]),
    ] {
        for offset in [false, true] {
            let input = if offset {
                tagged(&plain, [9, 8, 2, 1])
            } else {
                plain.clone()
            };
            let expected = if offset {
                scaled
            } else {
                [w as i64, h as i64, 0, 0]
            };
            for profile in ["memory", "mount", "overlay"] {
                let lower = Arc::new(MemoryVfs::new().fuse());
                run_fuse_future(write_fuse_file(
                    lower.as_ref(),
                    b"/input.png",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: lower,
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => Arc::new(
                        OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => lower,
                };
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                for mask in ["022", "077"] {
                    let result = shell.exec(&format!("umask {mask}; magick /input.png -background white -extent {w}x{h} /output.png")).unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                    assert!(result.stdout.is_empty() && result.stderr.is_empty());
                    assert!(!result.used_typescript_bridge);
                    let output = run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    assert_eq!(
                        page(&output),
                        expected,
                        "{profile} {mask} {w}x{h} offset={offset}"
                    );
                    let raster = png::decode(&output, 16384).unwrap();
                    assert_eq!((raster.width, raster.height), (w, h));
                    let pixels: Vec<_> = (0..h)
                        .flat_map(|y| (0..w).map(move |x| (x, y)))
                        .map(|(x, y)| {
                            if x < 4 && y < 3 {
                                colors[y * 4 + x]
                            } else {
                                [255; 4]
                            }
                        })
                        .collect();
                    assert_eq!(raster.pixels, pixels);
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/input.png",
                            &Default::default()
                        ))
                        .unwrap(),
                        input
                    );
                    let check = shell
                        .exec("stat -c %a /output.png; rm /output.png; ls -A /")
                        .unwrap();
                    assert_eq!(check.exit_code, 0);
                    assert!(check.stderr.is_empty());
                    assert_eq!(
                        check.stdout,
                        format!(
                            "{}\ndev\ninput.png\n",
                            if mask == "022" { "644" } else { "600" }
                        )
                    );
                }
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn shave_shrinks_saved_canvas_without_moving_offsets() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    let colors: Vec<[u8; 4]> = (0..3)
        .flat_map(|y| (0..4).map(move |x| [x * 60, y * 90, (x + y) * 30, 255]))
        .collect();
    let plain = png::encode(4, 3, colors.as_flattened()).unwrap();
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI: shave 1x1 retains pixels 5, 6
    // and changes page 9x8+2+1 to 7x6+2+1; a plain PNG stays unpaged.
    for profile in ["memory", "mount", "overlay"] {
        for mask in ["022", "077"] {
            for canvas in [None, Some([9, 8, 2, 1]), Some([9, 8, -2, -1])] {
                for (x, y) in [(1, 1), (0, 0), (1, 0), (0, 1)] {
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
                        "overlay" => Arc::new(
                            OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                        ),
                        _ => memory,
                    };
                    let input = canvas.map_or_else(|| plain.clone(), |page| tagged(&plain, page));
                    run_fuse_future(write_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &input,
                        &Default::default(),
                    ))
                    .unwrap();
                    let mut shell = Shell::new(
                        fs.clone(),
                        ShellOptions {
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    let context = format!("{profile} {mask} {canvas:?} {x}x{y}");
                    let result = shell.exec(&format!(
                        "umask {mask}; chmod 640 /input.png; ln /input.png /alias; exec 3</input.png; magick /input.png -shave {x}x{y} /output.png && cat <&3 >/retained.png && exec 3<&-"
                    )).unwrap();
                    assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                    assert!(
                        result.stdout.is_empty() && result.stderr.is_empty(),
                        "{context}: {result:?}"
                    );
                    assert!(!result.used_typescript_bridge);
                    let output = run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    let [w, h, ox, oy] = canvas.unwrap_or([4, 3, 0, 0]).map(i64::from);
                    assert_eq!(page(&output), [w - 2 * x, h - 2 * y, ox, oy], "{context}");
                    let raster = png::decode(&output, 4096).unwrap();
                    let (width, height) = ((4 - 2 * x) as usize, (3 - 2 * y) as usize);
                    assert_eq!((raster.width, raster.height), (width, height), "{context}");
                    let mut expected = Vec::new();
                    for row in y as usize..3 - y as usize {
                        expected.extend_from_slice(
                            &colors[row * 4 + x as usize..row * 4 + 4 - x as usize],
                        );
                    }
                    assert_eq!(raster.pixels, expected, "{context}");
                    for path in [b"/input.png".as_slice(), b"/alias", b"/retained.png"] {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                                .unwrap(),
                            input,
                            "{context}"
                        );
                    }
                    let check = shell.exec("stat -c '%a %h' /input.png /alias /output.png; rm /output.png /alias /retained.png; ls -A /").unwrap();
                    assert_eq!(check.exit_code, 0, "{check:?}");
                    assert_eq!(
                        check.stdout,
                        format!(
                            "640 2\n640 2\n{} 1\ndev\ninput.png\n",
                            if mask == "022" { "644" } else { "600" }
                        ),
                        "{context}"
                    );
                }
            }
        }
    }
}
