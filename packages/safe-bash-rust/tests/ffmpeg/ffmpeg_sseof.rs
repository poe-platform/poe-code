use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    let samples: Vec<u8> = (0..8000)
        .flat_map(|i| (if i < 4000 { 1000i16 } else { -2000i16 }).to_le_bytes())
        .collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + samples.len() as u32).to_le_bytes());
    wav.extend_from_slice(
        b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data",
    );
    wav.extend_from_slice(&(samples.len() as u32).to_le_bytes());
    wav.extend_from_slice(&samples);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/training.wav",
        &wav,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    (shell, fs)
}

fn pcm(bytes: &[u8]) -> Vec<i16> {
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let mut offset = 12;
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let body = &bytes[offset + 8..offset + 8 + size];
        if &bytes[offset..offset + 4] == b"fmt " {
            assert_eq!(&body[..8], b"\x01\0\x01\0\x40\x1f\0\0");
            assert_eq!(&body[14..16], &16u16.to_le_bytes());
        }
        if &bytes[offset..offset + 4] == b"data" {
            return body
                .as_chunks::<2>()
                .0
                .iter()
                .map(|v| i16::from_le_bytes(*v))
                .collect();
        }
        offset += 8 + size + size % 2;
    }
    panic!("missing WAV data");
}

#[test]
fn end_relative_seek_matches_absolute_seek_and_native_pcm() {
    for options in [
        "-ss 0.5",
        "-sseof -0.5",
        "-sseof -500ms",
        "-sseof -00:00:00.5",
    ] {
        let (mut shell, fs) = fixture();
        let result = shell
            .exec_with_options(
                &format!("ffmpeg -v error {options} -i training.wav -c:a pcm_s16le result.wav"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let samples = pcm(&run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            &Default::default(),
        ))
        .unwrap());
        assert_eq!(samples.len(), 4000, "{options}");
        assert!(samples.iter().all(|&sample| sample == -2000), "{options}");
    }
}

#[test]
fn end_relative_seek_respects_duration_output_seek_and_input_scope() {
    for (options, count, first) in [
        ("-sseof -0.5 -t 0.25 -i training.wav", 2000, -2000),
        ("-sseof -0.5 -i training.wav -ss 0.125 -t 0.25", 2000, -2000),
        (
            "-sseof -0.5 -i training.wav -i training.wav -map 1:a",
            8000,
            1000,
        ),
        (
            "-i training.wav -sseof -0.5 -i training.wav -map 1:a",
            4000,
            -2000,
        ),
        ("-ss 0.25 -sseof -0.5 -i training.wav", 6000, 1000),
        ("-sseof -0.5 -ss 0.25 -i training.wav", 6000, 1000),
        ("-sseof -2 -i training.wav", 8000, 1000),
    ] {
        let (mut shell, fs) = fixture();
        let result = shell
            .exec(&format!(
                "ffmpeg -v error {options} -c:a pcm_s16le result.wav"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        let samples = pcm(&run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            &Default::default(),
        ))
        .unwrap());
        assert_eq!(samples.len(), count, "{options}");
        assert_eq!(samples[0], first, "{options}");
    }
}

#[test]
fn invalid_end_relative_seek_does_not_write_output() {
    for options in [
        "-sseof 0 -i training.wav",
        "-sseof 0.5 -i training.wav",
        "-sseof invalid -i training.wav",
        "-i training.wav -sseof -0.5",
    ] {
        let (mut shell, fs) = fixture();
        let result = shell
            .exec(&format!(
                "ffmpeg -v error {options} -c:a pcm_s16le result.wav"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}: {result:?}");
        assert!(result.stderr.contains("sseof"), "{result:?}");
        assert!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.wav",
                &Default::default()
            ))
            .is_err()
        );
    }
}
