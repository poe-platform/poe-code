use safe_bash_rust::{
    MemoryVfs, Shell,
    vfs::{FuseMount, MountFuse, OverlayFuse, fuse::FuseFileSystem, fuse_runtime::*},
};
use std::sync::Arc;
use terminal_png_rust::png;

#[test]
fn png_coders_resolve_relative_paths_and_force_eight_bit_channels() {
    for profile in ["memory", "mounted", "overlay"] {
        for gray in [false, true] {
            let (width, height) = if gray { (3, 2) } else { (5, 4) };
            let pixels: Vec<u8> = (0..width * height)
                .flat_map(|i| {
                    if gray {
                        [i as u8 * 31, i as u8 * 31, i as u8 * 31, 255]
                    } else {
                        [
                            (i * 73) as u8,
                            (i * 59 + 11) as u8,
                            (i * 31 + 17) as u8,
                            (i * 11 + 1) as u8,
                        ]
                    }
                })
                .collect();
            let original = png::encode(width, height, &pixels).unwrap();
            let memory = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mounted" => Arc::new(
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
            let mut shell = Shell::new(fs.clone(), Default::default());
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/original.png",
                &original,
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(
                shell
                    .exec(if gray {
                        "magick /original.png -colorspace gray -alpha off /input.png"
                    } else {
                        "cp /original.png /input.png"
                    })
                    .unwrap()
                    .exit_code,
                0
            );
            let input = run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.png",
                &Default::default(),
            ))
            .unwrap();
            let source = png::decode(&input, 1 << 20).unwrap();
            for prefix in ["PNG24:", "png24:", "PNG32:", "png32:", "PNG:", "png:", ""] {
                for operation in ["", "-write PNG:copy.png"] {
                    let command = format!("cd /; magick input.png {operation} {prefix}output.png");
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                    let output = run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default(),
                    ))
                    .expect(&command);
                    let decoded = png::decode(&output, 1 << 20).unwrap();
                    assert_eq!(
                        (decoded.width, decoded.height),
                        (width as usize, height as usize)
                    );
                    assert_eq!(decoded.density, source.density);
                    assert_eq!(decoded.orientation, source.orientation);
                    let rgb = prefix.eq_ignore_ascii_case("png24:");
                    let rgba = prefix.eq_ignore_ascii_case("png32:");
                    assert_eq!(output[24], 8);
                    assert_eq!(
                        output[25],
                        if rgb {
                            2
                        } else if rgba || !gray {
                            6
                        } else {
                            0
                        },
                        "{command}"
                    );
                    let mut expected = pixels.clone();
                    if rgb {
                        for pixel in expected.as_chunks_mut::<4>().0 {
                            pixel[3] = 255;
                        }
                    }
                    assert_eq!(decoded.pixels.as_flattened(), expected, "{command}");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/input.png",
                            &Default::default()
                        ))
                        .unwrap(),
                        input
                    );
                    if !prefix.is_empty() {
                        assert!(
                            stat_fuse_path(
                                fs.as_ref(),
                                format!("/{prefix}output.png").as_bytes(),
                                &Default::default()
                            )
                            .is_err()
                        );
                    }
                    assert_eq!(
                        shell
                            .exec("rm /output.png; test ! -e /output.png")
                            .unwrap()
                            .exit_code,
                        0
                    );
                }
            }
        }
    }
}
