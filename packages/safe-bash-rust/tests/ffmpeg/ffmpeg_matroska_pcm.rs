use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn matroska_pcm_output_trim_matches_native_samples() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.mkv",
        include_bytes!("../fixtures/matroska-pcm-trim.mkv"),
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
    for args in [
        "-i input.mkv -map 0:a:1 -ss 0.4 -t 0.35",
        "-ss 0.4 -i input.mkv -map 0:a:1 -t 0.35",
        "-ss 0.2 -i input.mkv -map 0:a:1 -ss 0.2 -t 0.35",
        "-i input.mkv -map 0:2 -ss 0.4 -to 0.75",
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -y -v error {args} -c:a pcm_s16le result.wav"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let wav = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        let mut offset = 12;
        while &wav[offset..offset + 4] != b"data" {
            let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
            if &wav[offset..offset + 4] == b"fmt " {
                assert_eq!(&wav[offset + 8..offset + 12], &[1, 0, 1, 0]); // PCM, mono
                assert_eq!(&wav[offset + 12..offset + 16], &8000u32.to_le_bytes());
                assert_eq!(&wav[offset + 22..offset + 24], &16u16.to_le_bytes());
            }
            offset += 8 + size + size % 2;
        }
        let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        // System FFmpeg reference: 2,800 mono frames at 8 kHz, starting -3998, -3997, -3996.
        let expected = include_bytes!("../fixtures/matroska-pcm-trim.s16le");
        assert_eq!(size, 2800 * 2);
        assert_eq!(&wav[offset + 8..offset + 8 + size], expected, "{args}");
    }
}
