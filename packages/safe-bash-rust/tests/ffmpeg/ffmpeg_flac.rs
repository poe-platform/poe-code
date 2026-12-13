use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unsupported_flac_never_creates_or_replaces_audio() {
    // System FFmpeg fixture: 8,000 mono samples at 8 kHz; the first 4,000
    // are +1000 and the remainder -2000. Native Rust has no FLAC decoder.
    let recording = include_bytes!("../fixtures/unsupported-recording.flac");
    for input in [
        "-i recording.flac",
        "-i recording.bin",
        "-i pipe:0 < recording.flac",
        "-f flac -i recording.bin",
        "-i concat:recording.flac",
        "-f concat -i recording.ffconcat",
        "-f lavfi -i sine=r=8000:d=1 -i recording.flac -map 1:a",
    ] {
        for output in ["export.wav", "-f wav -", "-f null -"] {
            for existing in [false, true] {
                let fs = Arc::new(MemoryVfs::new());
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/recording.flac",
                    recording,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/recording.bin",
                    recording,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/recording.ffconcat",
                    b"ffconcat version 1.0\nfile recording.flac\n",
                    &Default::default(),
                ))
                .unwrap();
                if existing {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        b"/export.wav",
                        b"original recording",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                        mode: BackendMode::NativeOnly,
                    },
                );
                let command = format!("ffmpeg -y -v error {input} -c:a pcm_s16le {output}");
                let result = shell.exec(&command).unwrap();
                assert_ne!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.used_typescript_bridge);
                assert!(
                    result.stderr.contains("FLAC input is not supported"),
                    "{command}: {}",
                    result.stderr
                );
                assert!(result.stdout.is_empty(), "{command}");
                if existing {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/export.wav",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"original recording"
                    );
                } else {
                    assert!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/export.wav",
                            &Default::default()
                        ))
                        .is_err(),
                        "{command}"
                    );
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/recording.flac",
                        &Default::default()
                    ))
                    .unwrap(),
                    recording
                );
            }
        }
    }
}

fn pcm_recording(channels: u16) -> (Shell, Arc<MemoryVfs>, Vec<u8>) {
    // Recorded system FFmpeg PCM: 32 frames at 8 kHz, including both signs.
    let pcm: Vec<u8> = [-12000i16, 4000, 12000, -4000]
        .into_iter()
        .cycle()
        .take(32 * channels as usize)
        .flat_map(i16::to_le_bytes)
        .collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&(8000u32 * u32::from(channels) * 2).to_le_bytes());
    wav.extend_from_slice(&(channels * 2).to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(&pcm);
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.wav",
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
    (shell, fs, pcm)
}

#[test]
fn unsupported_flac_output_never_creates_or_replaces_audio() {
    let (mut shell, _, _) = pcm_recording(1);
    let muxers = shell.exec("ffmpeg -muxers").unwrap();
    assert_eq!(muxers.exit_code, 0);
    assert!(!muxers.stdout.split_whitespace().any(|word| word == "flac"));
    for channels in [1, 2] {
        for (options, destination) in [
            ("", "out.flac"),
            ("-c:a flac", "out.flac"),
            ("-c:a flac -f flac", "out.flac"),
            ("-f flac", "out.wav"),
            ("-f flac", "-"),
        ] {
            for existing in [false, true] {
                let (mut shell, fs, _) = pcm_recording(channels);
                let path = format!("/{destination}");
                if existing {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path.as_bytes(),
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let command = format!("ffmpeg -v error -y -i input.wav {options} {destination}");
                let result = shell.exec(&command).unwrap();
                assert_ne!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.used_typescript_bridge);
                assert!(
                    result
                        .stderr
                        .contains("Requested output format 'flac' is not known"),
                    "{command}: {}",
                    result.stderr
                );
                assert!(result.stdout.is_empty(), "{command}");
                let output = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    path.as_bytes(),
                    &Default::default(),
                ));
                if existing {
                    assert_eq!(output.unwrap(), b"KEEP", "{command}");
                } else {
                    assert!(output.is_err(), "{command}");
                }
            }
        }
    }
}

#[test]
fn pcm_wav_output_still_decodes_to_the_recorded_samples() {
    for channels in [1, 2] {
        for options in ["", "-c:a pcm_s16le", "-c:a pcm_s16le -f wav"] {
            for existing in [false, true] {
                let (mut shell, fs, expected) = pcm_recording(channels);
                // An explicit WAV muxer takes precedence over a FLAC extension.
                let destination = if options.ends_with("-f wav") {
                    "out.flac"
                } else {
                    "out.wav"
                };
                let path = format!("/{destination}");
                if existing {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path.as_bytes(),
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let command = format!("ffmpeg -v error -y -i input.wav {options} {destination}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.used_typescript_bridge);
                let decoded = shell
                    .exec(&format!(
                        "ffmpeg -v error -i {destination} -c:a pcm_s16le -f s16le decoded.pcm"
                    ))
                    .unwrap();
                assert_eq!(decoded.exit_code, 0, "{command}: {decoded:?}");
                assert!(!decoded.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/decoded.pcm",
                        &Default::default(),
                    ))
                    .unwrap(),
                    expected,
                    "{command}"
                );
            }
        }
    }
}
