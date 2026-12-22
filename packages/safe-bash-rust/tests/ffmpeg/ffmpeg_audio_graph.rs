use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (name, first) in [("a", 1000i16), ("b", -4000)] {
        let data: Vec<_> = (0..8000).flat_map(|i| (first + i).to_le_bytes()).collect();
        let mut wav = b"RIFF".to_vec();
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(
            b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data",
        );
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        run_fuse_future(async {
            let fixture_fs = fs.fuse();
            let fixture_path = &format!("/{name}.wav");
            mkdir_fuse_path(
                &fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                &fixture_fs,
                fixture_path.as_bytes(),
                &wav,
                &Default::default(),
            )
            .await
        })
        .unwrap();
    }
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

fn wave(bytes: &[u8]) -> (u16, u32, Vec<i16>) {
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let (mut channels, mut rate, mut samples) = (0, 0, Vec::new());
    let mut offset = 12;
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let body = &bytes[offset + 8..offset + 8 + size];
        match &bytes[offset..offset + 4] {
            b"fmt " => {
                channels = u16::from_le_bytes(body[2..4].try_into().unwrap());
                rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
                assert_eq!(u16::from_le_bytes(body[14..16].try_into().unwrap()), 16);
            }
            b"data" => {
                samples = body
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|v| i16::from_le_bytes(*v))
                    .collect()
            }
            _ => {}
        }
        offset += 8 + size + size % 2;
    }
    (channels, rate, samples)
}

#[test]
fn labelled_audio_graph_preserves_both_recordings() {
    for (graph, channels, expected) in [
        (
            "[0:a][1:a]amerge=inputs=2[out]",
            2,
            vec![1000, -4000, 1001, -3999, 1002, -3998],
        ),
        (
            "[1:a][0:a]amerge=inputs=2[out]",
            2,
            vec![-4000, 1000, -3999, 1001, -3998, 1002],
        ),
        (
            "[0:a][1:a]amix=inputs=2:normalize=0[out]",
            1,
            vec![-3000, -2998, -2996],
        ),
        ("[0:a][1:a]amix=inputs=2[out]", 1, vec![-1500, -1499, -1498]),
    ] {
        let (mut shell, fs) = fixture();
        let result = shell.exec(&format!("ffmpeg -v error -i a.wav -i b.wav -filter_complex '{graph}' -map '[out]' -c:a pcm_s16le result.wav")).unwrap();
        assert_eq!(result.exit_code, 0, "{graph}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let (actual_channels, rate, samples) = wave(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.wav",
                &Default::default(),
            ))
            .unwrap(),
        );
        assert_eq!(actual_channels, channels, "{graph}");
        assert_eq!(rate, 8000);
        assert_eq!(samples.len(), 8000 * usize::from(channels));
        assert_eq!(&samples[..expected.len()], expected, "{graph}");
        for (frame, values) in samples.chunks_exact(usize::from(channels)).enumerate() {
            let step = if graph.contains("normalize=0") { 2 } else { 1 };
            for (channel, &sample) in values.iter().enumerate() {
                assert_eq!(
                    sample,
                    expected[channel] + frame as i16 * step,
                    "{graph}, frame {frame}, channel {channel}"
                );
            }
        }
    }
}

#[test]
fn invalid_audio_graph_does_not_publish_or_replace_output() {
    for (graph, options) in [
        ("[0:a][1:a]amerge=inputs=2[out]", "-map '[missing]'"),
        ("[0:a][1:a]amerge=inputs=2[out]", ""),
        (
            "[0:a][1:a]amerge=inputs=2[out]",
            "-map '[out]' -map '[out]'",
        ),
        ("[0:a][2:a]amerge=inputs=2[out]", "-map '[out]'"),
        ("[0:a][1:a]amerge=inputs=3[out]", "-map '[out]'"),
        ("[0:a][1:a]amix=inputs=2:unknown=1[out]", "-map '[out]'"),
        ("[0:a][1:a]amix=2:invalid[out]", "-map '[out]'"),
        ("[0:a][1:a]amerge=2:shortest[out]", "-map '[out]'"),
        ("[0:a][1:a]amerge=inputs=2,anull[out]", "-map '[out]'"),
        ("[0:a][1:a]amerge=inputs=2[out]", "-map '[out]' -c:a copy"),
        (
            "[0:a][1:a]amerge=inputs=2[out]",
            "-map '[out]' -af volume=0.5",
        ),
    ] {
        for output in ["result.wav", "new.wav", "-f wav -"] {
            let (mut shell, fs) = fixture();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/result.wav",
                b"preserve destination",
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(&format!("ffmpeg -y -v error -i a.wav -i b.wav -filter_complex '{graph}' {options} {output}")).unwrap();
            assert_ne!(result.exit_code, 0, "{graph} {options}: {result:?}");
            assert!(result.stdout.is_empty());
            assert!(!result.stderr.is_empty());
            assert!(stat_fuse_path(&fs.fuse(), b"/new.wav", &Default::default()).is_err());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/result.wav",
                    &Default::default()
                ))
                .unwrap(),
                b"preserve destination"
            );
        }
    }
}

