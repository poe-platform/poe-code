use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pixels() -> Vec<u8> {
    (0..16)
        .flat_map(|y| {
            (0..16).flat_map(move |x| (0..3).map(move |c| ((17 * x + 29 * y + 71 * c) % 256) as u8))
        })
        .collect()
}

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    let mut ppm = b"P6\n16 16\n255\n".to_vec();
    ppm.extend(pixels());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        &ppm,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn gblur_matches_recorded_ffmpeg_8_rgb_pixels() {
    // FFmpeg 8.0.1 C/WASM (ffmpeg-wasm 0.0.100), RGB24 output for this PPM.
    // FFmpeg 6 differs at the borders; the pinned FFmpeg 8 output is intentional.
    let expected: &[u8] = &[
        13, 84, 154, 27, 98, 167, 43, 114, 180, 59, 130, 192, 76, 147, 195, 93, 163, 179, 110, 177,
        158, 127, 191, 57, 144, 198, 42, 160, 199, 50, 174, 161, 65, 189, 55, 82, 198, 39, 98, 207,
        47, 115, 199, 61, 130, 206, 72, 142, 36, 107, 173, 50, 120, 184, 66, 136, 191, 82, 152,
        193, 99, 168, 164, 116, 181, 87, 133, 189, 71, 149, 197, 50, 165, 183, 57, 178, 169, 71,
        186, 91, 87, 194, 53, 104, 181, 55, 121, 169, 68, 137, 98, 83, 152, 89, 95, 163, 63, 134,
        188, 77, 147, 194, 93, 162, 180, 110, 176, 166, 126, 189, 90, 142, 192, 60, 159, 178, 63,
        173, 165, 68, 186, 93, 82, 189, 80, 98, 175, 66, 114, 162, 66, 131, 90, 79, 147, 77, 94,
        163, 64, 110, 176, 69, 122, 182, 92, 161, 171, 105, 172, 161, 121, 185, 90, 138, 193, 78,
        153, 195, 64, 168, 166, 67, 182, 89, 80, 189, 76, 93, 192, 63, 109, 163, 70, 126, 86, 78,
        142, 73, 91, 158, 60, 106, 173, 67, 122, 186, 74, 138, 190, 85, 150, 179, 121, 185, 59,
        134, 190, 66, 149, 197, 59, 165, 184, 67, 178, 170, 76, 186, 93, 89, 193, 64, 105, 181, 67,
        121, 167, 74, 137, 90, 88, 153, 61, 103, 168, 64, 118, 182, 71, 134, 189, 85, 150, 193, 98,
        164, 164, 110, 176, 91, 149, 196, 50, 161, 180, 62, 175, 167, 71, 187, 95, 86, 190, 82,
        101, 176, 68, 116, 163, 71, 133, 92, 84, 149, 79, 98, 165, 65, 114, 178, 68, 130, 186, 81,
        146, 193, 95, 162, 180, 111, 175, 167, 125, 184, 90, 137, 195, 60, 174, 164, 69, 185, 90,
        82, 192, 77, 96, 194, 65, 112, 165, 72, 128, 88, 80, 144, 75, 93, 160, 62, 109, 174, 69,
        125, 187, 77, 141, 190, 90, 157, 176, 106, 172, 163, 122, 185, 91, 138, 189, 78, 153, 180,
        64, 164, 187, 63, 191, 68, 95, 196, 59, 108, 183, 67, 123, 169, 76, 139, 92, 90, 155, 63,
        105, 170, 66, 120, 184, 73, 137, 191, 87, 152, 194, 102, 167, 165, 117, 181, 88, 134, 188,
        75, 150, 191, 62, 165, 162, 69, 178, 87, 76, 184, 76, 85, 174, 64, 123, 164, 71, 136, 93,
        85, 151, 81, 100, 165, 67, 116, 179, 70, 132, 188, 83, 148, 195, 97, 164, 182, 113, 177,
        169, 129, 185, 92, 145, 192, 63, 161, 179, 66, 175, 166, 73, 189, 89, 87, 192, 59, 100,
        182, 60, 111, 62, 84, 151, 69, 96, 163, 62, 111, 175, 70, 127, 183, 79, 143, 191, 92, 159,
        178, 108, 173, 165, 124, 186, 94, 140, 189, 81, 156, 175, 67, 171, 162, 70, 185, 91, 83,
        192, 78, 97, 196, 63, 112, 167, 65, 127, 94, 74, 139, 53, 111, 176, 65, 123, 185, 74, 139,
        187, 89, 154, 173, 104, 169, 160, 119, 183, 89, 136, 190, 76, 151, 193, 63, 166, 164, 71,
        180, 87, 79, 189, 74, 92, 196, 61, 108, 183, 68, 124, 170, 76, 140, 93, 88, 155, 63, 99,
        166, 72, 139, 191, 85, 151, 192, 99, 166, 162, 115, 179, 85, 131, 187, 72, 147, 194, 59,
        163, 181, 66, 176, 168, 75, 184, 91, 89, 191, 62, 104, 179, 65, 119, 166, 72, 136, 94, 86,
        151, 81, 100, 166, 67, 115, 180, 66, 127, 186, 98, 167, 176, 111, 177, 165, 126, 189, 89,
        143, 191, 60, 159, 177, 63, 173, 164, 70, 185, 92, 84, 188, 79, 99, 174, 66, 115, 161, 69,
        131, 89, 81, 148, 77, 96, 163, 64, 112, 176, 71, 128, 184, 79, 143, 193, 87, 156, 183, 125,
        192, 63, 139, 194, 70, 154, 196, 61, 170, 165, 66, 184, 89, 79, 190, 75, 93, 192, 62, 109,
        162, 69, 126, 86, 78, 142, 72, 91, 159, 59, 106, 175, 66, 123, 188, 75, 139, 189, 89, 156,
        175, 102, 172, 162, 114, 184, 94, 152, 210, 52, 165, 188, 64, 181, 171, 73, 195, 92, 86,
        202, 62, 102, 183, 64, 119, 168, 71, 135, 89, 85, 152, 59, 100, 169, 61, 116, 185, 68, 132,
        198, 82, 149, 201, 97, 166, 165, 113, 183, 85, 128, 199, 70, 140, 211, 55, 173, 204, 64,
        186, 107, 77, 200, 86, 91, 209, 63, 106, 196, 63, 123, 103, 74, 140, 82, 88, 156, 60, 104,
        173, 60, 120, 190, 71, 137, 204, 85, 153, 213, 101, 170, 199, 117, 187, 100, 133, 204, 58,
        149, 220, 56, 161, 232, 58,
    ];
    let mut shell = shell();
    for filter in ["gblur=sigma=1", "gblur=1"] {
        let result = shell.exec(&format!("ffmpeg -y -v error -i in.ppm -vf {filter} -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo -")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{filter}");
    }
}

#[test]
fn null_and_disabled_gblur_preserve_pixels() {
    let mut shell = shell();
    for filter in ["null", "gblur=sigma=0", "gblur=planes=0"] {
        let result = shell
            .exec(&format!(
                "ffmpeg -y -v error -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), pixels(), "{filter}");
    }
}

#[test]
fn invalid_gblur_options_do_not_replace_output() {
    let mut shell = shell();
    for filter in [
        "gblur=sigma=-1",
        "gblur=sigma=NaN",
        "gblur=sigma=1025",
        "gblur=steps=0",
        "gblur=steps=7",
        "gblur=planes=16",
        "gblur=sigmaV=-2",
        "gblur=unknown=1",
        "gblur=1:1:15:-1:9",
    ] {
        shell.exec("printf keep > output.rgb").unwrap();
        let result = shell.exec(&format!("ffmpeg -y -v error -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo output.rgb")).unwrap();
        assert_ne!(result.exit_code, 0, "{filter}");
        assert!(
            result.stderr.contains("gblur"),
            "{filter}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output.rgb").unwrap().stdout, "keep");
    }
}

#[test]
fn gblur_plane_mask_uses_planar_gbr_order() {
    let mut shell = shell();
    let run = |shell: &mut Shell, filter: &str| {
        let result = shell
            .exec(&format!(
                "ffmpeg -y -v error -i in.ppm -vf {filter} -frames:v 1 -pix_fmt rgb24 -f rawvideo -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        stream_string_to_bytes(&result.stdout)
    };
    let blurred = run(&mut shell, "gblur=1");
    let green = run(&mut shell, "gblur=1:1:1");
    for (i, value) in pixels().into_iter().enumerate() {
        assert_eq!(green[i], if i % 3 == 1 { blurred[i] } else { value });
    }
    assert_ne!(green, pixels());
}

#[test]
fn gblur_keeps_memory_limits_and_cancellation() {
    let mut shell = shell();
    shell.exec("printf keep > output.rgb").unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 2600,
        ..Default::default()
    });
    let result = shell.exec("ffmpeg -y -v error -i in.ppm -vf gblur=1 -frames:v 1 -pix_fmt rgb24 -f rawvideo output.rgb").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("memory"), "{}", result.stderr);
    assert_eq!(shell.exec("cat output.rgb").unwrap().stdout, "keep");
    let token = safe_bash_rust::CancellationToken::default();
    token.cancel();
    assert!(shell.exec_cancellable(
        "ffmpeg -y -v error -i in.ppm -vf gblur=1 -frames:v 1 -pix_fmt rgb24 -f rawvideo output.rgb",
        Default::default(), token,
    ).unwrap_err().contains("cancelled"));
    assert_eq!(shell.exec("cat output.rgb").unwrap().stdout, "keep");
}

#[test]
fn gblur_matches_recorded_scalar_gray_controls() {
    // Recorded FFmpeg 7.0.2 -cpuflags 0 controls, shared with gblur.test.ts.
    // Scalar arithmetic agrees with the pinned FFmpeg 8 RGB regression above.
    for (format, w, h, filter, hash) in [
        (
            "gray",
            3,
            1,
            "gblur=1",
            "8d0446fce0a0cfb30a1723b1911b3e9cab9db803f2712750bc13169af368e0a1",
        ),
        (
            "gray",
            1,
            3,
            "gblur=1",
            "8d0446fce0a0cfb30a1723b1911b3e9cab9db803f2712750bc13169af368e0a1",
        ),
        (
            "gray",
            1,
            1,
            "gblur=1",
            "27abdeddfe8503496adeb623466caa47da5f63abd2bc6fa19f6cfcb73ecfed70",
        ),
        (
            "gray",
            32,
            32,
            "gblur",
            "7675d88706f03cc73f5deecf5cc1eaada8d2f44e5f7ce03f8453716949091aa6",
        ),
        (
            "gray",
            32,
            32,
            "gblur=1:1:15:0",
            "53ed1f0543a17df6806172e8363e0729fd16c5277f51d65a34c89ee6ea84b4ca",
        ),
        (
            "gray",
            32,
            32,
            "gblur=0:3:15:2",
            "e45932b43df48c348a77824a03aa4a004175f9021c5b51bd68a6d505004defa0",
        ),
        (
            "gray",
            32,
            32,
            "gblur=2:2.5:1.5",
            "f55ee7e0a5444b8f1e1c5ef4479a6e9d43e467468cb364f61b18aee4528f7e39",
        ),
    ] {
        let mut input = format!("P5\n{w} {h}\n255\n").into_bytes();
        input.extend((0..w * h).map(|i| {
            if i == 0 || i == h / 2 * w + w / 2 {
                245
            } else {
                20
            }
        }));
        let fs = MemoryVfs::new();
        let name = "in.pgm";
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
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
        let result = shell.exec(&format!("ffmpeg -v error -i {name} -vf {filter} -frames:v 1 -pix_fmt {format} -f rawvideo output.raw")).unwrap();
        assert_eq!(result.exit_code, 0, "{w}x{h} {filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let result = shell.exec("sha256sum output.raw").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            result.stdout.split_whitespace().next(),
            Some(hash),
            "{format} {w}x{h} {filter}"
        );
    }
}
