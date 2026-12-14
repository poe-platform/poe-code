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

#[test]
fn chop_scales_saved_png_canvas_and_preserves_pixels() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    let offset = include_bytes!("../fixtures/magick-chop-offset.png");
    let source = png::decode(offset, 4096).unwrap();
    let plain = png::encode(4, 3, source.pixels.as_flattened()).unwrap();
    // Recorded ImageMagick 7.1.2 Q16-HDRI geometry and retained source pixels.
    for profile in ["memory", "mount", "overlay"] {
        for umask in ["022", "077"] {
            for tagged in [true, false] {
                for (geometry, dimensions, canvas, indices) in [
                    (
                        "1x1+0+0",
                        [3, 2],
                        [7, 5, 1, 1],
                        &[5usize, 6, 7, 9, 10, 11][..],
                    ),
                    ("2x2-1-1", [3, 2], [7, 5, 1, 1], &[5, 6, 7, 9, 10, 11]),
                    (
                        "1x0+0+0",
                        [3, 3],
                        [7, 8, 1, 1],
                        &[1, 2, 3, 5, 6, 7, 9, 10, 11],
                    ),
                    ("0x1+0+0", [4, 2], [9, 5, 1, 1], &[4, 5, 6, 7, 8, 9, 10, 11]),
                    (
                        "0x0+0+0",
                        [4, 3],
                        [9, 8, 2, 1],
                        &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
                    ),
                    (
                        "1x1+99+99",
                        [4, 3],
                        [9, 8, 2, 1],
                        &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
                    ),
                    (
                        "99x99",
                        [4, 3],
                        [9, 8, 2, 1],
                        &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
                    ),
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
                            OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                        ),
                        _ => memory,
                    };
                    let input: &[u8] = if tagged { offset } else { &plain };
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
                    let result = shell.exec(&format!(
                        "umask {umask}; chmod 640 /input.png; ln /input.png /retained.png; exec 3</input.png; magick /input.png -chop {geometry} /output.png && cat <&3 >/reader.png && exec 3<&-"
                    )).unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                    assert!(
                        result.stdout.is_empty() && result.stderr.is_empty(),
                        "{result:?}"
                    );
                    assert!(!result.used_typescript_bridge);
                    let output = run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/output.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    let expected_page = if tagged {
                        canvas
                    } else {
                        [dimensions[0] as i64, dimensions[1] as i64, 0, 0]
                    };
                    assert_eq!(
                        page(&output),
                        expected_page,
                        "{profile} {umask} {tagged} {geometry}"
                    );
                    let raster = png::decode(&output, 4096).unwrap();
                    assert_eq!([raster.width, raster.height], dimensions);
                    assert_eq!(
                        raster.pixels,
                        indices
                            .iter()
                            .map(|&i| source.pixels[i])
                            .collect::<Vec<_>>()
                    );
                    for path in [b"/input.png".as_slice(), b"/retained.png"] {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                                .unwrap(),
                            input
                        );
                        let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                        assert_eq!(stat.metadata.nlink, Some(2));
                        assert_eq!(stat.metadata.mode & 0o777, 0o640);
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/reader.png",
                            &Default::default()
                        ))
                        .unwrap(),
                        input
                    );
                    let stat =
                        stat_fuse_path(fs.as_ref(), b"/output.png", &Default::default()).unwrap();
                    assert_eq!(
                        stat.metadata.mode & 0o777,
                        if umask == "022" { 0o644 } else { 0o600 }
                    );
                    assert_eq!(stat.metadata.nlink, Some(1));
                    assert_eq!(
                        shell
                            .exec("rm /output.png /retained.png /reader.png; ls -A /")
                            .unwrap()
                            .stdout,
                        "dev\ninput.png\n"
                    );
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}
