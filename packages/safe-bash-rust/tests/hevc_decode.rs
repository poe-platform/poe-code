use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions,
    vfs::{
        fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
        stream_string_to_bytes,
    },
};
use std::sync::Arc;

// FFmpeg 6.1.1-3ubuntu5, three 16x16 frames at 3 fps encoded with libx265.
// Input SHA256: 73c8c5154335be4d5ab4dc372073574941cbb5fd4f633100ee6b0a9fa9b1037c.
// RGB SHA256: 78e76d630ce4bb23762a7fb9063f6a7e3754aa0b41dc3bb07aa6740c9826c53a.
const VIDEO: &[u8] = include_bytes!("fixtures/video-compat/hevc.mp4");
const RGB: &[u8] = include_bytes!("fixtures/video-compat/hevc.rgb");

fn shell(input: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.mp4",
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
fn hevc_decodes_reference_rgb_without_fallback() {
    let result = shell(VIDEO)
        .exec("ffmpeg -v error -i input.mp4 -pix_fmt rgb24 -f rawvideo -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual = stream_string_to_bytes(&result.stdout);
    assert_eq!(actual.len(), 3 * 16 * 16 * 3);
    compare_rgb(&actual, RGB);
}

fn compare_rgb(actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len());
    // The existing BT.601 conversion differs from libswscale by at most 3/255.
    for (i, (&actual, &expected)) in actual.iter().zip(expected).enumerate() {
        assert!(
            actual.abs_diff(expected) <= 3,
            "RGB byte {i}: {actual} != {expected}"
        );
    }
}

#[test]
fn hevc_preserves_presentation_order_and_seek_timestamps() {
    let mut shell = shell(VIDEO);
    for args in [
        "-ss 0.333333 -i input.mp4 -t 0.333333",
        "-i input.mp4 -ss 0.333333 -t 0.333333",
        "-i input.mp4 -ss 0.333333 -t 0.333333 -fps_mode passthrough",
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
fn hevc_failures_preserve_output_and_release_decoder_state() {
    let mut corrupt = VIDEO.to_vec();
    let packet = corrupt.windows(4).position(|b| b == b"mdat").unwrap() + 4;
    corrupt[packet..packet + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    let mut invalid_header = VIDEO.to_vec();
    invalid_header[packet + 4] |= 0x80;
    let mut invalid_config = VIDEO.to_vec();
    let config = invalid_config
        .windows(4)
        .position(|b| b == b"hvcC")
        .unwrap()
        + 4;
    invalid_config[config + 22] = 255;
    for (input, memory_limit) in [
        (corrupt.as_slice(), ShellLimits::default().max_memory_bytes),
        (
            invalid_header.as_slice(),
            ShellLimits::default().max_memory_bytes,
        ),
        (
            invalid_config.as_slice(),
            ShellLimits::default().max_memory_bytes,
        ),
        (VIDEO, 64 * 1024),
        (VIDEO, 1024 * 1024 + 1024),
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
            .exec("ffmpeg -y -v error -i input.mp4 -pix_fmt rgb24 -f rawvideo /output")
            .unwrap();
        assert_ne!(
            result.exit_code, 0,
            "corrupt or over-budget input must fail"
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
            b"/input.mp4",
            VIDEO,
            &Default::default(),
        ))
        .unwrap();
        let recovered = shell
            .exec("ffmpeg -v error -i input.mp4 -pix_fmt rgb24 -f rawvideo -")
            .unwrap();
        assert_eq!(recovered.exit_code, 0, "{}", recovered.stderr);
        compare_rgb(&stream_string_to_bytes(&recovered.stdout), RGB);
    }
}

#[test]
fn hevc_loop_restarts_decode_state_in_presentation_order() {
    let result = shell(VIDEO)
        .exec("ffmpeg -v error -stream_loop 1 -i input.mp4 -pix_fmt rgb24 -f rawvideo -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual = stream_string_to_bytes(&result.stdout);
    assert_eq!(actual.len(), 2 * RGB.len());
    compare_rgb(&actual[..RGB.len()], RGB);
    compare_rgb(&actual[RGB.len()..], RGB);
}
