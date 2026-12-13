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
