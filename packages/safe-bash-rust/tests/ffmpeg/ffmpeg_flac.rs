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
