use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn atrim_retains_exact_sample_indices_without_fallback() {
    let fs = MemoryVfs::new();
    let input: Vec<u8> = (0..100i16).flat_map(i16::to_le_bytes).collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.raw",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("set -o pipefail; ffmpeg -v error -f s16le -ar 8000 -ac 1 -i in.raw -af atrim=start_sample=10:end_sample=40 -f s16le - | xxd -p").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let expected: String = input[20..80]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(
        result.stdout.split_whitespace().collect::<String>(),
        expected
    );
    assert!(!result.used_typescript_bridge);
}

fn stereo_pcm() -> (Shell, MemoryVfs, Vec<u8>) {
    let fs = MemoryVfs::new();
    // Low bits outside f32 precision must survive selection unchanged.
    let input: Vec<u8> = (0..1200i32)
        .flat_map(|i| [16_777_217 + i * 2, -33_554_435 - i * 4])
        .flat_map(i32::to_le_bytes)
        .collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.raw",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs, input)
}

#[test]
fn atrim_counts_frames_across_channels_and_packets_in_filter_order() {
    for (filter, range, reversed) in [
        ("atrim=start_sample=10:end_sample=40", 10..40, false),
        ("atrim=start_sample=510:end_sample=1040", 510..1040, false),
        ("atrim=start_sample=1190", 1190..1200, false),
        ("atrim=end_sample=40", 0..40, false),
        ("atrim", 0..1200, false),
        (
            "atrim=start_sample=-1:end_sample=9223372036854775807",
            0..1200,
            false,
        ),
        ("atrim=start_sample=9223372036854775807", 1200..1200, false),
        ("atrim=end_sample=0", 0..0, false),
        ("atrim=start_sample=40:end_sample=10", 40..40, false),
        ("atrim=start_sample=10:end_sample=40,areverse", 10..40, true),
        (
            "areverse,atrim=start_sample=10:end_sample=40",
            1160..1190,
            true,
        ),
        (
            "atrim=start_sample=10:end_sample=40,atrim=start_sample=5:end_sample=10",
            15..20,
            false,
        ),
    ] {
        let (mut shell, fs, input) = stereo_pcm();
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -f s32le -ar 8000 -ac 2 -i in.raw -af '{filter}' -f s32le out.raw"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge);
        let mut expected: Vec<_> = input[range.start * 8..range.end * 8]
            .chunks_exact(8)
            .collect();
        if reversed {
            expected.reverse();
        }
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap();
        assert_eq!(actual, expected.concat(), "{filter}");
    }
}

#[test]
fn atrim_preserves_timestamps_for_output_seek_and_duration() {
    // Recorded with FFmpeg 7.0.2: atrim retains PTS; output -ss is absolute,
    // while -t without -ss starts at the first surviving sample's timestamp.
    for (input_options, output_options, range) in [
        ("", "-ss 0.0025", 20..40),
        ("", "-t 0.003", 10..34),
        ("", "-ss 0.0025 -t 0.00125", 20..30),
        ("", "-ss 0.006", 40..40),
        ("-ss 0.00125", "", 20..50),
    ] {
        let (mut shell, fs, input) = stereo_pcm();
        let result = shell.exec(&format!("ffmpeg -v error -f s32le -ar 8000 -ac 2 {input_options} -i in.raw -af atrim=start_sample=10:end_sample=40 {output_options} -f s32le out.raw")).unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{input_options}, {output_options}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap();
        assert_eq!(
            actual,
            input[range.start * 8..range.end * 8],
            "{input_options}, {output_options}"
        );
    }
}

#[test]
fn atrim_invalid_options_and_memory_limits_preserve_destination() {
    for (filter, memory, output_format, message) in [
        (
            "atrim=start_sample=-2",
            usize::MAX,
            "s32le",
            "Invalid atrim sample index",
        ),
        (
            "atrim=end_sample=-1",
            usize::MAX,
            "s32le",
            "Invalid atrim sample index",
        ),
        (
            "atrim=start_sample=invalid",
            usize::MAX,
            "s32le",
            "Invalid atrim sample index",
        ),
        (
            "atrim=end_sample=9223372036854775808",
            usize::MAX,
            "s32le",
            "Invalid atrim sample index",
        ),
        (
            "atrim=start=0.1",
            usize::MAX,
            "s32le",
            "Unsupported atrim option",
        ),
        (
            "atrim=start_sample=10:end_sample=40",
            9600,
            "s32le",
            "input byte limit exceeded",
        ),
        (
            "atrim",
            20000,
            "f64le",
            "audio output exceeds memory budget",
        ),
    ] {
        let (mut shell, fs, _) = stereo_pcm();
        shell.set_limits(ShellLimits {
            max_memory_bytes: memory,
            ..Default::default()
        });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.raw",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("ffmpeg -y -v error -f s32le -ar 8000 -ac 2 -i in.raw -af '{filter}' -f {output_format} out.raw")).unwrap();
        assert_ne!(result.exit_code, 0, "{filter}, {memory}: {result:?}");
        assert!(
            result.stderr.contains(message),
            "{filter}, {memory}: {result:?}"
        );
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn pcm_exports_reject_unsupported_filters_without_publishing_audio() {
    for filter in [
        "pan=mono|c0=c0",
        "atrim=start_sample=3:end_sample=7,pan=mono|c0=c0",
        "not_an_audio_filter",
    ] {
        for output in ["- | xxd -p", "output.raw"] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/data.txt", b"UklGRkQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSAAAADoA9AHuAugDxj8MPhI9GDwiBNwF1gbQB8AAAAAAAAAAA==", &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output.raw",
                b"preserve destination",
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                    mode: BackendMode::NativeOnly,
                },
            );
            let result = shell.exec_with_options(
                &format!("set -o pipefail; base64 -d data.txt > input.wav; ffmpeg -nostdin -v error -y -i input.wav -af '{filter}' -f s16le {output}"),
                ExecOptions::default(),
            ).unwrap();
            assert_ne!(result.exit_code, 0, "{filter}: {output}");
            assert!(
                result.stderr.contains("Unsupported audio filter"),
                "{}",
                result.stderr
            );
            assert_eq!(result.stdout, "", "{filter}: {output}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.raw",
                    &Default::default()
                ))
                .unwrap(),
                b"preserve destination"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
