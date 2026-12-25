use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn fade_out_uses_the_exclusive_stop_position_without_bridge() {
    // SoX 14.4.2+git20190427: mono float32 WAV, 8000 Hz, sixteen samples of 0.5.
    // Recorded with `sox in.wav -e floating-point -b 32 out.wav fade q 0 16s 4s`.
    let mut original = b"RIFF\x64\0\0\0WAVEfmt \x10\0\0\0\x03\0\x01\0\x40\x1f\0\0\0\x7d\0\0\x04\0\x20\0data\x40\0\0\0".to_vec();
    original.extend_from_slice(&0.5f32.to_le_bytes().repeat(16));
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &original,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (effect, tail) in [
        ("fade q 0", [0.5; 4]),
        (
            "fade q 0 16s 4s",
            [
                0.5,
                0.4619397521018982,
                0.3535534143447876,
                0.19134169816970825,
            ],
        ),
    ] {
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav {effect}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{effect}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        assert_eq!(&output[..4], b"RIFF");
        assert_eq!(&output[8..12], b"WAVE");
        let mut format = None;
        let mut samples = Vec::new();
        let mut offset = 12;
        while offset < output.len() {
            let length =
                u32::from_le_bytes(output[offset + 4..offset + 8].try_into().unwrap()) as usize;
            let data = &output[offset + 8..offset + 8 + length];
            match &output[offset..offset + 4] {
                b"fmt " => {
                    format = Some((
                        u16::from_le_bytes(data[..2].try_into().unwrap()),
                        u16::from_le_bytes(data[2..4].try_into().unwrap()),
                        u32::from_le_bytes(data[4..8].try_into().unwrap()),
                        u16::from_le_bytes(data[14..16].try_into().unwrap()),
                    ));
                }
                b"data" => {
                    assert_eq!(length % 4, 0);
                    samples.extend(
                        data.chunks_exact(4)
                            .map(|v| f32::from_le_bytes(v.try_into().unwrap())),
                    );
                }
                _ => {}
            }
            offset += 8 + length + length % 2;
        }
        assert_eq!(format, Some((3, 1, 8000, 32)));
        assert_eq!(samples.len(), 16, "{effect}");
        // The first fade-out frame stays at full volume, exactly.
        assert_eq!(&samples[..13], &[0.5; 13], "{effect}");
        for (index, expected) in tail.iter().enumerate() {
            // Allow only the known float-output quantization, far below a frame shift.
            assert!(
                (f64::from(samples[12 + index]) - expected).abs() <= 2f64.powi(-24),
                "{effect}, sample {}: {} != {expected}",
                12 + index,
                samples[12 + index]
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            original
        );
    }
}
