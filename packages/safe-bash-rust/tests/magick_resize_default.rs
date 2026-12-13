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
