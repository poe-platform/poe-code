use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions,
    vfs::{
        fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
        stream_string_to_bytes,
    },
};
use std::sync::Arc;

// FFmpeg 6.1.1-3ubuntu5: three 16x16 RGB frames at 3 fps, encoded with libvpx-vp9.
// `ffmpeg -v error -i vp9.webm -pix_fmt rgb24 -f rawvideo -`
// Input SHA256: 57bc1759d82d2fb2c660cbf385fead0adc8fe7463ea316641b26c97228929b8a.
// YUV SHA256: 021ec96a99605c90e7f64ee3967b59f11ca1c9d372e398ecb9583124279ab84a.
// RGB SHA256: 600d6e157ac1ef53e14e5e60349cf02515b71d511b5d5383ab88088517154850.
const VIDEO: &[u8] = include_bytes!("fixtures/video-compat/vp9.webm");
const YUV: &[u8] = include_bytes!("fixtures/video-compat/vp9.yuv");
const RGB: &[u8] = include_bytes!("fixtures/video-compat/vp9.rgb");

fn shell(input: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.webm",
        input,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn vp9_decodes_key_and_inter_frames_to_reference_rgb() {
    let result = shell(VIDEO)
        .exec("ffmpeg -v error -i input.webm -pix_fmt rgb24 -f rawvideo -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual = stream_string_to_bytes(&result.stdout);
    assert_eq!(actual.len(), 3 * 16 * 16 * 3, "three decoded RGB frames");
    compare_rgb(&actual, RGB);
    let result = shell(VIDEO)
        .exec("ffmpeg -v error -i input.webm -pix_fmt yuv420p -f rawvideo -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        YUV,
        "exact decoded YUV planes"
    );
}

fn compare_rgb(actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len());
    // Existing BT.601 conversion rounds differently from FFmpeg's SIMD RGB path.
    // Require exact decoded YUV above, and at most 3/255 difference per RGB channel.
    for (i, (&actual, &expected)) in actual.iter().zip(expected).enumerate() {
        assert!(
            actual.abs_diff(expected) <= 3,
            "RGB byte {i}: {actual} != {expected}"
        );
    }
}

#[test]
fn vp9_seeks_decode_preroll_and_preserve_frame_timestamps() {
    let mut shell = shell(VIDEO);
    for args in [
        "-ss 0.333 -i input.webm -t 0.334",
        "-i input.webm -ss 0.333 -t 0.334",
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error {args} -pix_fmt rgb24 -f rawvideo -"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        compare_rgb(&stream_string_to_bytes(&result.stdout), &RGB[768..1536]);
    }
}

#[test]
fn vp9_failures_preserve_output_and_release_decoder_state() {
    let mut corrupt = VIDEO.to_vec();
    let header = corrupt
        .windows(3)
        .position(|b| b == [0x49, 0x83, 0x42])
        .unwrap();
    corrupt[header] = 0;
    let mut oversized = VIDEO.to_vec();
    // The 16-bit dimensions follow three color-space bits and one range bit.
    oversized[header + 3] |= 15;
    oversized[header + 4..header + 7].fill(255);
    oversized[header + 7] |= 240;
    for (input, memory_limit) in [
        (corrupt.as_slice(), ShellLimits::default().max_memory_bytes),
        (
            oversized.as_slice(),
            ShellLimits::default().max_memory_bytes,
        ),
        (VIDEO, 64 * 1024),
    ] {
        let mut shell = shell(input);
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/output",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(ShellLimits {
            max_memory_bytes: memory_limit,
            ..Default::default()
        });
        let result = shell
            .exec("ffmpeg -y -v error -i input.webm -pix_fmt rgb24 -f rawvideo /output")
            .unwrap();
        assert_ne!(
            result.exit_code, 0,
            "oversized, corrupt, or over-budget input must fail"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/output",
                &Default::default()
            ))
            .unwrap(),
            b"keep"
        );
        shell.set_limits(ShellLimits::default());
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/input.webm",
            VIDEO,
            &Default::default(),
        ))
        .unwrap();
        let recovered = shell
            .exec("ffmpeg -v error -i input.webm -pix_fmt rgb24 -f rawvideo -")
            .unwrap();
        assert_eq!(recovered.exit_code, 0, "{}", recovered.stderr);
        compare_rgb(&stream_string_to_bytes(&recovered.stdout), RGB);
    }
}
