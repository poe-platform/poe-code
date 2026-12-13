use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Decode the actual output scanlines independently of the RGBA8 image adapter.
fn rgba16(bytes: &[u8]) -> Vec<[u16; 4]> {
    let mut compressed = Vec::new();
    let header = terminal_png_rust::image_header::Png::read(bytes, |chunk| {
        compressed.extend_from_slice(chunk);
        Ok(())
    })
    .unwrap();
    let h = header.ihdr.unwrap();
    assert_eq!(&h[..8], &[0, 0, 0, 2, 0, 0, 0, 1]);
    let decoder = safe_bash_byte_codec_engine::png::PixelDecoder::new(
        h[8] as usize,
        h[9],
        header.palette,
        header.transparency.unwrap_or_default(),
    )
    .unwrap();
    let (mut raw, _) =
        terminal_png_rust::inflate::inflate_raw_bounded(&compressed[2..], 1024).unwrap();
    let filter = raw[0];
    terminal_png_rust::png::unfilter_row(
        &mut raw[1..],
        &[],
        decoder.bits_per_pixel().div_ceil(8),
        filter,
    )
    .unwrap();
    (0..2)
        .map(|x| decoder.pixel(&raw[1..], x).unwrap())
        .collect()
}

#[test]
fn png_copies_preserve_nonreplicated_16_bit_samples() {
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI inputs and RGBA16 output samples.
    let fixtures = [
        (
            include_bytes!("fixtures/png16-rgb-full.png").as_slice(),
            [
                [0x1234, 0x4567, 0x89ab, 0xffff],
                [0xabcd, 0x9876, 0x4321, 0xffff],
            ],
        ),
        (
            include_bytes!("fixtures/png16-rgba-full.png").as_slice(),
            [
                [0x1234, 0x4567, 0x89ab, 0xffff],
                [0xabcd, 0x9876, 0x4321, 0x8001],
            ],
        ),
        (
            include_bytes!("fixtures/png16-rgb-replicated.png").as_slice(),
            [
                [0x1212, 0x4545, 0x8989, 0xffff],
                [0xabab, 0x9898, 0x4343, 0xffff],
            ],
        ),
        (
            include_bytes!("fixtures/png16-rgba-replicated.png").as_slice(),
            [
                [0x1212, 0x4545, 0x8989, 0xffff],
                [0xabab, 0x9898, 0x4343, 0x8080],
            ],
        ),
    ];
    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for (input, source) in fixtures {
            assert_eq!(rgba16(input), source);
            let lower = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &lower.fuse(),
                b"/input.png",
                input,
                &Default::default(),
            ))
            .unwrap();
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "memory" => Arc::new(lower.fuse()),
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: Arc::new(lower.fuse()),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                _ => Arc::new(
                    OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse()))
                        .unwrap(),
                ),
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for depth in ["", "-depth 16", "-depth 8"] {
                let label = format!("{profile}, {source:04x?}, {depth}");
                let result = shell
                    .exec(&format!("umask 022; magick input.png {depth} output.png"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{label}: {}", result.stderr);
                assert!(
                    result.stderr.is_empty() && result.stdout.is_empty(),
                    "{label}"
                );
                assert!(!result.used_typescript_bridge, "{label}");
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.png",
                    &Default::default(),
                ))
                .unwrap();
                let expected = if depth == "-depth 8" {
                    source.map(|pixel| pixel.map(|sample| (sample >> 8) * 257))
                } else {
                    source
                };
                let actual = rgba16(&bytes);
                if actual != expected {
                    failures.push(format!("{label}: {actual:04x?}, expected {expected:04x?}"));
                }
                let stat = shell.exec("stat -c '%a %h' input.png output.png").unwrap();
                assert_eq!(stat.exit_code, 0, "{label}: {}", stat.stderr);
                assert_eq!(stat.stdout, "666 1\n644 1\n", "{label}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    input,
                    "{label}"
                );
                let cleanup = shell.exec("rm output.png").unwrap();
                assert_eq!(cleanup.exit_code, 0, "{label}: {}", cleanup.stderr);
                assert!(
                    cleanup.stdout.is_empty() && cleanup.stderr.is_empty(),
                    "{label}"
                );
                assert!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default()
                    ))
                    .is_err(),
                    "{label}"
                );
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn explicit_png_coders_resolve_paths_and_encode_requested_channels() {
    // ImageMagick 7.1.2-32 Q16-HDRI: PNG48 drops alpha; PNG64 retains it.
    let input = include_bytes!("fixtures/png16-rgba-replicated.png");
    let source = [
        [0x1212, 0x4545, 0x8989, 0xffff],
        [0xabab, 0x9898, 0x4343, 0x8080],
    ];
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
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
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (coder, encoding) in [
            ("PNG48", Some([16, 2])),
            ("png48", Some([16, 2])),
            ("PNG64", Some([16, 6])),
            ("png64", Some([16, 6])),
            ("PNG", None),
            ("PNG24", Some([8, 2])),
            ("PNG32", Some([8, 6])),
            ("png24", Some([8, 2])),
            ("png32", Some([8, 6])),
        ] {
            for operation in ["", "-write PNG:copy.png"] {
                let command = format!("umask 022; magick input.png {operation} {coder}:output.png");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{profile}: {command}: {result:?}");
                assert!(
                    result.stdout.is_empty() && result.stderr.is_empty(),
                    "{command}: {result:?}"
                );
                assert!(!result.used_typescript_bridge);
                let output = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/output.png",
                    &Default::default(),
                ))
                .expect(&command);
                if let Some(encoding) = encoding {
                    assert_eq!(&output[24..26], &encoding, "{command}");
                }
                let mut expected = source;
                if encoding.is_some_and(|v| v[1] == 2) {
                    for pixel in &mut expected {
                        pixel[3] = 0xffff;
                    }
                }
                assert_eq!(rgba16(&output), expected, "{command}");
                assert!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        format!("/{coder}:output.png").as_bytes(),
                        &Default::default(),
                    ))
                    .is_err(),
                    "{command}"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/input.png",
                        &Default::default()
                    ))
                    .unwrap(),
                    input
                );
                assert_eq!(shell.exec("stat -c %a output.png").unwrap().stdout, "644\n");
                let cleanup = shell
                    .exec("rm output.png; rm -f copy.png; ls -A /")
                    .unwrap();
                assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
                assert!(cleanup.stderr.is_empty(), "{cleanup:?}");
                assert_eq!(cleanup.stdout, "dev\ninput.png\n");
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
