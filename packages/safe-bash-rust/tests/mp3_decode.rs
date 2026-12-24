use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions,
    vfs::{
        fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file},
        stream_string_to_bytes,
    },
};
use std::sync::Arc;

// Synthetic 2048-sample, 48 kHz mono source encoded with libmp3lame.
// Reference PCM: FFmpeg 6.1.1-3ubuntu5, `ffmpeg -v error -i audio.mp3 -f f32le -`.
// MP3 SHA256: cfce624b337c7d70bc3c4362845cce678ecf5515beec5501fa07c755fb4c00bc.
// PCM SHA256: 0fa4a8fe3ca8382c31486a61399e2e8608ef93ea09502a559122a385e9fe0397.
const MP3: &[u8] = include_bytes!("fixtures/audio-compat/tone.mp3");
const PCM: &[u8] = include_bytes!("fixtures/audio-compat/mp3.f32");

fn shell(input: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.mp3",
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

fn compare(actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len(), "decoded PCM byte count");
    for (index, (actual, expected)) in actual
        .as_chunks::<4>()
        .0
        .iter()
        .zip(expected.as_chunks::<4>().0)
        .enumerate()
    {
        let actual = f32::from_le_bytes(*actual);
        let expected = f32::from_le_bytes(*expected);
        assert!(
            actual.is_finite() && (actual - expected).abs() < 0.000002,
            "sample {index}: {actual} != {expected}"
        );
    }
}

#[test]
fn mp3_decodes_native_pcm_and_trims_encoder_delay_and_padding() {
    let mut shell = shell(MP3);
    let result = shell
        .exec("ffmpeg -v error -i input.mp3 -f f32le -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(PCM.len(), 2048 * 4);
    compare(&stream_string_to_bytes(&result.stdout), PCM);
}

#[test]
fn mp3_decoding_preserves_sample_timing() {
    let mut shell = shell(MP3);
    for command in [
        "ffmpeg -v error -i input.mp3 -ss 0.01 -t 0.02 -f f32le -",
        "ffmpeg -v error -ss 0.01 -i input.mp3 -t 0.02 -f f32le -",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        compare(
            &stream_string_to_bytes(&result.stdout),
            &PCM[480 * 4..1440 * 4],
        );
    }
}

#[test]
fn mp3_decode_failures_preserve_files_and_release_decoder() {
    for (input, memory_limit) in [
        (
            &MP3[..MP3.len() - 3],
            ShellLimits::default().max_memory_bytes,
        ),
        (MP3, 64 * 1024),
        (MP3, 512 * 1024 + 4096),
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
            .exec("ffmpeg -v error -y -i input.mp3 -f f32le /output")
            .unwrap();
        assert_ne!(result.exit_code, 0);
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
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/input.mp3",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        shell.set_limits(ShellLimits::default());
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/input.mp3",
            MP3,
            &Default::default(),
        ))
        .unwrap();
        let recovered = shell
            .exec("ffmpeg -v error -i input.mp3 -f f32le -")
            .unwrap();
        assert_eq!(recovered.exit_code, 0, "{}", recovered.stderr);
        compare(&stream_string_to_bytes(&recovered.stdout), PCM);
    }
}