#[test]
fn audio_graph_honors_input_and_output_duration() {
    for (filter, options, channels, frames) in [
        ("amerge=inputs=2", "", 2, 4000),
        ("amix=inputs=2:normalize=0", "", 1, 8000),
        ("amix=inputs=2", "", 1, 8000),
        ("amix=inputs=2:normalize=0:duration=shortest", "", 1, 4000),
        ("amix=inputs=2:normalize=0:duration=first", "", 1, 8000),
        ("amix=2:shortest:normalize=0", "", 1, 4000),
        ("amix=2:first:normalize=0", "", 1, 8000),
        ("amix=2:longest:normalize=0", "", 1, 8000),
        ("amerge=inputs=2", "-ss 0.1 -t 0.2", 2, 1600),
    ] {
        let (mut shell, fs) = fixture();
        let result = shell.exec(&format!("ffmpeg -v error -i a.wav -t 0.5 -i b.wav -filter_complex '[0:a][1:a]{filter}[out]' -map '[out]' {options} -c:a pcm_s16le result.wav")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter} {options}: {result:?}");
        let (actual_channels, rate, samples) = wave(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.wav",
                &Default::default(),
            ))
            .unwrap(),
        );
        assert_eq!(actual_channels, channels);
        assert_eq!(rate, 8000);
        assert_eq!(samples.len(), frames * usize::from(channels));
        if !options.is_empty() {
            assert_eq!(&samples[..4], &[1800, -3200, 1801, -3199]);
        } else if filter == "amix=inputs=2" {
            assert_eq!(&samples[..3], &[-1500, -1499, -1498]);
        } else if frames == 8000 {
            assert_eq!(&samples[4000..4003], &[5000, 5001, 5002]);
        }
    }
}

#[test]
fn audio_graph_exports_raw_samples_and_encoded_containers() {
    let (mut shell, fs) = fixture();
    let result = shell.exec("set -o pipefail; ffmpeg -v error -i a.wav -i b.wav -filter_complex '[0:a][1:a]amerge=inputs=2[out]' -map '[out]' -t 0.000375 -f s16le - | xxd -p").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "e80360f0e90361f0ea0362f0\n");
    let result = shell.exec("ffmpeg -v error -i a.wav -i b.wav -filter_complex 'amerge=inputs=2' -c:a pcm_s16le result.mov; ffmpeg -v error -i result.mov result.wav").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let (channels, rate, samples) = wave(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            &Default::default(),
        ))
        .unwrap(),
    );
    assert_eq!((channels, rate, samples.len()), (2, 8000, 16000));
    assert_eq!(&samples[..6], &[1000, -4000, 1001, -3999, 1002, -3998]);
}

#[test]
fn amerge_preserves_pcm32_precision() {
    let (mut shell, fs) = fixture();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.raw",
        &16777217i32.to_le_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/b.raw",
        &(-33554435i32).to_le_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("ffmpeg -v error -f s32le -ar 8000 -ac 1 -i a.raw -f s32le -ar 8000 -ac 1 -i b.raw -filter_complex '[0:a][1:a]amerge[out]' -map '[out]' -f s32le result.raw").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let expected: Vec<_> = [16777217i32, -33554435]
        .into_iter()
        .flat_map(i32::to_le_bytes)
        .collect();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.raw",
            &Default::default()
        ))
        .unwrap(),
        expected
    );
}

#[test]
fn audio_graph_memory_limit_preserves_destination() {
    let (mut shell, fs) = fixture();
    shell.set_limits(ShellLimits {
        max_input_bytes: 100_000,
        ..Default::default()
    });
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/result.wav",
        b"preserve destination",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("ffmpeg -y -v error -i a.wav -i b.wav -filter_complex '[0:a][1:a]amerge[out]' -map '[out]' result.wav").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.is_empty());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            &Default::default()
        ))
        .unwrap(),
        b"preserve destination"
    );
}

#[test]
fn unsupported_audio_graph_layouts_preserve_destination() {
    for command in [
        "ffmpeg -y -i a.wav -i stereo.wav -filter_complex '[0:a][1:a]amix[out]' -map '[out]' result.wav",
        "ffmpeg -y -i a.wav -i stereo.wav -filter_complex '[0:a][1:a]amerge[out]' -map '[out]' result.wav",
    ] {
        let (mut shell, fs) = fixture();
        let setup = shell.exec("ffmpeg -i a.wav -ac 2 stereo.wav").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/result.wav",
            b"preserve destination",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.wav",
                &Default::default()
            ))
            .unwrap(),
            b"preserve destination"
        );
    }
}
